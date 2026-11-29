import { rpc } from './api.js';
import {
  OWNER, esc, money, itemState, balance, balanceLines, historyHtml, itemDetailsHtml, itemSummaryHtml,
} from './common.js';

const $view = document.getElementById('view');
const $dlg = document.getElementById('dlg');
const token = decodeURIComponent(location.hash.slice(1)).trim().toLowerCase();
let tab = 'items';

function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = msg; t.setAttribute('role', 'status');
  document.body.append(t);
  setTimeout(() => t.remove(), 2600);
}
const parseAmount = (v) => {
  const n = Number(String(v || '').replace(/[\s ]/g, '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
};

function unavailable() {
  $view.innerHTML = `<section class="center">
    <span class="pill">Nem elérhető</span>
    <h1>Ez a link <span>most nem él</span></h1>
    <p class="lead">Lehet, hogy elírás van benne, vagy épp nincs bekapcsolva. Ha kérdésed van, szólj ${esc(OWNER)}nak.</p></section>`;
}

async function load() {
  if (!/^[0-9a-f]{64}$/.test(token)) return unavailable();
  let data;
  try { data = await rpc('share_view', { p_token: token }); }
  catch (e) { $view.innerHTML = `<div class="notice warn">Nem sikerült betölteni: ${esc(e.message)}</div>`; return; }
  if (!data) return unavailable();
  render(data);
}

function render(d) {
  const states = new Map(d.items.map((i) => [i.id, itemState(i, d.entries)]));
  const visible = d.items.filter((i) => states.get(i.id).status === 'nyitott');
  const rest = d.items.filter((i) => states.get(i.id).status !== 'nyitott');
  const b = balance(d.items, d.entries);
  const lines = balanceLines(b.cur, 'partner');
  const objs = [
    b.objectsOut.length ? `<div><div class="k">Nálad van (${esc(OWNER)} kölcsönadta)</div><div class="zero">${b.objectsOut.map((i) => esc(i.title)).join(', ')}</div></div>` : '',
    b.objectsIn.length ? `<div><div class="k">${esc(OWNER)}nál van (te adtad kölcsön)</div><div class="zero">${b.objectsIn.map((i) => esc(i.title)).join(', ')}</div></div>` : '',
  ].join('');

  $view.innerHTML = `
    <span class="pill">${esc(OWNER)} megosztotta veled</span>
    <h1>Szia, <span>${esc(d.name)}!</span></h1>
    <p class="lead">Itt látod, mi van köztetek nyilvántartva, és mi történt vele eddig. Szerkeszteni nem tudsz, de írhatsz megjegyzést, és jelezheted, ha fizettél vagy visszaadtál valamit.</p>
    <section class="sum" aria-label="Egyenleg">
      <div class="nums">
        ${lines.length ? lines.map((l) => `<div><div class="k">${l.label} · ${l.cur === 'HUF' ? 'forint' : 'euró'}</div><div class="v ${l.forMe ? '' : 'give'}">${l.text}</div></div>`).join('') : '<div><div class="k">Egyenleg</div><div class="zero">Kvittek vagytok. ✦</div></div>'}
        ${objs}
      </div>
      <div class="term" aria-hidden="true">
        <span class="dim">&gt; ${visible.length} nyitott tétel</span><br>
        <span class="dim">&gt; ${b.pending ? `${b.pending} jelzésed vár` : 'nincs függő jelzés'}</span>
        <div class="box">${b.pending ? `${esc(OWNER)} még nem hagyta jóvá` : 'minden naprakész'}</div>
        <span class="run">${b.pending ? '… türelem' : '✓ rendben'}</span>
      </div>
    </section>
    <div class="tabs" role="tablist">
      <button role="tab" aria-selected="${tab === 'items'}" data-tab="items">Tételek</button>
      <button role="tab" aria-selected="${tab === 'log'}" data-tab="log">Előzmény</button>
    </div>
    <section ${tab === 'items' ? '' : 'hidden'}>
      <div class="items">${visible.length ? visible.map((i) => card(d, i, states.get(i.id))).join('') : '<div class="glass empty">Nincs nyitott tétel.</div>'}</div>
      ${rest.length ? `<details style="margin-top:18px"><summary class="label" style="cursor:pointer;margin:0 0 12px">Rendezett, lezárt és törölt tételek (${rest.length})</summary>
        <div class="items">${rest.map((i) => card(d, i, states.get(i.id))).join('')}</div></details>` : ''}
    </section>
    <section ${tab === 'log' ? '' : 'hidden'}>
      ${historyHtml(d.log, { view: 'partner', personName: d.name, items: new Map(d.items.map((i) => [i.id, i])) })}
    </section>
    <p class="mini" style="margin-top:28px">Ezt a linket csak neked szánták, ne küldd tovább.</p>`;

  $view.querySelectorAll('[data-tab]').forEach((x) => { x.onclick = () => { tab = x.dataset.tab; render(d); }; });
  $view.querySelectorAll('[data-act]').forEach((x) => {
    const i = d.items.find((it) => it.id === x.dataset.id);
    x.onclick = () => (x.dataset.act === 'claim' ? claimForm(i, states.get(i.id)) : commentForm(i));
  });
}

function card(d, i, st) {
  const off = st.status === 'torolve';
  const canClaim = !off && st.status === 'nyitott' && i.direction === 'tartozik' &&
    (i.kind === 'penz' ? st.left > 0 : st.pending.length === 0);
  const actions = off ? '' : `
    ${canClaim ? `<button class="btn btn-grad btn-sm" data-act="claim" data-id="${i.id}">${i.kind === 'penz' ? 'Utaltam' : 'Visszaadtam'}</button>` : ''}
    <button class="btn btn-glass btn-sm" data-act="comment" data-id="${i.id}">Megjegyzés</button>`;
  return `<article class="glass item ${off ? 'is-off' : ''} ${i.direction === 'tartozom' ? 'kek' : ''}">
    ${itemSummaryHtml(i, st, 'partner')}
    ${itemDetailsHtml(i, st, d.comments, 'partner')}
    ${actions.trim() ? `<div class="it-actions">${actions}</div>` : ''}</article>`;
}

function openForm({ title, intro, body, submit, onSubmit }) {
  $dlg.innerHTML = `<form novalidate>
    <h2>${title}</h2><p class="muted" style="margin:0">${intro}</p>${body}
    <p class="err" role="alert"></p>
    <div class="row end"><button type="button" class="btn btn-glass" data-close>Mégse</button>
    <button type="submit" class="btn btn-grad">${submit}</button></div></form>`;
  const f = $dlg.querySelector('form');
  f.querySelector('[data-close]').onclick = () => $dlg.close();
  f.onsubmit = async (ev) => {
    ev.preventDefault();
    const btn = f.querySelector('[type=submit]'); btn.disabled = true;
    try { await onSubmit(new FormData(f)); $dlg.close(); await load(); }
    catch (e) { f.querySelector('.err').textContent = e.message; }
    finally { btn.disabled = false; }
  };
  $dlg.showModal();
  f.querySelector('input, textarea')?.focus();
}

function commentForm(i) {
  openForm({
    title: 'Megjegyzés',
    intro: `„${esc(i.title)}” – ${esc(OWNER)} is látja, és utólag nem módosítható.`,
    body: '<label class="field"><span>Szöveg</span><textarea name="body" maxlength="2000" required></textarea></label>',
    submit: 'Elküldés',
    onSubmit: async (fd) => {
      const body = String(fd.get('body') || '').trim();
      if (!body) throw new Error('Írj valamit.');
      await rpc('share_add_comment', { p_token: token, p_item_id: i.id, p_body: body });
      toast('✓ Elküldve');
    },
  });
}

function claimForm(i, st) {
  const penz = i.kind === 'penz';
  openForm({
    title: penz ? 'Utaltam' : 'Visszaadtam',
    intro: `„${esc(i.title)}” · ${esc(OWNER)} jóváhagyása után számít bele az egyenlegbe.${penz ? ` Hátralék: <b>${money(st.left, i.currency)}</b>` : ''}`,
    body: `${penz ? `<label class="field"><span>Összeg (${i.currency === 'HUF' ? 'Ft' : '€'})</span><input name="amount" inputmode="decimal" value="${st.left}" required></label>` : ''}
      <label class="field"><span>Megjegyzés <small>(nem kötelező)</small></span><input name="note" maxlength="500" placeholder="${penz ? 'pl. átutalás, közlemény' : ''}"></label>`,
    submit: 'Jelzem',
    onSubmit: async (fd) => {
      let amount = null;
      if (penz) {
        amount = parseAmount(fd.get('amount'));
        if (!amount) throw new Error('Adj meg pozitív összeget.');
        if (amount > st.left) throw new Error(`Legfeljebb ${money(st.left, i.currency)} lehet.`);
      }
      await rpc('share_claim', { p_token: token, p_item_id: i.id, p_amount: amount, p_note: String(fd.get('note') || '') });
      toast('✓ Jelezve, jóváhagyásra vár');
    },
  });
}

addEventListener('hashchange', () => location.reload());
load();
