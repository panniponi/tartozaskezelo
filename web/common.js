// Közös számítás és megjelenítés a saját felülethez és a megosztott oldalhoz.
export const OWNER = window.TK_CONFIG?.OWNER_NAME || 'Panni';

export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const nf = {
  HUF: new Intl.NumberFormat('hu-HU', { maximumFractionDigits: 0 }),
  EUR: new Intl.NumberFormat('hu-HU', { minimumFractionDigits: 0, maximumFractionDigits: 2 }),
};
export const money = (amount, cur) => `${nf[cur].format(Number(amount))} ${cur === 'HUF' ? 'Ft' : '€'}`;

export function fmtDate(d) {
  if (!d) return '';
  const [y, m, day] = String(d).slice(0, 10).split('-').map(Number);
  const months = ['jan.', 'febr.', 'márc.', 'ápr.', 'máj.', 'jún.', 'júl.', 'aug.', 'szept.', 'okt.', 'nov.', 'dec.'];
  return `${y}. ${months[m - 1]} ${day}.`;
}
export function fmtTime(ts) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${fmtDate(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// Egy tétel állapota a hozzá tartozó törlesztésekből
export function itemState(item, entries) {
  const mine = entries.filter((e) => e.item_id === item.id);
  const live = mine.filter((e) => !e.deleted_at);
  const approved = live.filter((e) => e.status === 'jovahagyva');
  const pending = live.filter((e) => e.status === 'fuggo');
  const paid = item.kind === 'penz' ? approved.reduce((s, e) => s + Number(e.amount), 0) : 0;
  const left = item.kind === 'penz' ? Number(item.amount) - paid : 0;
  const returned = item.kind === 'targy' && approved.length > 0;
  let status = 'nyitott';
  if (item.deleted_at) status = 'torolve';
  else if (item.closed_at) status = 'lezarva';
  else if (item.kind === 'penz' ? left <= 0 : returned) status = 'rendezve';
  const overdue = status === 'nyitott' && item.due_on && item.due_on < today();
  // Az egyenlegbe: lezárt/törölt tétel nem számít (lezáráskor a maradék elengedve)
  const counts = status === 'nyitott' || (status === 'rendezve' && left < 0) ? left : 0;
  return { entries: mine, pending, paid, left, returned, status, overdue, counts };
}

// Egyenleg pénznemenként: + = neked jár (admin szemszög), és a nyitott tárgyak
export function balance(items, entries) {
  const cur = { HUF: 0, EUR: 0 };
  const objectsOut = [], objectsIn = [];
  let pending = 0;
  for (const it of items) {
    const s = itemState(it, entries);
    pending += s.pending.length;
    if (it.kind === 'penz') cur[it.currency] += (it.direction === 'tartozik' ? 1 : -1) * s.counts;
    else if (s.status === 'nyitott') (it.direction === 'tartozik' ? objectsOut : objectsIn).push(it);
  }
  return { cur, objectsOut, objectsIn, pending };
}

// Egyenleg szövege. view: 'admin' (+ = neked jár) vagy 'partner' (ugyanaz a szám, fordított szemszög)
export function balanceLines(cur, view) {
  const out = [];
  for (const c of ['HUF', 'EUR']) {
    const v = Math.round(cur[c] * 100) / 100;
    if (!v) continue;
    const forMe = view === 'admin' ? v > 0 : v < 0;
    out.push({ cur: c, text: money(Math.abs(v), c), label: forMe ? 'Neked jár' : 'Neked kell adnod', forMe });
  }
  return out;
}

export function directionLabel(item, view) {
  const they = item.direction === 'tartozik';
  if (item.kind === 'penz') {
    if (view === 'admin') return they ? 'Ő tartozik' : 'Te tartozol';
    return they ? 'Te tartozol' : `${OWNER} tartozik`;
  }
  if (view === 'admin') return they ? 'Kölcsönadtad' : 'Kölcsönkaptad';
  return they ? 'Kölcsönkaptad' : 'Kölcsönadtad';
}

export const STATUS_LABEL = { nyitott: 'Nyitott', rendezve: 'Rendezve', lezarva: 'Lezárva', torolve: 'Törölve' };

export function chips(item, st) {
  const c = [];
  c.push(`<span class="chip chip-${st.status}">${STATUS_LABEL[st.status]}</span>`);
  if (st.overdue) c.push('<span class="chip chip-lejart">Lejárt</span>');
  if (st.pending.length) c.push(`<span class="chip chip-fuggo">${st.pending.length} jóváhagyásra vár</span>`);
  return c.join('');
}

// ───────── Előzmény: naplósorok emberi nyelven ─────────
const FIELD = { title: 'megnevezés', reason: 'ok', amount: 'összeg', currency: 'pénznem', occurred_on: 'dátum', due_on: 'határidő', direction: 'irány' };

function fieldVal(k, v, row) {
  if (v === null || v === undefined || v === '') return '–';
  if (k === 'amount') return row?.currency ? money(v, row.currency) : String(v);
  if (k === 'occurred_on' || k === 'due_on') return fmtDate(v);
  if (k === 'direction') return v === 'tartozik' ? 'ő tartozik' : 'én tartozom';
  return `„${v}”`;
}

// Egy pénzes tétel összege és az akkori hátralék a napló időpontjában (lezárásnál, törlésnél)
const ts = (x) => Date.parse(x);
// „Ő tartozik” → „ő tartozik”, de a név nagybetűs marad („Panni tartozik”)
const lowerFirst = (t) => (t.startsWith(OWNER) ? t : t.charAt(0).toLowerCase() + t.slice(1));
function amountAt(row, l, ctx) {
  if (row.kind !== 'penz' || row.amount == null) return '';
  const paid = (ctx.entries || []).filter((e) => e.item_id === row.id && e.status === 'jovahagyva'
      && e.decided_at && ts(e.decided_at) <= ts(l.at) && !(e.deleted_at && ts(e.deleted_at) <= ts(l.at)))
    .reduce((sum, e) => sum + Number(e.amount), 0);
  const left = Number(row.amount) - paid;
  let t = `<b>${money(row.amount, row.currency)}</b>`;
  if (paid > 0 || left <= 0) t += left > 0 ? `, ebből visszafizetve ${money(paid, row.currency)}` : ', teljesen visszafizetve';
  return { t, left };
}

// ctx: { view: 'admin'|'partner', personName, items: Map(id → item), entries: [...] }
export function describe(l, ctx) {
  const who = l.actor === 'partner'
    ? (ctx.view === 'admin' ? ctx.personName : 'Te')
    : (ctx.view === 'admin' ? 'Te' : OWNER);
  const item = l.item_id ? ctx.items.get(l.item_id) : null;
  const n = l.new || {}, o = l.old || {};
  const amt = (row, it) => (it?.kind === 'penz' && row.amount != null ? money(row.amount, it.currency) : '');
  // ige személye: „Te felvetted” / „Anna felvette”
  const me = who === 'Te';
  const v = (third, second) => (me ? second : third);
  let what = '';
  let tone = '';

  if (l.table === 'people') {
    if (l.action === 'insert') what = v('felvette a személyt', 'felvetted a személyt');
    else {
      const p = [];
      if (o.name !== n.name) p.push(`${v('átnevezte', 'átnevezted')}: „${esc(o.name)}” → „${esc(n.name)}”`);
      if (o.share_enabled !== n.share_enabled) p.push(n.share_enabled ? v('bekapcsolta', 'bekapcsoltad') + ' a megosztott linket' : v('kikapcsolta', 'kikapcsoltad') + ' a megosztott linket');
      what = p.join(', ') || v('módosította a személyt', 'módosítottad a személyt');
    }
  } else if (l.table === 'items') {
    if (l.action === 'insert') {
      what = `új tételt ${v('vett', 'vettél')} fel (${esc(lowerFirst(directionLabel(n, ctx.view)))})` +
        (n.kind === 'penz' ? `: <b>${money(n.amount, n.currency)}</b>` : ': tárgy');
      tone = 'new';
    } else if (!o.deleted_at && n.deleted_at) {
      const a = amountAt(n, l, ctx);
      what = v('törölte', 'törölted') + ' a tételt' + (a ? ` (${a.t})` : ''); tone = 'del';
    } else if (o.deleted_at && !n.deleted_at) {
      const a = amountAt(n, l, ctx);
      what = v('visszaállította', 'visszaállítottad') + ' a tételt' + (a ? ` (${a.t})` : '');
    } else if (!o.closed_at && n.closed_at) {
      const a = amountAt(n, l, ctx);
      what = v('lezárta', 'lezártad') + ' a tételt';
      if (a) what += ` (${a.t}${a.left > 0 ? `; a maradék <b>${money(a.left, n.currency)}</b> elengedve` : ''})`;
      if (n.close_note) what += `: „${esc(n.close_note)}”`;
      tone = 'ok';
    } else if (o.closed_at && !n.closed_at) {
      const a = amountAt(n, l, ctx);
      what = v('újranyitotta', 'újranyitottad') + ' a tételt' + (a ? ` (${a.t})` : '');
    }
    else {
      const p = Object.keys(FIELD).filter((k) => JSON.stringify(o[k]) !== JSON.stringify(n[k]))
        .filter((k) => !(k === 'currency' && o.amount !== n.amount))
        .map((k) => `${FIELD[k]}: ${esc(fieldVal(k, o[k], o))} → ${esc(fieldVal(k, n[k], n))}`);
      what = `${v('javította', 'javítottad')} a tételt (${p.join('; ') || 'apró módosítás'})`;
      tone = 'edit';
    }
  } else if (l.table === 'entries') {
    const a = amt(l.action === 'insert' ? n : o, item);
    if (l.action === 'insert') {
      if (n.source === 'partner') {
        what = item?.kind === 'penz' ? `${v('jelezte', 'jelezted')}: <b>utaltam ${a}</b>` : `${v('jelezte', 'jelezted')}: <b>visszaadtam</b>`;
        what += ' – jóváhagyásra vár';
        tone = 'pending';
      } else {
        what = item?.kind === 'penz' ? `törlesztést ${v('rögzített', 'rögzítettél')}: <b>${a}</b>` : `visszaadottnak ${v('jelölte', 'jelölted')}`;
        tone = 'ok';
      }
      if (n.note) what += ` („${esc(n.note)}”)`;
    } else if (o.status === 'fuggo' && n.status === 'jovahagyva') { what = `${v('jóváhagyta', 'jóváhagytad')} a jelzést${a ? ` (${a})` : ''}`; tone = 'ok'; }
    else if (o.status === 'fuggo' && n.status === 'elutasitva') { what = `${v('elutasította', 'elutasítottad')} a jelzést${a ? ` (${a})` : ''}`; tone = 'del'; }
    else if (!o.deleted_at && n.deleted_at) { what = `${v('törölte', 'törölted')} a törlesztést${a ? ` (${a})` : ''}`; tone = 'del'; }
    else if (o.deleted_at && !n.deleted_at) what = `${v('visszaállította', 'visszaállítottad')} a törlesztést${a ? ` (${a})` : ''}`;
    else what = v('módosította', 'módosítottad') + ' a törlesztést';
  } else if (l.table === 'comments') {
    what = `megjegyzést ${v('írt', 'írtál')}: „${esc(n.body)}”`;
    tone = 'comment';
  }
  return { at: l.at, who, item: item?.title || '', what, tone };
}

export function historyHtml(log, ctx) {
  if (!log.length) return '<p class="muted">Még nincs előzmény.</p>';
  return `<ol class="timeline">${[...log].reverse().map((l) => {
    const d = describe(l, ctx);
    return `<li class="tl tl-${d.tone}"><time>${fmtTime(d.at)}</time>
      <div><b>${esc(d.who)}</b> ${d.what}${d.item ? ` <span class="tl-item">· ${esc(d.item)}</span>` : ''}</div></li>`;
  }).join('')}</ol>`;
}

// Egy tétel törlesztései és megjegyzései (mindkét felületen ugyanígy)
export function itemDetailsHtml(item, st, comments, view, actions = () => '') {
  const rows = st.entries.map((e) => {
    const stTxt = e.deleted_at ? 'törölve' : e.status === 'fuggo' ? 'jóváhagyásra vár' : e.status === 'elutasitva' ? 'elutasítva' : '';
    const by = e.source === 'partner' ? (view === 'admin' ? 'ő jelezte' : 'te jelezted') : (view === 'admin' ? 'te rögzítetted' : `${OWNER} rögzítette`);
    const what = item.kind === 'penz' ? money(e.amount, item.currency) : 'visszaadva';
    return `<li class="entry ${e.deleted_at || e.status === 'elutasitva' ? 'is-off' : ''} ${e.status === 'fuggo' && !e.deleted_at ? 'is-pending' : ''}">
      <span class="e-date">${fmtDate(e.happened_on)}</span>
      <span class="e-what"><b>${what}</b> <span class="muted">· ${by}${stTxt ? ` · ${stTxt}` : ''}</span>${e.note ? `<br><span class="muted">„${esc(e.note)}”</span>` : ''}</span>
      <span class="e-act">${actions(e)}</span></li>`;
  }).join('');
  const cs = comments.filter((c) => c.item_id === item.id).map((c) => {
    const who = c.author === 'partner' ? (view === 'admin' ? 'Ő' : 'Te') : (view === 'admin' ? 'Te' : OWNER);
    return `<li class="comment ${c.author === (view === 'admin' ? 'en' : 'partner') ? 'is-me' : ''}"><b>${esc(who)}</b> <time>${fmtTime(c.created_at)}</time><p>${esc(c.body)}</p></li>`;
  }).join('');
  return `${rows ? `<p class="mini">${item.kind === 'penz' ? 'Törlesztések' : 'Visszaadás'}</p><ul class="entries">${rows}</ul>` : ''}
    ${cs ? `<p class="mini">Megjegyzések</p><ul class="comments">${cs}</ul>` : ''}`;
}

export function itemSummaryHtml(item, st, view) {
  const main = item.kind === 'penz'
    ? `<span class="amt">${money(item.amount, item.currency)}</span>` +
      (st.paid > 0 && st.status !== 'torolve' ? `<span class="muted"> · hátralék <b class="${st.left > 0 ? '' : 'ok'}">${money(Math.max(st.left, 0), item.currency)}</b>${st.left < 0 ? ` · túlfizetve ${money(-st.left, item.currency)}` : ''}</span>` : '')
    : '<span class="amt">tárgy</span>';
  const meta = [
    `${fmtDate(item.occurred_on)}`,
    item.due_on ? `határidő: ${fmtDate(item.due_on)}` : '',
    item.closed_at ? `lezárva: ${fmtDate(item.closed_at)}${item.close_note ? ` – „${esc(item.close_note)}”` : ''}` : '',
  ].filter(Boolean).join(' · ');
  return `<div class="it-head">
      <span class="dir dir-${item.direction}">${esc(directionLabel(item, view))}</span>
      <div class="chips">${chips(item, st)}</div>
    </div>
    <h3 class="it-title">${esc(item.title)}</h3>
    ${item.kind === 'targy' && item.reason ? `<div class="it-reason">Oka: ${esc(item.reason)}</div>` : ''}
    <div class="it-amt">${main}</div>
    <div class="it-meta">${meta}</div>`;
}
