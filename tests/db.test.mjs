// Adatbázis-tesztek: jogosultság, elkülönítés, egyenleg, napló.
// Futtatás: npm test (egy helyi PostgreSQL kell; lásd README).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, newUser, rpc, asRole } from './helpers.mjs';

let db, A, B;
const asA = () => ({ role: 'authenticated', uid: A });
const asB = () => ({ role: 'authenticated', uid: B });
const anon = { role: 'anon' };

before(async () => {
  db = await freshDb();
  A = await newUser(db.pool);
  B = await newUser(db.pool);
});
after(async () => { await db?.drop(); });

const rejects = (p, re) => assert.rejects(p, re);

test('a táblák közvetlenül nem olvashatók és nem írhatók', async () => {
  for (const role of ['anon', 'authenticated']) {
    for (const t of ['people', 'items', 'entries', 'comments', 'audit_log']) {
      await rejects(asRole(db.pool, role, `select * from public.${t}`), /permission denied/);
    }
    await rejects(asRole(db.pool, role, `insert into public.people(owner_id,name) values (gen_random_uuid(),'x')`), /permission denied/);
  }
});

test('admin függvények: névtelenül tiltva', async () => {
  await rejects(rpc(db.pool, anon, 'admin_overview'), /permission denied/);
  await rejects(rpc(db.pool, anon, 'admin_add_person', { p_name: 'X' }), /permission denied/);
});

