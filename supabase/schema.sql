-- Tartozáskezelő – adatbázis (Supabase / PostgreSQL)
--
-- Futtatás: Supabase → SQL Editor → az egész fájl beillesztése → Run.
-- Újrafuttatható: a függvényeket lecseréli, a táblákat csak akkor hozza létre, ha még nincsenek.
--
-- Biztonsági elv:
--   * A táblákhoz a böngésző (anon / authenticated szerep) KÖZVETLENÜL nem fér hozzá:
--     minden jog visszavonva, RLS bekapcsolva, szabály nélkül (= minden tiltva).
--   * Minden művelet egy-egy függvényen (RPC) keresztül megy, ami maga ellenőrzi a jogot:
--       admin_*  → csak bejelentkezett tulajdonos, csak a saját adatain;
--       share_*  → bárki, akinél ott a link (token), de csak az adott személy adatain,
--                  csak ha a megosztás be van kapcsolva, és csak olvasás + megjegyzés + „utaltam”.
--   * Semmi sem törlődik véglegesen: a törlés „törölve” jelölés, és minden változás
--     (ki, mikor, mi volt előtte, mi lett utána) bekerül a naplóba (audit_log).

-- ───────────────────────────── Táblák ─────────────────────────────

create table if not exists public.people (
  id            uuid primary key default gen_random_uuid(),
  owner_id      uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name          text not null check (char_length(btrim(name)) between 1 and 120),
  -- 64 hexa karakter, ~244 bit véletlen: kitalálhatatlan
  share_token   text not null unique
                default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  share_enabled boolean not null default true,
  created_at    timestamptz not null default now()
);

create table if not exists public.items (
  id           uuid primary key default gen_random_uuid(),
  owner_id     uuid not null references auth.users(id) on delete cascade,
  person_id    uuid not null references public.people(id) on delete restrict,
  -- tartozik = ő tartozik nekem / nála van a tárgyam; tartozom = én tartozom neki / nálam van az övé
  direction    text not null check (direction in ('tartozik', 'tartozom')),
  kind         text not null check (kind in ('penz', 'targy')),
  title        text not null check (char_length(btrim(title)) between 1 and 200),
  amount       numeric(14,2) check (amount > 0),
  currency     text check (currency in ('HUF', 'EUR')),
  occurred_on  date not null default current_date,
  due_on       date,
  closed_at    timestamptz,
  close_note   text check (char_length(close_note) <= 500),
  deleted_at   timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint items_kind_fields check (
    (kind = 'penz'  and amount is not null and currency is not null) or
    (kind = 'targy' and amount is null     and currency is null)
  )
);
create index if not exists items_person_idx on public.items(person_id);
-- tárgynál: mi az oka (pénznél az oka maga a megnevezés). Utólag hozzáadva, ezért külön sor.
alter table public.items add column if not exists reason text check (char_length(reason) <= 500);

-- Törlesztés (pénz) vagy visszaadás (tárgy, összeg nélkül).
-- source = 'en': én rögzítettem (azonnal jóváhagyott);
-- source = 'partner': a másik fél jelezte („utaltam” / „visszaadtam”), jóváhagyásra vár.
create table if not exists public.entries (
  id           uuid primary key default gen_random_uuid(),
  owner_id     uuid not null references auth.users(id) on delete cascade,
  item_id      uuid not null references public.items(id) on delete restrict,
  amount       numeric(14,2) check (amount > 0),
  happened_on  date not null default current_date,
  note         text check (char_length(note) <= 500),
  source       text not null default 'en' check (source in ('en', 'partner')),
  status       text not null default 'jovahagyva' check (status in ('fuggo', 'jovahagyva', 'elutasitva')),
  decided_at   timestamptz,
  deleted_at   timestamptz,
  created_at   timestamptz not null default now()
);
create index if not exists entries_item_idx on public.entries(item_id);

create table if not exists public.comments (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null references auth.users(id) on delete cascade,
  item_id     uuid not null references public.items(id) on delete restrict,
  author      text not null check (author in ('en', 'partner')),
  body        text not null check (char_length(btrim(body)) between 1 and 2000),
  created_at  timestamptz not null default now()
);
create index if not exists comments_item_idx on public.comments(item_id);

create table if not exists public.audit_log (
  id          bigserial primary key,
  owner_id    uuid not null,
  person_id   uuid not null,
  item_id     uuid,
  table_name  text not null,
  row_id      uuid not null,
  action      text not null,          -- insert / update / delete
  actor       text not null,          -- en / partner
  old_row     jsonb,
  new_row     jsonb,
  at          timestamptz not null default now()
);
create index if not exists audit_person_idx on public.audit_log(person_id, at);

