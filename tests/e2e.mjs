// Böngészős végigkattintás a helyi tesztszerveren (Playwright + helyi PostgreSQL).
// Futtatás: node tests/e2e.mjs [képernyőkép-mappa]
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { freshDb, newUser } from './helpers.mjs';
import { startServer } from './server.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const shots = process.argv[2] || null;
if (shots) mkdirSync(shots, { recursive: true });

const db = await freshDb();
const uid = await newUser(db.pool);
const PORT = 8765;
const server = await startServer({ pool: db.pool, port: PORT, users: { 'panni@example.com': { password: 'titok123', uid } } });
const browser = await chromium.launch();
const errors = [];
const snap = async (page, name) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true }); };

try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`admin: ${e.message}`));
  // (a szándékosan rossz jelszó 400-as válasza várt, azt nem számoljuk hibának)
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 400/.test(m.text())) errors.push(`admin console: ${m.text()}`); });

  // belépés
  await page.goto(`http://localhost:${PORT}/`);
  await page.fill('[name=email]', 'panni@example.com');
  await page.fill('[name=password]', 'rossz');
  await page.click('#login button');
  await page.waitForSelector('text=Hibás e-mail-cím vagy jelszó.');
  await page.fill('[name=password]', 'titok123');
  await page.click('#login button');
  await page.waitForSelector('text=Még nincs senki');
  await snap(page, '01-ures');

  // személy + tételek
  await page.click('#add-person');
  await page.fill('dialog [name=name]', 'Anna');
  await page.click('dialog [type=submit]');
  await page.waitForSelector('h1:has-text("Anna")');

  const addItem = async ({ kind = 'penz', direction = 'tartozik', title, amount, currency = 'HUF', due, reason }) => {
    await page.click('#add-item');
    await page.click(`dialog label:has([name=kind][value=${kind}])`);
    await page.click(`dialog label:has([name=direction][value=${direction}])`);
    await page.fill('dialog [name=title]', title);
    if (amount) await page.fill('dialog [name=amount]', amount);
    if (reason) await page.fill('dialog [name=reason]', reason);
    if (kind === 'penz') await page.selectOption('dialog [name=currency]', currency);
    if (due) await page.fill('dialog [name=due_on]', due);
    await page.click('dialog [type=submit]');
    await page.waitForSelector(`.it-title:has-text("${title}")`);
  };
  await addItem({ title: 'Koncertjegy', amount: '12 000', due: '2026-01-10' });
  await addItem({ title: 'Vacsora', amount: '20,5', currency: 'EUR', direction: 'tartozom' });
  await addItem({ kind: 'targy', title: 'Dűne (könyv)', reason: 'nyaralásra vitte' });
  assert.match(await page.textContent('.item:has-text("Dűne")'), /Oka: nyaralásra vitte/);
  await addItem({ kind: 'targy', title: 'Sátor', direction: 'tartozom' });

  // hibás összeg (és: az ablak nem húzható oldalra)
  await page.click('#add-item');
  {
    const d = await page.evaluate(() => { const d = document.querySelector('dialog'); return [d.scrollWidth, d.clientWidth]; });
    assert.ok(d[0] <= d[1], `az új tétel ablak oldalra húzható: ${d}`);
    const pw = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(pw <= 390, `a személy oldal oldalra húzható: ${pw}px`);
  }
  await page.fill('dialog [name=title]', 'Rossz');
  await page.fill('dialog [name=amount]', '-5');
  await page.click('dialog [type=submit]');
  await page.waitForSelector('dialog .err:has-text("pozitív")');
  await page.click('dialog [data-close]');

  // részletfizetés
  await page.click('#tab-items [data-act=entry] >> nth=0');
  await page.fill('dialog [name=amount]', '2000');
  await page.click('dialog [type=submit]');
  await page.waitForSelector('.entry');
  const sumText = await page.textContent('.sum');
  assert.match(sumText, /10\s000 Ft/, 'egyenleg: 12000 - 2000 = 10000 Ft neked jár');
  assert.match(sumText, /20,5 €/, 'euró külön: 20,5 € neked kell adnod');
  await snap(page, '02-szemely');

  const shareUrl = await page.inputValue('#share-url');
  assert.match(shareUrl, /megosztas\.html#[0-9a-f]{64}$/);

  // második személy, hogy az elkülönítés is látsszon
  await page.click('text=← Mindenki');
  await page.click('#add-person');
  await page.fill('dialog [name=name]', 'Béla');
  await page.click('dialog [type=submit]');
  await page.waitForSelector('h1:has-text("Béla")');
  await addItem({ title: 'Béla titkos tétele', amount: '999' });

  // megosztott oldal
  const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const sp = await ctx2.newPage();
  sp.on('pageerror', (e) => errors.push(`share: ${e.message}`));
  sp.on('console', (m) => { if (m.type() === 'error') errors.push(`share console: ${m.text()}`); });
  await sp.goto(shareUrl);
  await sp.waitForSelector('h1:has-text("Anna")');
  const body = await sp.textContent('body');
  assert.ok(!body.includes('Béla'), 'más személy adata nem látszik');
  assert.match(body, /Neked kell adnod/);
  assert.match(body, /Lejárt/);
  // nincs szerkesztés/törlés gomb
  assert.equal(await sp.locator('text=Szerkesztés').count(), 0);
  assert.equal(await sp.locator('text=Törlés').count(), 0);
  // „Utaltam” csak ott, ahol ő tartozik: Koncertjegy + Dűne → 2 gomb
  assert.equal(await sp.locator('[data-act=claim]').count(), 2);
  await snap(sp, '03-megosztott');

  await sp.click('[data-act=claim] >> nth=0');
  await sp.fill('dialog [name=amount]', '50000');
  await sp.click('dialog [type=submit]');
  await sp.waitForSelector('dialog .err:has-text("Legfeljebb")');
  await sp.fill('dialog [name=amount]', '5000');
  await sp.fill('dialog [name=note]', 'átutalás ma');
  await sp.click('dialog [type=submit]');
  await sp.waitForSelector('text=jóváhagyásra vár');
  await sp.click('[data-act=comment] >> nth=0');
  await sp.fill('dialog [name=body]', 'A maradékot jövő héten küldöm.');
  await sp.click('dialog [type=submit]');
  await sp.waitForSelector('text=A maradékot jövő héten küldöm.');
  await sp.click('[data-tab=log]');
  await sp.waitForSelector('.timeline');
  await snap(sp, '04-megosztott-elozmeny');
  {
    const t = await sp.textContent('.timeline');
    for (const ok of ['Te jelezted: utaltam', 'Te megjegyzést írtál', 'Panni új tételt vett fel', 'Panni törlesztést rögzített']) assert.ok(t.includes(ok), `megosztott előzmény: ${ok}`);
  }

  // vissza adminba: jóváhagyás
  await page.click('text=← Mindenki');
  await page.waitForSelector('.chip-fuggo');
  await page.click('a.person:has-text("Anna")');
  await page.click('[data-eact=jovahagyva]');
  await page.waitForSelector('text=✓ Jóváhagyva');
  assert.match(await page.textContent('.sum'), /5\s?000 Ft/);

  // lezárás elengedéssel, törlés, szerkesztés
  await page.click('.item:has-text("Sátor") [data-act=delete]');
  await page.click('dialog [type=submit]');
  await page.click('.item:has-text("Koncertjegy") [data-act=edit]');
  await page.fill('dialog [name=title]', 'Koncertjegy (2 db)');
  await page.click('dialog [type=submit]');
  await page.waitForSelector('.it-title:has-text("Koncertjegy (2 db)")');
  // lezárás hátralékkal: az előzményben ott marad az összeg és az elengedett rész
  await page.click('.item:has-text("Koncertjegy") [data-act=close]');
  await page.waitForSelector('dialog .notice.warn');
  await page.fill('dialog [name=note]', 'megbeszéltük');
  await page.click('dialog [type=submit]');
  await page.waitForSelector('text=Nincs nyitott tétel', { state: 'detached' }).catch(() => {});
  await page.click('[data-tab=log]');
  await page.waitForSelector('text=javítottad a tételt');
  {
    const t = await page.textContent('.timeline');
    assert.match(t, /Te lezártad a tételt \(12\s?000 Ft, ebből visszafizetve 7000 Ft; a maradék 5000 Ft elengedve\): „megbeszéltük”/, 'lezárás összeggel');
    assert.match(t, /Te törölted a tételt/);
  }
  // ugyanez az adós (Anna) oldalán is
  await sp.reload();
  await sp.waitForSelector('h1:has-text("Anna")');
  await sp.click('[data-tab=log]');
  {
    const t = await sp.textContent('.timeline');
    assert.match(t, /Panni lezárta a tételt \(12\s?000 Ft, ebből visszafizetve 7000 Ft; a maradék 5000 Ft elengedve\): „megbeszéltük”/, 'adós oldala: lezárás összeggel');
    assert.match(t, /Panni törölte a tételt/);
    assert.match(t, /\(Panni tartozik\)/, 'a név nagybetűs marad');
  }
  await snap(sp, '05b-megosztott-lezaras');
  {
    const t = await page.textContent('.timeline');
    for (const ok of ['Te felvetted a személyt', 'Te jóváhagytad a jelzést', 'Te törölted a tételt', 'Anna jelezte: utaltam', 'Anna megjegyzést írt']) assert.ok(t.includes(ok), `admin előzmény: ${ok}`);
    assert.ok(!/Te (felvette|rögzített|törölte|javította|jóváhagyta|vett fel)(?![a-záéíóöőúüű])/.test(t), 'admin előzmény: Te + harmadik személyű ige');
  }
  await snap(page, '05-admin-elozmeny');
  await page.click('[data-tab=items]');

  // link kikapcsolása → megosztott oldal nem mutat semmit
  await page.click('#toggle-share');
  await page.click('dialog [type=submit]');
  await page.waitForSelector('text=Link bekapcsolása');
  await sp.reload();
  await sp.waitForSelector('text=most nem él');
  assert.ok(!(await sp.textContent('body')).includes('Koncertjegy'));
  await snap(sp, '06-kikapcsolt');
  await page.click('#toggle-share');
  await page.waitForSelector('text=Link kikapcsolása');
  await sp.reload();
  await sp.waitForSelector('h1:has-text("Anna")');

  // rossz token
  await sp.goto(`http://localhost:${PORT}/megosztas.html#${'0'.repeat(64)}`);
  await sp.waitForSelector('text=most nem él');

  // asztali nézet
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.click('text=← Mindenki');
  await page.waitForSelector('.people');
  await snap(page, '07-asztali-lista');

  // vízszintes görgetés mobilon sehol
  for (const p of [sp]) {
    await p.goto(shareUrl); await p.waitForSelector('h1');
    const w = await p.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(w <= 390, `vízszintes görgetés: ${w}px`);
  }

  assert.deepEqual(errors, [], 'nincs JS-hiba');
  console.log('E2E OK');
} finally {
  await browser.close();
  server.close();
  await db.drop();
}
