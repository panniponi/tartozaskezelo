import { rpc, auth, AuthError } from './api.js';
import {
  esc, money, fmtDate, today, itemState, balance, balanceLines, historyHtml,
  itemDetailsHtml, itemSummaryHtml,
} from './common.js';

const $view = document.getElementById('view');
const $dlg = document.getElementById('dlg');
const $logout = document.getElementById('logout');

let people = [];
let tab = 'items';

// ───────── segédek ─────────
function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = msg; t.setAttribute('role', 'status');
  document.body.append(t);
  setTimeout(() => t.remove(), 2600);
}

function parseAmount(v) {
  const n = Number(String(v || '').replace(/[\s ]/g, '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

const shareUrl = (p) => new URL('megosztas.html', location.href).href.split('#')[0] + '#' + p.share_token;

// Párbeszédablak űrlappal. onSubmit(FormData) → hiba esetén dob; siker után bezár és újratölt.
function openForm({ title, intro = '', body, submit, danger = false, onSubmit }) {
  $dlg.innerHTML = `<form method="dialog" novalidate>
      <h2>${title}</h2>${intro ? `<p class="muted" style="margin:0">${intro}</p>` : ''}
      ${body}
      <p class="err" role="alert"></p>
      <div class="row end">
        <button type="button" class="btn btn-glass" data-close>Mégse</button>
        <button type="submit" class="btn ${danger ? 'btn-glass btn-danger' : 'btn-grad'}">${submit}</button>
      </div></form>`;
  const form = $dlg.querySelector('form');
  const err = form.querySelector('.err');
  form.querySelector('[data-close]').onclick = () => $dlg.close();
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true; err.textContent = '';
    try {
      await onSubmit(new FormData(form), form);
      $dlg.close();
      await refresh();
    } catch (e) {
      if (e instanceof AuthError) { $dlg.close(); return showLogin(e.message); }
      err.textContent = e.message;
    } finally { btn.disabled = false; }
  };
  $dlg.showModal();
  form.querySelector('input:not([type=radio]):not([readonly]), textarea')?.focus();
  return form;
}

async function act(fn, args, okMsg) {
  try {
    await rpc(fn, args, true);
    if (okMsg) toast(okMsg);
    await refresh();
  } catch (e) {
    if (e instanceof AuthError) return showLogin(e.message);
    toast(e.message);
  }
}

// ───────── bejelentkezés ─────────
function showLogin(msg = '') {
  $logout.hidden = true;
  $view.innerHTML = `<section class="center">
    <span class="pill">Saját felület</span>
    <h1>Belépés</h1>
    <p class="lead">Csak neked. Akivel megosztod, az a saját linkjén látja a dolgait.</p>
    <form class="glass" id="login" style="margin-top:20px">
      <label class="field"><span>E-mail-cím</span><input name="email" type="email" autocomplete="username" required></label>
      <label class="field"><span>Jelszó</span><input name="password" type="password" autocomplete="current-password" required></label>
      <p class="err" role="alert">${esc(msg)}</p>
      <button class="btn btn-grad" type="submit">Belépés</button>
    </form></section>`;
  const f = document.getElementById('login');
  f.onsubmit = async (ev) => {
    ev.preventDefault();
    const b = f.querySelector('button'); b.disabled = true;
    try {
      await auth.signIn(f.email.value.trim(), f.password.value);
      await refresh();
    } catch (e) { f.querySelector('.err').textContent = e.message; }
    finally { b.disabled = false; }
  };
}
$logout.onclick = async () => { await auth.signOut(); showLogin(); };

// ───────── adatok ─────────
async function refresh() {
  if (!auth.session) return showLogin();
  try {
    people = await rpc('admin_overview', {}, true) || [];
  } catch (e) {
    if (e instanceof AuthError) return showLogin(e.message);
    $view.innerHTML = `<div class="notice warn">Nem sikerült betölteni: ${esc(e.message)}</div>`;
    return;
  }
  $logout.hidden = false;
  render();
}

function render() {
  const m = location.hash.match(/^#\/p\/([0-9a-f-]{36})$/);
  const p = m && people.find((x) => x.id === m[1]);
  if (p) renderPerson(p); else renderList();
}
addEventListener('hashchange', () => { tab = 'items'; scrollTo(0, 0); if (auth.session) refresh(); });
// visszatéréskor (pl. másik lapról) friss adatok, hogy az új jelzések látsszanak
document.addEventListener('visibilitychange', () => { if (!document.hidden && auth.session && !$dlg.open) refresh(); });

function sumHtml(items, entries, termLines, linesOverride = null) {
  const b = balance(items, entries);
  const lines = linesOverride || balanceLines(b.cur, 'admin');
  const objs = [
    b.objectsOut.length ? `<div><div class="k">Kölcsönadott tárgy</div><div class="zero">${b.objectsOut.length} db kint van</div></div>` : '',
    b.objectsIn.length ? `<div><div class="k">Kölcsönkapott tárgy</div><div class="zero">${b.objectsIn.length} db nálad van</div></div>` : '',
  ].join('');
  return `<section class="sum" aria-label="Egyenleg">
    <div class="nums">
      ${lines.length ? lines.map((l) => `<div><div class="k">${l.label} · ${l.cur === 'HUF' ? 'forint' : 'euró'}</div><div class="v ${l.forMe ? '' : 'give'}">${l.text}</div></div>`).join('') : '<div><div class="k">Egyenleg</div><div class="zero">Kvittek vagytok. ✦</div></div>'}
      ${objs}
    </div>
    <div class="term" aria-hidden="true">${termLines(b)}</div>
  </section>`;
}

// ───────── lista ─────────
function renderList() {
  const allItems = people.flatMap((p) => p.items);
  const allEntries = people.flatMap((p) => p.entries);
  const open = allItems.filter((i) => itemState(i, allEntries).status === 'nyitott').length;
  // Összesítésnél nem nettósítunk személyek között: külön, mennyi jár és mennyit kell adnod
  const tot = { get: { HUF: 0, EUR: 0 }, give: { HUF: 0, EUR: 0 } };
  for (const p of people) {
    const c = balance(p.items, p.entries).cur;
    for (const k of ['HUF', 'EUR']) { if (c[k] > 0) tot.get[k] += c[k]; else tot.give[k] -= c[k]; }
  }
  const totLines = [];
  for (const k of ['HUF', 'EUR']) {
    if (Math.round(tot.get[k] * 100)) totLines.push({ cur: k, text: money(tot.get[k], k), label: 'Neked jár összesen', forMe: true });
    if (Math.round(tot.give[k] * 100)) totLines.push({ cur: k, text: money(tot.give[k], k), label: 'Neked kell adnod összesen', forMe: false });
  }
  $view.innerHTML = `
    <span class="pill">Ki, mennyivel</span>
    <h1>Tartozások <span>egy helyen</span></h1>
    <p class="lead">Pénz és kölcsönadott tárgyak, mindkét irányban. Mindenki csak a saját linkjén látja a maga dolgait.</p>
    ${sumHtml(allItems, allEntries, (b) => `
      <span class="dim">&gt; ${people.length} személy</span><br>
      <span class="dim">&gt; ${open} nyitott tétel</span>
      <div class="box">${b.pending ? `${b.pending} „utaltam / visszaadtam” jelzés vár jóváhagyásra` : 'nincs jóváhagyásra váró jelzés'}</div>
      <span class="run">${b.pending ? '! nézz rá' : '✓ nincs teendőd'}</span>`, totLines)}
    <p class="label"><span>Személyek</span><button class="btn btn-glass btn-sm" id="add-person">+ Új személy</button></p>
    ${people.length ? `<section class="people">${people.map(personCard).join('')}</section>`
      : '<div class="glass empty">Még nincs senki. Vedd fel az első személyt.</div>'}`;
  document.getElementById('add-person').onclick = () => openForm({
    title: 'Új személy',
    body: '<label class="field"><span>Név</span><input name="name" maxlength="120" required></label>',
    submit: 'Felvétel',
    onSubmit: async (fd) => {
      const name = String(fd.get('name') || '').trim();
      if (!name) throw new Error('Add meg a nevet.');
      const id = await rpc('admin_add_person', { p_name: name }, true);
      location.hash = `#/p/${id}`;
    },
  });
}

function personCard(p) {
  const b = balance(p.items, p.entries);
  const lines = balanceLines(b.cur, 'admin');
  return `<a class="glass person ${lines.some((l) => !l.forMe) ? 'kek' : ''}" href="#/p/${p.id}">
    <h2>${esc(p.name)}</h2>
    <div class="bal">
      ${lines.length ? lines.map((l) => `<span class="muted">${l.label}: <b style="color:var(--ink)">${l.text}</b></span>`).join('') : '<span class="muted">Kvittek vagytok</span>'}
      ${b.objectsOut.length ? `<span class="muted">Nála: ${b.objectsOut.map((i) => esc(i.title)).join(', ')}</span>` : ''}
      ${b.objectsIn.length ? `<span class="muted">Nálad: ${b.objectsIn.map((i) => esc(i.title)).join(', ')}</span>` : ''}
    </div>
    <div class="foot">
      ${b.pending ? `<span class="chip chip-fuggo">${b.pending} jóváhagyásra vár</span>` : ''}
      ${p.share_enabled ? '' : '<span class="chip">Link kikapcsolva</span>'}
    </div></a>`;
}

// ───────── személy ─────────
function renderPerson(p) {
  const states = new Map(p.items.map((i) => [i.id, itemState(i, p.entries)]));
  const active = p.items.filter((i) => states.get(i.id).status === 'nyitott');
  const rest = p.items.filter((i) => states.get(i.id).status !== 'nyitott');
  const url = shareUrl(p);

  $view.innerHTML = `
    <p style="margin:0 0 6px"><a href="#/" class="linkbtn" style="padding-left:0">← Mindenki</a></p>
    <span class="pill">Személy</span>
    <h1>${esc(p.name)}</h1>
    <button class="linkbtn" id="rename" style="padding-left:0">Átnevezés</button>
    ${sumHtml(p.items, p.entries, (b) => `
      <span class="dim">&gt; ${active.length} nyitott tétel</span><br>
      <span class="dim">&gt; link: ${p.share_enabled ? 'bekapcsolva' : 'kikapcsolva'}</span>
      <div class="box">${b.pending ? `${b.pending} „utaltam / visszaadtam” jelzés vár jóváhagyásra` : 'nincs jóváhagyásra váró jelzés'}</div>
      <span class="run">${b.pending ? '! nézz rá' : '✓ nincs teendőd'}</span>`)}

    <section class="glass kek" style="margin-top:18px">
      <div class="row" style="justify-content:space-between">
        <h2 style="font-size:17px">Megosztott link</h2>
        <span class="chip ${p.share_enabled ? 'chip-rendezve' : ''}">${p.share_enabled ? 'Bekapcsolva' : 'Kikapcsolva'}</span>
      </div>
      <p class="muted" style="margin:6px 0 12px;font-size:14px">${p.share_enabled
        ? `Aki megkapja, belépés nélkül látja ${esc(p.name)} tételeit, megjegyzést írhat és jelezheti, ha fizetett. Mást nem lát és nem módosíthat.`
        : 'Kikapcsolva a link nem mutat semmit. Visszakapcsolva ugyanez a link működik újra.'}</p>
      <div class="share-box">
        <input readonly value="${esc(url)}" aria-label="Megosztott link" id="share-url">
        <button class="btn btn-glass btn-sm" id="copy" ${p.share_enabled ? '' : 'disabled'}>Másolás</button>
      </div>
      <div class="row" style="margin-top:10px">
        <button class="btn btn-glass btn-sm ${p.share_enabled ? 'btn-danger' : 'btn-ok'}" id="toggle-share">${p.share_enabled ? 'Link kikapcsolása' : 'Link bekapcsolása'}</button>
        ${p.share_enabled ? `<a class="linkbtn" href="${esc(url)}" target="_blank" rel="noopener">Megnézem, ő mit lát →</a>` : ''}
      </div>
    </section>

    <div class="tabs" role="tablist">
      <button role="tab" aria-selected="${tab === 'items'}" data-tab="items">Tételek</button>
      <button role="tab" aria-selected="${tab === 'log'}" data-tab="log">Előzmény</button>
    </div>
    <section id="tab-items" ${tab === 'items' ? '' : 'hidden'}>
      <div class="row" style="margin-bottom:12px"><button class="btn btn-grad" id="add-item">+ Új tétel</button></div>
      <div class="items">${active.length ? active.map((i) => itemCard(p, i, states.get(i.id))).join('') : '<div class="glass empty">Nincs nyitott tétel.</div>'}</div>
      ${rest.length ? `<details style="margin-top:18px"><summary class="label" style="cursor:pointer;margin:0 0 12px">Rendezett, lezárt és törölt tételek (${rest.length})</summary>
        <div class="items">${rest.map((i) => itemCard(p, i, states.get(i.id))).join('')}</div></details>` : ''}
    </section>
    <section id="tab-log" ${tab === 'log' ? '' : 'hidden'}><p class="muted">Betöltés…</p></section>`;

  $view.querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => { tab = b.dataset.tab; renderPerson(p); }; });
  if (tab === 'log') loadLog(p);

  document.getElementById('rename').onclick = () => openForm({
    title: 'Átnevezés',
    body: `<label class="field"><span>Név</span><input name="name" maxlength="120" value="${esc(p.name)}" required></label>`,
    submit: 'Mentés',
    onSubmit: async (fd) => {
      const name = String(fd.get('name') || '').trim();
      if (!name) throw new Error('Add meg a nevet.');
      await rpc('admin_update_person', { p_id: p.id, p_name: name, p_share_enabled: null }, true);
    },
  });
  document.getElementById('copy').onclick = async () => {
    try { await navigator.clipboard.writeText(url); toast('✓ Link a vágólapon'); }
    catch { const i = document.getElementById('share-url'); i.select(); document.execCommand('copy'); toast('✓ Link a vágólapon'); }
  };
  document.getElementById('toggle-share').onclick = () => {
    if (!p.share_enabled) return act('admin_update_person', { p_id: p.id, p_name: null, p_share_enabled: true }, 'Link bekapcsolva');
    openForm({
      title: 'Link kikapcsolása',
      intro: `Amíg ki van kapcsolva, ${esc(p.name)} a linken csak annyit lát, hogy nem elérhető. Bármikor visszakapcsolhatod, a link ugyanaz marad.`,
      body: '', submit: 'Kikapcsolom', danger: true,
      onSubmit: () => rpc('admin_update_person', { p_id: p.id, p_name: null, p_share_enabled: false }, true),
    });
  };
  document.getElementById('add-item').onclick = () => itemForm(p);
  bindItemActions(p, states);
}

async function loadLog(p) {
  const box = document.getElementById('tab-log');
  try {
    const log = await rpc('admin_log', { p_person_id: p.id }, true);
    box.innerHTML = historyHtml(log, { view: 'admin', personName: p.name, items: new Map(p.items.map((i) => [i.id, i])), entries: p.entries });
  } catch (e) {
    if (e instanceof AuthError) return showLogin(e.message);
    box.innerHTML = `<div class="notice warn">${esc(e.message)}</div>`;
  }
}

function itemCard(p, i, st) {
  const off = st.status === 'torolve';
  const btn = (a, label, cls = '') => `<button class="btn btn-glass btn-sm ${cls}" data-act="${a}" data-id="${i.id}">${label}</button>`;
  const actions = off ? btn('restore', 'Visszaállítás') : [
    st.status === 'nyitott' ? btn('entry', i.kind === 'penz' ? 'Törlesztés' : 'Visszakaptam / visszaadtam') : '',
    btn('comment', 'Megjegyzés'),
    btn('edit', 'Szerkesztés'),
    i.closed_at ? btn('reopen', 'Újranyitás') : btn('close', 'Lezárás'),
    btn('delete', 'Törlés', 'btn-danger'),
  ].join('');
  const entryActions = (e) => {
    if (e.deleted_at) return `<button class="linkbtn" data-eact="restore" data-id="${e.id}">Visszaállítás</button>`;
    if (e.status === 'fuggo') return `<button class="btn btn-glass btn-sm btn-ok" data-eact="jovahagyva" data-id="${e.id}">Jóváhagyom</button>
      <button class="btn btn-glass btn-sm btn-danger" data-eact="elutasitva" data-id="${e.id}">Elutasítom</button>`;
    if (e.status === 'jovahagyva') return `<button class="linkbtn" data-eact="delete" data-id="${e.id}">Törlés</button>`;
    return '';
  };
  return `<article class="glass item ${off ? 'is-off' : ''} ${i.direction === 'tartozom' ? 'kek' : ''}" id="item-${i.id}">
    ${itemSummaryHtml(i, st, 'admin')}
    ${itemDetailsHtml(i, st, p.comments, 'admin', entryActions)}
    <div class="it-actions">${actions}</div></article>`;
}

function bindItemActions(p, states) {
  $view.querySelectorAll('[data-act]').forEach((b) => {
    const i = p.items.find((x) => x.id === b.dataset.id);
    const st = states.get(i.id);
    b.onclick = () => {
      switch (b.dataset.act) {
        case 'edit': return itemForm(p, i);
        case 'entry': return entryForm(i, st);
        case 'comment': return openForm({
          title: 'Megjegyzés', intro: `„${esc(i.title)}” – ${esc(p.name)} is látja.`,
          body: '<label class="field"><span>Szöveg</span><textarea name="body" maxlength="2000" required></textarea></label>',
          submit: 'Elküldés',
          onSubmit: async (fd) => {
            const body = String(fd.get('body') || '').trim();
            if (!body) throw new Error('Írj valamit.');
            await rpc('admin_add_comment', { p_item_id: i.id, p_body: body }, true);
          },
        });
        case 'close': {
          const warn = i.kind === 'penz' && st.left > 0
            ? `<div class="notice warn">Még ${money(st.left, i.currency)} hátralék van. Lezárás után ez <b>elengedettnek</b> számít, és nem kerül bele az egyenlegbe.</div>` : '';
          return openForm({
            title: 'Tétel lezárása', intro: `„${esc(i.title)}”`,
            body: `${warn}<label class="field"><span>Megjegyzés a lezáráshoz <small>(nem kötelező)</small></span><input name="note" maxlength="500"></label>`,
            submit: 'Lezárom',
            onSubmit: (fd) => rpc('admin_item_state', { p_id: i.id, p_action: 'close', p_note: String(fd.get('note') || '') }, true),
          });
        }
        case 'reopen': return act('admin_item_state', { p_id: i.id, p_action: 'reopen', p_note: null }, 'Újranyitva');
        case 'restore': return act('admin_item_state', { p_id: i.id, p_action: 'restore', p_note: null }, 'Visszaállítva');
        case 'delete': return openForm({
          title: 'Tétel törlése', danger: true,
          intro: `„${esc(i.title)}” törölt jelölést kap: nem számít bele az egyenlegbe, de az előzményben megmarad (${esc(p.name)} is látja), és visszaállítható.`,
          body: '', submit: 'Törlöm',
          onSubmit: () => rpc('admin_item_state', { p_id: i.id, p_action: 'delete', p_note: null }, true),
        });
      }
    };
  });
  $view.querySelectorAll('[data-eact]').forEach((b) => {
    const a = b.dataset.eact;
    b.onclick = () => act('admin_entry_state', { p_id: b.dataset.id, p_action: a },
      { jovahagyva: '✓ Jóváhagyva', elutasitva: 'Elutasítva', delete: 'Törölve', restore: 'Visszaállítva' }[a]);
  });
}

function itemForm(p, i = null) {
  const v = i || { direction: 'tartozik', kind: 'penz', title: '', reason: '', amount: '', currency: 'HUF', occurred_on: today(), due_on: '' };
  const radio = (name, val, label, disabled = false) =>
    `<label><input type="radio" name="${name}" value="${val}" ${v[name] === val ? 'checked' : ''} ${disabled ? 'disabled' : ''}><span>${label}</span></label>`;
  const form = openForm({
    title: i ? 'Tétel szerkesztése' : `Új tétel – ${esc(p.name)}`,
    intro: i ? 'A változás az előzményben látszik (mi volt és mi lett).' : '',
    body: `
      <div class="field"><span>Típus</span><div class="seg">${radio('kind', 'penz', 'Pénz', !!i)}${radio('kind', 'targy', 'Tárgy', !!i)}</div>
        ${i ? '<small>A típus utólag nem változtatható.</small>' : ''}</div>
      <div class="field"><span>Irány</span><div class="seg">
        ${radio('direction', 'tartozik', `<span data-k="penz">${esc(p.name)} tartozik nekem</span><span data-k="targy">Kölcsönadtam neki</span>`)}
        ${radio('direction', 'tartozom', `<span data-k="penz">Én tartozom neki</span><span data-k="targy">Kölcsönkaptam tőle</span>`)}
      </div></div>
      <label class="field"><span data-k="penz">Mi az oka?</span><span data-k="targy">Mi a tárgy?</span>
        <input name="title" maxlength="200" value="${esc(v.title)}" required></label>
      <label class="field" data-k="targy"><span>Mi az oka? <small>(nem kötelező)</small></span>
        <input name="reason" maxlength="500" value="${esc(v.reason || '')}" placeholder="pl. nyaraláshoz kellett"></label>
      <div class="grid2" data-k="penz">
        <label class="field"><span>Összeg</span><input name="amount" inputmode="decimal" value="${v.amount ?? ''}" placeholder="pl. 12 000"></label>
        <label class="field"><span>Pénznem</span><select name="currency">
          <option value="HUF" ${v.currency === 'HUF' ? 'selected' : ''}>forint (Ft)</option>
          <option value="EUR" ${v.currency === 'EUR' ? 'selected' : ''}>euró (€)</option></select></label>
      </div>
      <div class="grid2">
        <label class="field"><span>Mikor keletkezett?</span><input type="date" name="occurred_on" value="${v.occurred_on || ''}" required></label>
        <label class="field"><span>Határidő <small>(nem kötelező)</small></span><input type="date" name="due_on" value="${v.due_on || ''}"></label>
      </div>`,
    submit: i ? 'Mentés' : 'Felvétel',
    onSubmit: async (fd) => {
      const kind = i ? i.kind : fd.get('kind');
      const title = String(fd.get('title') || '').trim();
      if (!title) throw new Error(kind === 'penz' ? 'Add meg az okát.' : 'Add meg a tárgyat.');
      let amount = null, currency = null;
      if (kind === 'penz') {
        amount = parseAmount(fd.get('amount'));
        if (!amount) throw new Error('Adj meg pozitív összeget.');
        currency = fd.get('currency');
      }
      const occurred = fd.get('occurred_on') || today();
      const due = fd.get('due_on') || null;
      const reason = kind === 'targy' ? String(fd.get('reason') || '').trim() || null : null;
      if (i) {
        await rpc('admin_update_item', { p_id: i.id, p_direction: fd.get('direction'), p_title: title, p_amount: amount,
          p_currency: currency, p_occurred_on: occurred, p_due_on: due, p_reason: reason }, true);
      } else {
        await rpc('admin_add_item', { p_person_id: p.id, p_direction: fd.get('direction'), p_kind: kind, p_title: title,
          p_amount: amount, p_currency: currency, p_occurred_on: occurred, p_due_on: due, p_reason: reason }, true);
      }
    },
  });
  const sync = () => {
    const kind = i ? i.kind : form.querySelector('[name=kind]:checked').value;
    form.querySelectorAll('[data-k]').forEach((el) => { el.hidden = el.dataset.k !== kind; });
  };
  form.querySelectorAll('[name=kind]').forEach((r) => { r.onchange = sync; });
  sync();
}

function entryForm(i, st) {
  const money_ = i.kind === 'penz';
  const intro = money_
    ? (i.direction === 'tartozik' ? 'Mennyit adott vissza?' : 'Mennyit adtál vissza?') + ` Hátralék: <b>${money(st.left, i.currency)}</b>`
    : (i.direction === 'tartozik' ? 'Visszakaptad a tárgyat?' : 'Visszaadtad a tárgyat?');
  openForm({
    title: money_ ? 'Törlesztés rögzítése' : 'Visszaadás rögzítése',
    intro: `„${esc(i.title)}” · ${intro}`,
    body: `
      ${money_ ? `<label class="field"><span>Összeg (${i.currency === 'HUF' ? 'Ft' : '€'})</span><input name="amount" inputmode="decimal" value="${st.left > 0 ? st.left : ''}" required></label>` : ''}
      <label class="field"><span>Dátum</span><input type="date" name="date" value="${today()}" required></label>
      <label class="field"><span>Megjegyzés <small>(nem kötelező)</small></span><input name="note" maxlength="500"></label>`,
    submit: money_ ? 'Rögzítés' : (i.direction === 'tartozik' ? 'Visszakaptam' : 'Visszaadtam'),
    onSubmit: async (fd) => {
      let amount = null;
      if (money_) {
        amount = parseAmount(fd.get('amount'));
        if (!amount) throw new Error('Adj meg pozitív összeget.');
      }
      await rpc('admin_add_entry', { p_item_id: i.id, p_amount: amount, p_happened_on: fd.get('date') || today(), p_note: String(fd.get('note') || '') }, true);
    },
  });
}

refresh();