-- ───────────────────── Hozzáférés lezárása ─────────────────────

alter table public.people    enable row level security;
alter table public.items     enable row level security;
alter table public.entries   enable row level security;
alter table public.comments  enable row level security;
alter table public.audit_log enable row level security;

revoke all on public.people, public.items, public.entries, public.comments, public.audit_log
  from public, anon, authenticated;
revoke all on sequence public.audit_log_id_seq from public, anon, authenticated;

-- ───────────────────── Napló és védelmek (triggerek) ─────────────────────

create or replace function public._audit() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  r        jsonb := to_jsonb(coalesce(new, old));
  v_person uuid;
  v_item   uuid;
begin
  if tg_table_name = 'people' then
    v_person := (r->>'id')::uuid;
  elsif tg_table_name = 'items' then
    v_person := (r->>'person_id')::uuid;
    v_item   := (r->>'id')::uuid;
  else
    v_item := (r->>'item_id')::uuid;
    select person_id into v_person from public.items where id = v_item;
  end if;

  insert into public.audit_log(owner_id, person_id, item_id, table_name, row_id, action, actor, old_row, new_row)
  values (
    (r->>'owner_id')::uuid, v_person, v_item, tg_table_name, (r->>'id')::uuid, lower(tg_op),
    coalesce(nullif(current_setting('app.actor', true), ''), 'en'),
    case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) - 'owner_id' - 'share_token' end,
    case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) - 'owner_id' - 'share_token' end
  );
  return coalesce(new, old);
end $$;

-- Ami egyszer létrejött, annak a kulcsadatai nem írhatók át, és véglegesen nem törölhető.
create or replace function public._protect() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Végleges törlés nem lehetséges, csak törölt jelölés.';
  end if;
  if new.id <> old.id or new.owner_id <> old.owner_id or new.created_at <> old.created_at then
    raise exception 'Ez az adat nem módosítható.';
  end if;
  if tg_table_name = 'items' then
    if new.person_id <> old.person_id or new.kind <> old.kind then
      raise exception 'A tétel személye és típusa nem módosítható.';
    end if;
    new.updated_at := now();
  elsif tg_table_name = 'entries' then
    if new.item_id <> old.item_id or new.source <> old.source then
      raise exception 'Ez az adat nem módosítható.';
    end if;
    if old.source = 'partner' and (new.amount is distinct from old.amount
         or new.happened_on <> old.happened_on or new.note is distinct from old.note) then
      raise exception 'A másik fél jelzése nem írható át, csak jóváhagyható vagy elutasítható.';
    end if;
  elsif tg_table_name = 'comments' then
    raise exception 'Megjegyzés nem módosítható.';
  end if;
  return new;
end $$;

drop trigger if exists people_audit   on public.people;
drop trigger if exists items_audit    on public.items;
drop trigger if exists entries_audit  on public.entries;
drop trigger if exists comments_audit on public.comments;
create trigger people_audit   after insert or update or delete on public.people   for each row execute function public._audit();
create trigger items_audit    after insert or update or delete on public.items    for each row execute function public._audit();
create trigger entries_audit  after insert or update or delete on public.entries  for each row execute function public._audit();
create trigger comments_audit after insert or update or delete on public.comments for each row execute function public._audit();

drop trigger if exists people_protect   on public.people;
drop trigger if exists items_protect    on public.items;
drop trigger if exists entries_protect  on public.entries;
drop trigger if exists comments_protect on public.comments;
create trigger people_protect   before update or delete on public.people   for each row execute function public._protect();
create trigger items_protect    before update or delete on public.items    for each row execute function public._protect();
create trigger entries_protect  before update or delete on public.entries  for each row execute function public._protect();
create trigger comments_protect before update or delete on public.comments for each row execute function public._protect();

create or replace function public._audit_log_readonly() returns trigger
language plpgsql as $$
begin
  raise exception 'A napló nem módosítható.';
end $$;
drop trigger if exists audit_log_readonly on public.audit_log;
create trigger audit_log_readonly before update or delete on public.audit_log
  for each row execute function public._audit_log_readonly();

-- ───────────────────── Segédfüggvények ─────────────────────

create or replace function public._uid() returns uuid
language plpgsql stable set search_path = public as $$
declare v uuid := auth.uid();
begin
  if v is null then raise exception 'Bejelentkezés szükséges.'; end if;
  return v;
end $$;

-- Egy tétel jóváhagyott törlesztéseinek összege
create or replace function public._paid(p_item uuid) returns numeric
language sql stable set search_path = public as $$
  select coalesce(sum(amount), 0) from public.entries
  where item_id = p_item and status = 'jovahagyva' and deleted_at is null;