test('teljes folyamat: elkülönítés, megosztás, jóváhagyás, napló', async () => {
  const pAnna = await rpc(db.pool, asA(), 'admin_add_person', { p_name: 'Anna' });
  const pBela = await rpc(db.pool, asA(), 'admin_add_person', { p_name: 'Béla' });

  const loan = await rpc(db.pool, asA(), 'admin_add_item', {
    p_person_id: pAnna, p_direction: 'tartozik', p_kind: 'penz', p_title: 'Koncertjegy',
    p_amount: 12000, p_currency: 'HUF', p_occurred_on: '2026-11-01', p_due_on: '2026-12-15' });
  const mine = await rpc(db.pool, asA(), 'admin_add_item', {
    p_person_id: pAnna, p_direction: 'tartozom', p_kind: 'penz', p_title: 'Vacsora',
    p_amount: 20, p_currency: 'EUR', p_occurred_on: null, p_due_on: null });
  const book = await rpc(db.pool, asA(), 'admin_add_item', {
    p_person_id: pAnna, p_direction: 'tartozik', p_kind: 'targy', p_title: 'Könyv',
    p_amount: 999, p_currency: 'HUF', p_occurred_on: null, p_due_on: null });
  // tárgynál az ok elmenthető és javítható
  const tent = await rpc(db.pool, asA(), 'admin_add_item', {
    p_person_id: pBela, p_direction: 'tartozom', p_kind: 'targy', p_title: 'Sátor',
    p_amount: null, p_currency: null, p_occurred_on: null, p_due_on: null, p_reason: '  túrához  ' });
  await rpc(db.pool, asA(), 'admin_update_item', { p_id: tent, p_direction: 'tartozom', p_title: 'Sátor',
    p_amount: null, p_currency: null, p_occurred_on: null, p_due_on: null, p_reason: 'balatoni túrához' });
  const belaItem = await rpc(db.pool, asA(), 'admin_add_item', {
    p_person_id: pBela, p_direction: 'tartozik', p_kind: 'penz', p_title: 'Béla titka',
    p_amount: 5000, p_currency: 'HUF', p_occurred_on: null, p_due_on: null });

  // tárgynál az összeg/pénznem nem tárolódik
  const ov = await rpc(db.pool, asA(), 'admin_overview');
  const anna = ov.find((p) => p.id === pAnna);
  const bookRow = anna.items.find((i) => i.id === book);
  assert.equal(bookRow.amount, null);
  assert.equal(bookRow.currency, null);
  assert.equal(anna.items.length, 3);

  const tentRow = ov.find((p) => p.id === pBela).items.find((i) => i.id === tent);
  assert.equal(tentRow.reason, 'balatoni túrához');
  const tentLog = await rpc(db.pool, asA(), 'admin_log', { p_person_id: pBela });
  assert.ok(tentLog.some((l) => l.old?.reason === 'túrához' && l.new?.reason === 'balatoni túrához'), 'az ok javítása a naplóban');

  // B semmit nem lát és nem módosíthat A adataiból
  assert.deepEqual(await rpc(db.pool, asB(), 'admin_overview'), []);
  await rejects(rpc(db.pool, asB(), 'admin_item_state', { p_id: loan, p_action: 'delete', p_note: null }), /Nincs ilyen/);
  await rejects(rpc(db.pool, asB(), 'admin_add_item', {
    p_person_id: pAnna, p_direction: 'tartozik', p_kind: 'penz', p_title: 'x',
    p_amount: 1, p_currency: 'HUF', p_occurred_on: null, p_due_on: null }), /Nincs ilyen/);
  await rejects(rpc(db.pool, asB(), 'admin_log', { p_person_id: pAnna }), /Nincs ilyen/);

  // megosztott nézet: csak Anna tételei, token és owner_id nélkül
  const token = anna.share_token;
  assert.match(token, /^[0-9a-f]{64}$/);
  const view = await rpc(db.pool, anon, 'share_view', { p_token: token });
  assert.equal(view.name, 'Anna');
  assert.equal(view.items.length, 3);
  assert.ok(!view.items.some((i) => i.id === belaItem));
  const raw = JSON.stringify(view);
  assert.ok(!raw.includes('Béla'), 'más személy adata nem szivároghat');
  assert.ok(!raw.includes(token), 'a token nem kerülhet a válaszba');
  assert.ok(!raw.includes(A), 'owner_id nem kerülhet a válaszba');
  assert.ok(view.log.every((l) => l.table !== 'people'));

  // rossz tokenek
  for (const t of [null, '', 'x', token.slice(0, 63), token.toUpperCase(), token + '0', "' or 1=1 --"]) {
    assert.equal(await rpc(db.pool, anon, 'share_view', { p_token: t }), null);
  }

  // megjegyzés: csak a saját tételhez
  await rpc(db.pool, anon, 'share_add_comment', { p_token: token, p_item_id: loan, p_body: 'Jövő héten utalom' });
  await rejects(rpc(db.pool, anon, 'share_add_comment', { p_token: token, p_item_id: belaItem, p_body: 'hack' }), /Nincs ilyen/);
  await rejects(rpc(db.pool, anon, 'share_add_comment', { p_token: token, p_item_id: loan, p_body: '   ' }), /check/);

  // „utaltam”: csak ahol ő tartozik, hátralékig
  await rejects(rpc(db.pool, anon, 'share_claim', { p_token: token, p_item_id: mine, p_amount: 5, p_note: null }), /nem jelezhetsz/);
  await rejects(rpc(db.pool, anon, 'share_claim', { p_token: token, p_item_id: loan, p_amount: 12001, p_note: null }), /több/);
  await rejects(rpc(db.pool, anon, 'share_claim', { p_token: token, p_item_id: belaItem, p_amount: 1, p_note: null }), /Nincs ilyen/);
  const claim = await rpc(db.pool, anon, 'share_claim', { p_token: token, p_item_id: loan, p_amount: 5000, p_note: 'átutalás' });

  // függő jelzés nem számít, jóváhagyás után igen
  const paid = async (id) => Number((await db.pool.query('select public._paid($1) v', [id])).rows[0].v);
  assert.equal(await paid(loan), 0);
  await rpc(db.pool, asA(), 'admin_entry_state', { p_id: claim, p_action: 'jovahagyva' });
  assert.equal(await paid(loan), 5000);
  await rejects(rpc(db.pool, asA(), 'admin_entry_state', { p_id: claim, p_action: 'elutasitva' }), /már döntöttél/);

  // a másik fél jelzésének összege nem írható át
  await rejects(db.pool.query(`update public.entries set amount = 1 where id = $1`, [claim]), /nem írható át/);

  // tárgy: „visszaadtam” egyszer
  const ret = await rpc(db.pool, anon, 'share_claim', { p_token: token, p_item_id: book, p_amount: null, p_note: null });
  await rejects(rpc(db.pool, anon, 'share_claim', { p_token: token, p_item_id: book, p_amount: null, p_note: null }), /már jelezted/);
  await rpc(db.pool, asA(), 'admin_entry_state', { p_id: ret, p_action: 'elutasitva' });

  // kikapcsolt megosztás: semmi
  await rpc(db.pool, asA(), 'admin_update_person', { p_id: pAnna, p_name: null, p_share_enabled: false });
  assert.equal(await rpc(db.pool, anon, 'share_view', { p_token: token }), null);
  await rejects(rpc(db.pool, anon, 'share_add_comment', { p_token: token, p_item_id: loan, p_body: 'x' }), /nem érvényes/);
  await rejects(rpc(db.pool, anon, 'share_claim', { p_token: token, p_item_id: loan, p_amount: 1, p_note: null }), /nem érvényes/);
  await rpc(db.pool, asA(), 'admin_update_person', { p_id: pAnna, p_name: null, p_share_enabled: true });
  assert.ok(await rpc(db.pool, anon, 'share_view', { p_token: token }));

  // szerkesztés, lezárás, törlés: napló, és véglegesen semmi sem törölhető
  await rpc(db.pool, asA(), 'admin_update_item', {
    p_id: loan, p_direction: 'tartozik', p_title: 'Koncertjegy (2 db)', p_amount: 14000,
    p_currency: 'HUF', p_occurred_on: '2026-11-01', p_due_on: null });
  await rpc(db.pool, asA(), 'admin_item_state', { p_id: mine, p_action: 'close', p_note: 'kiegyeztünk' });
  await rpc(db.pool, asA(), 'admin_item_state', { p_id: book, p_action: 'delete', p_note: null });
  await rejects(rpc(db.pool, anon, 'share_claim', { p_token: token, p_item_id: mine, p_amount: 1, p_note: null }), /nem jelezhetsz/);
  await rejects(db.pool.query(`delete from public.items where id = $1`, [book]), /Végleges törlés/);
  await rejects(db.pool.query(`delete from public.comments`), /Végleges törlés/);
  await rejects(db.pool.query(`update public.audit_log set actor = 'x'`), /napló nem módosítható/);
  await rejects(db.pool.query(`delete from public.audit_log`), /napló nem módosítható/);

  const log = await rpc(db.pool, asA(), 'admin_log', { p_person_id: pAnna });
  const kinds = log.map((l) => `${l.table}:${l.action}:${l.actor}`);
  assert.ok(kinds.includes('comments:insert:partner'));
  assert.ok(kinds.includes('entries:insert:partner'));
  assert.ok(kinds.includes('people:update:en'), 'a megosztás ki/be kapcsolása látszik az admin naplóban');
  const edit = log.find((l) => l.table === 'items' && l.action === 'update' && l.old?.amount === 12000);
  assert.equal(edit.new.amount, 14000);
  assert.ok(log.every((l) => !JSON.stringify(l).includes(token)));

  const view2 = await rpc(db.pool, anon, 'share_view', { p_token: token });
  assert.ok(view2.items.find((i) => i.id === book).deleted_at, 'a törölt tétel is látszik, jelölve');
  assert.ok(view2.log.some((l) => l.table === 'items' && l.new?.deleted_at));
});
