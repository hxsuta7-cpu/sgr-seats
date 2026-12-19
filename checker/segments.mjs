// Inter-County segment checker: searches every station pair, writes segments.json
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';

const SITE = 'https://metickets.krc.co.ke/';
const DAYS = parseInt(process.env.SEG_DAYS || '3', 10);
const STATIONS = ['Nairobi Terminus', 'Athi River', 'Emali', 'Kibwezi', 'Mtito Andei', 'Voi', 'Miaseny', 'Mariakani', 'Mombasa Terminus'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (d) => d.toISOString().slice(0, 10);
const us = (d) => `${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}/${d.getUTCFullYear()}`;
function nairobiToday() {
  const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi' }).format(new Date()).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
async function withRetry(fn, tries = 3) {
  let last;
  for (let n = 1; n <= tries; n++) { try { return await fn(); } catch (e) { last = e; await sleep(2000 * n); } }
  throw last;
}
async function openForm(page) {
  for (let n = 0; n < 3; n++) {
    await page.goto(SITE, { waitUntil: 'domcontentloaded', timeout: 60000 });
    if (!/simultaneous bookings/i.test(await page.innerText('body'))) return;
    await sleep(1500);
  }
}
async function toOptions(page) {
  return page.locator('select:visible').nth(2).evaluate((el) => [...el.options].map((o) => o.textContent.trim()));
}
function parse(text, from, to, date) {
  const out = [];
  for (const p of text.split(/(?=Train\s+[A-Z]\d+\s+-\s+)/i).slice(1)) {
    const train = (p.match(/Train\s+([A-Z]\d+)\s+-/i) || [])[1];
    const first = (p.match(/FIRST CLASS\s*-\s*(\d+)\s*SEATS/i) || [])[1];
    const econ = (p.match(/ECONOMY\s*-\s*(\d+)\s*SEATS/i) || [])[1];
    const fares = [...p.matchAll(/Adults:\s*KSH\s*(\d+)/gi)].map((m) => +m[1]);
    const dep = (p.match(/Departure\s*:\s*([0-9:]+\s*[ap]m)/i) || [])[1];
    const arr = (p.match(/Arrival\s*:\s*([0-9:]+\s*[ap]m)/i) || [])[1];
    if (!train || econ === undefined || !dep) continue;
    out.push({ date: iso(date), from, to, train, departs: dep, arrives: arr || '', economy: +econ, first: +(first || 0), fareFirst: fares[0] || 0, fareEconomy: fares[1] || 0 });
  }
  return out;
}
async function search(page, from, to, date) {
  await openForm(page);
  const sels = page.locator('select:visible');
  await sels.nth(0).selectOption({ label: 'Inter-County' });
  await sels.nth(1).selectOption({ label: from });
  const opts = await toOptions(page);
  if (!opts.includes(to)) return null; // not a valid pair
  await sels.nth(2).selectOption({ label: to });
  await page.locator('input[placeholder*="mm/dd"]:visible').first().fill(us(date));
  await page.getByRole('button', { name: /book a train/i }).first().click();
  await page.waitForURL(/search-view-results/, { timeout: 60000 });
  await page.waitForLoadState('networkidle').catch(() => {});
  return parse(await page.innerText('body'), from, to, date);
}

const browser = await chromium.launch();
const page = await (await browser.newContext({ timezoneId: 'Africa/Nairobi', locale: 'en-GB' })).newPage();
const segments = [], errors = [];
const start = nairobiToday();
let searched = 0;
for (let d = 0; d < DAYS; d++) {
  const date = new Date(start.getTime() + d * 86400000);
  for (const from of STATIONS) for (const to of STATIONS) {
    if (from === to) continue;
    try {
      const r = await withRetry(() => search(page, from, to, date));
      if (r) { segments.push(...r); searched++; }
    } catch (e) { errors.push(`${from}>${to} ${iso(date)}: ${String(e.message).split('\n')[0]}`); }
    await sleep(600);
  }
}
await browser.close();
const ok = segments.length > 0;
writeFileSync('segments_status.json', JSON.stringify({ attemptedAt: new Date().toISOString(), ok, searched, errors: errors.slice(0, 10) }, null, 1));
if (!ok) { console.error('No segments parsed.\n' + errors.join('\n')); process.exit(1); }
writeFileSync('segments.json', JSON.stringify({ source: 'live', generatedAt: new Date().toISOString(), days: DAYS, segments }, null, 1));
console.log(`Saved ${segments.length} segment trains from ${searched} searches, ${errors.length} errors`);