$$;

-- Egy személy összes adata (tételek, törlesztések, megjegyzések) egy JSON-ban
create or replace function public._person_data(p_person uuid) returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object(
    'items', coalesce((
      select jsonb_agg(to_jsonb(i) - 'owner_id' order by i.occurred_on, i.created_at)
      from public.items i where i.person_id = p_person), '[]'::jsonb),
    'entries', coalesce((
      select jsonb_agg(to_jsonb(e) - 'owner_id' order by e.happened_on, e.created_at)
      from public.entries e join public.items i on i.id = e.item_id
      where i.person_id = p_person), '[]'::jsonb),
    'comments', coalesce((
      select jsonb_agg(to_jsonb(c) - 'owner_id' order by c.created_at)
      from public.comments c join public.items i on i.id = c.item_id
      where i.person_id = p_person), '[]'::jsonb)
  );
$$;

create or replace function public._log(p_person uuid, p_with_people boolean) returns jsonb
language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', a.id, 'at', a.at, 'table', a.table_name, 'action', a.action, 'actor', a.actor,
      'item_id', a.item_id, 'row_id', a.row_id, 'old', a.old_row, 'new', a.new_row)
    order by a.at, a.id), '[]'::jsonb)
  from public.audit_log a
  where a.person_id = p_person and (p_with_people or a.table_name <> 'people');
$$;

-- ───────────────────── Admin (csak a tulajdonos) ─────────────────────

-- A régebbi változat (indok mező nélkül) eltávolítása, hogy ne maradjon kettő
drop function if exists public.admin_add_item(uuid, text, text, text, numeric, text, date, date);
drop function if exists public.admin_update_item(uuid, text, text, numeric, text, date, date);

create or replace function public.admin_overview() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := public._uid();
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
        'id', p.id, 'name', p.name, 'share_token', p.share_token,
        'share_enabled', p.share_enabled, 'created_at', p.created_at
      ) || public._person_data(p.id) order by lower(p.name))
    from public.people p where p.owner_id = v_uid), '[]'::jsonb);
end $$;

create or replace function public.admin_log(p_person_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (select 1 from public.people where id = p_person_id and owner_id = public._uid()) then
    raise exception 'Nincs ilyen személy.';
  end if;
  return public._log(p_person_id, true);
end $$;

create or replace function public.admin_add_person(p_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  insert into public.people(owner_id, name) values (public._uid(), btrim(p_name)) returning id into v_id;
  return v_id;
end $$;

create or replace function public.admin_update_person(p_id uuid, p_name text, p_share_enabled boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.people
     set name = coalesce(btrim(p_name), name),
         share_enabled = coalesce(p_share_enabled, share_enabled)
   where id = p_id and owner_id = public._uid()
     and (name is distinct from coalesce(btrim(p_name), name)
          or share_enabled is distinct from coalesce(p_share_enabled, share_enabled));
end $$;

create or replace function public.admin_add_item(
  p_person_id uuid, p_direction text, p_kind text, p_title text,
  p_amount numeric, p_currency text, p_occurred_on date, p_due_on date, p_reason text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := public._uid(); v_id uuid;
begin
  if not exists (select 1 from public.people where id = p_person_id and owner_id = v_uid) then
    raise exception 'Nincs ilyen személy.';
  end if;
  insert into public.items(owner_id, person_id, direction, kind, title, amount, currency, occurred_on, due_on, reason)
  values (v_uid, p_person_id, p_direction, p_kind, btrim(p_title),
          case when p_kind = 'penz' then p_amount end,
          case when p_kind = 'penz' then p_currency end,
          coalesce(p_occurred_on, current_date), p_due_on, nullif(btrim(p_reason), ''))
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.admin_update_item(
  p_id uuid, p_direction text, p_title text, p_amount numeric, p_currency text,
  p_occurred_on date, p_due_on date, p_reason text default null
) returns void
language plpgsql security definer set search_path = public as $$
declare i public.items;
begin
  select * into i from public.items where id = p_id and owner_id = public._uid();
  if not found then raise exception 'Nincs ilyen tétel.'; end if;
  if i.deleted_at is not null then raise exception 'Törölt tétel nem szerkeszthető.'; end if;
  update public.items set
    direction   = p_direction,
    title       = btrim(p_title),
    amount      = case when i.kind = 'penz' then p_amount end,
    currency    = case when i.kind = 'penz' then p_currency end,
    occurred_on = coalesce(p_occurred_on, occurred_on),
    due_on      = p_due_on,
    reason      = nullif(btrim(p_reason), '')
  where id = p_id
    and (direction, title, amount, currency, occurred_on, due_on, reason) is distinct from
        (p_direction, btrim(p_title), case when i.kind = 'penz' then p_amount end,
         case when i.kind = 'penz' then p_currency end, coalesce(p_occurred_on, occurred_on), p_due_on,
         nullif(btrim(p_reason), ''));
end $$;

-- p_action: close (lezárás) / reopen (újranyitás) / delete (törölt jelölés) / restore (visszaállítás)
create or replace function public.admin_item_state(p_id uuid, p_action text, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare i public.items;
begin
  select * into i from public.items where id = p_id and owner_id = public._uid();
  if not found then raise exception 'Nincs ilyen tétel.'; end if;
  if p_action = 'close' and i.closed_at is null and i.deleted_at is null then
    update public.items set closed_at = now(), close_note = nullif(btrim(p_note), '') where id = p_id;
  elsif p_action = 'reopen' and i.closed_at is not null then
    update public.items set closed_at = null, close_note = null where id = p_id;
  elsif p_action = 'delete' and i.deleted_at is null then
    update public.items set deleted_at = now() where id = p_id;
  elsif p_action = 'restore' and i.deleted_at is not null then
    update public.items set deleted_at = null where id = p_id;
  elsif p_action not in ('close', 'reopen', 'delete', 'restore') then
    raise exception 'Ismeretlen művelet.';
  end if;
end $$;

-- Törlesztés / visszaadás rögzítése (én rögzítem → azonnal jóváhagyott)
create or replace function public.admin_add_entry(p_item_id uuid, p_amount numeric, p_happened_on date, p_note text)
returns uuid
language plpgsql security definer set search_path = public as $$
declare i public.items; v_id uuid;
begin
  select * into i from public.items where id = p_item_id and owner_id = public._uid();
  if not found then raise exception 'Nincs ilyen tétel.'; end if;
  if i.deleted_at is not null then raise exception 'Törölt tételhez nem rögzíthető.'; end if;
  if i.kind = 'penz' and (p_amount is null or p_amount <= 0) then
    raise exception 'Adj meg pozitív összeget.';
  end if;
  insert into public.entries(owner_id, item_id, amount, happened_on, note, source, status, decided_at)
  values (i.owner_id, i.id, case when i.kind = 'penz' then p_amount end,
          coalesce(p_happened_on, current_date), nullif(btrim(p_note), ''), 'en', 'jovahagyva', now())
  returning id into v_id;
  return v_id;
end $$;

-- p_action: jovahagyva / elutasitva (a másik fél jelzésére), delete (törölt jelölés), restore
create or replace function public.admin_entry_state(p_id uuid, p_action text) returns void
language plpgsql security definer set search_path = public as $$
declare e public.entries;
begin
  select * into e from public.entries where id = p_id and owner_id = public._uid();
  if not found then raise exception 'Nincs ilyen törlesztés.'; end if;
  if p_action in ('jovahagyva', 'elutasitva') then
    if e.status <> 'fuggo' then raise exception 'Erről már döntöttél.'; end if;
    update public.entries set status = p_action, decided_at = now() where id = p_id;
  elsif p_action = 'delete' and e.deleted_at is null then
    update public.entries set deleted_at = now() where id = p_id;
  elsif p_action = 'restore' and e.deleted_at is not null then
    update public.entries set deleted_at = null where id = p_id;
  elsif p_action not in ('delete', 'restore') then
    raise exception 'Ismeretlen művelet.';
  end if;
end $$;

create or replace function public.admin_add_comment(p_item_id uuid, p_body text) returns uuid
language plpgsql security definer set search_path = public as $$
declare i public.items; v_id uuid;
begin
  select * into i from public.items where id = p_item_id and owner_id = public._uid();
  if not found then raise exception 'Nincs ilyen tétel.'; end if;
  insert into public.comments(owner_id, item_id, author, body)
  values (i.owner_id, i.id, 'en', btrim(p_body)) returning id into v_id;
  return v_id;
end $$;

-- ───────────────────── Megosztott link (a másik fél) ─────────────────────

create or replace function public._share_person(p_token text) returns public.people
language plpgsql stable set search_path = public as $$
declare p public.people;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then return null; end if;
  select * into p from public.people where share_token = p_token and share_enabled;
  return p;   -- ha nincs ilyen vagy ki van kapcsolva: NULL
end $$;

-- Mindent visszaad, ami az adott személyre tartozik; ha a link érvénytelen vagy ki van kapcsolva: NULL.
create or replace function public.share_view(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare p public.people := public._share_person(p_token);
begin
  if p.id is null then return null; end if;
  return jsonb_build_object('name', p.name)
      || public._person_data(p.id)
      || jsonb_build_object('log', public._log(p.id, false));
end $$;

create or replace function public.share_add_comment(p_token text, p_item_id uuid, p_body text) returns uuid
language plpgsql security definer set search_path = public as $$
declare p public.people := public._share_person(p_token); i public.items; v_id uuid;
begin
  if p.id is null then raise exception 'A link nem érvényes.'; end if;
  select * into i from public.items where id = p_item_id and person_id = p.id;
  if not found then raise exception 'Nincs ilyen tétel.'; end if;
  if i.deleted_at is not null then raise exception 'Törölt tételhez nem írhatsz megjegyzést.'; end if;
  perform set_config('app.actor', 'partner', true);
  insert into public.comments(owner_id, item_id, author, body)
  values (i.owner_id, i.id, 'partner', btrim(p_body)) returning id into v_id;
  return v_id;
end $$;

-- „Utaltam” (pénz, összeggel) / „Visszaadtam” (tárgy, összeg nélkül). Jóváhagyásig nem számít bele az egyenlegbe.
create or replace function public.share_claim(p_token text, p_item_id uuid, p_amount numeric, p_note text) returns uuid
language plpgsql security definer set search_path = public as $$
declare p public.people := public._share_person(p_token); i public.items; v_id uuid; v_left numeric;
begin
  if p.id is null then raise exception 'A link nem érvényes.'; end if;
  select * into i from public.items where id = p_item_id and person_id = p.id;
  if not found then raise exception 'Nincs ilyen tétel.'; end if;
  if i.direction <> 'tartozik' then raise exception 'Ennél a tételnél nem jelezhetsz visszafizetést.'; end if;
  if i.deleted_at is not null or i.closed_at is not null then raise exception 'Ez a tétel már le van zárva.'; end if;
  if (select count(*) from public.entries where item_id = i.id and status = 'fuggo' and deleted_at is null) >= 5 then
    raise exception 'Ennél a tételnél már sok jelzés vár jóváhagyásra.';
  end if;
  if i.kind = 'penz' then
    v_left := i.amount - public._paid(i.id);
    if p_amount is null or p_amount <= 0 then raise exception 'Adj meg pozitív összeget.'; end if;
    if p_amount > v_left then raise exception 'Az összeg több, mint a hátralék.'; end if;
  else
    if exists (select 1 from public.entries where item_id = i.id and status in ('fuggo', 'jovahagyva') and deleted_at is null) then
      raise exception 'Ezt már jelezted vagy visszaadottnak van jelölve.';
    end if;
  end if;
  perform set_config('app.actor', 'partner', true);
  insert into public.entries(owner_id, item_id, amount, happened_on, note, source, status)
  values (i.owner_id, i.id, case when i.kind = 'penz' then p_amount end, current_date,
          nullif(btrim(p_note), ''), 'partner', 'fuggo')
  returning id into v_id;
  return v_id;
end $$;

-- ───────────────────── Függvényjogok ─────────────────────

revoke all on function public._audit(), public._protect(), public._audit_log_readonly(), public._uid(),
  public._paid(uuid), public._person_data(uuid), public._log(uuid, boolean), public._share_person(text)
  from public, anon, authenticated;

revoke all on function public.admin_overview(), public.admin_log(uuid), public.admin_add_person(text),
  public.admin_update_person(uuid, text, boolean),
  public.admin_add_item(uuid, text, text, text, numeric, text, date, date, text),
  public.admin_update_item(uuid, text, text, numeric, text, date, date, text),
  public.admin_item_state(uuid, text, text), public.admin_add_entry(uuid, numeric, date, text),
  public.admin_entry_state(uuid, text), public.admin_add_comment(uuid, text)
  from public, anon;
grant execute on function public.admin_overview(), public.admin_log(uuid), public.admin_add_person(text),
  public.admin_update_person(uuid, text, boolean),
  public.admin_add_item(uuid, text, text, text, numeric, text, date, date, text),
  public.admin_update_item(uuid, text, text, numeric, text, date, date, text),
  public.admin_item_state(uuid, text, text), public.admin_add_entry(uuid, numeric, date, text),
  public.admin_entry_state(uuid, text), public.admin_add_comment(uuid, text)
  to authenticated;

revoke all on function public.share_view(text), public.share_add_comment(text, uuid, text),
  public.share_claim(text, uuid, numeric, text) from public;
grant execute on function public.share_view(text), public.share_add_comment(text, uuid, text),
  public.share_claim(text, uuid, numeric, text) to anon, authenticated;
