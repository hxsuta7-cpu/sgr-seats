// SGR seat checker: drives metickets.krc.co.ke like a person would and writes data.json
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';

const SITE = 'https://metickets.krc.co.ke/';
const DAYS = parseInt(process.env.DAYS || '10', 10);
const ROUTES = [
  { id: 'MBA-NBO', from: 'Mombasa Terminus', to: 'Nairobi Terminus' },
  { id: 'NBO-MBA', from: 'Nairobi Terminus', to: 'Mombasa Terminus' },
];
const TYPES = ['Inter-County', 'Express'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function nairobiToday() {
  const s = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi' }).format(new Date());
  const [y, m, d] = s.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
const iso = (d) => d.toISOString().slice(0, 10);
const us = (d) => `${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}/${d.getUTCFullYear()}`;

async function visibleSelects(page) {
  return page.$$eval('select', (els) =>
    els.map((el, i) => ({ i, visible: !!(el.offsetParent), options: [...el.options].map((o) => o.textContent.trim()) })));
}

async function openForm(page) {
  for (let n = 0; n < 3; n++) {
    await page.goto(SITE, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const txt = await page.innerText('body');
    if (!/simultaneous bookings/i.test(txt)) return;
    await sleep(1500);
  }
}

// Returns the list of departure times offered for this type/route (empty for Inter-County).
async function setupAndGetTimes(page, type, route, date) {
  await openForm(page);
  const sels = page.locator('select:visible');
  await sels.nth(0).selectOption({ label: type });
  await sels.nth(1).selectOption({ label: route.from });
  await sels.nth(2).selectOption({ label: route.to });
  await page.locator('input[placeholder*="mm/dd"]:visible').first().fill(us(date));
  const all = await visibleSelects(page);
  const timeSel = all.find((s) => s.visible && s.options.some((o) => /\d.*(am|pm)/i.test(o)));
  if (!timeSel) return { times: [], index: -1 };
  return {
    times: timeSel.options.filter((o) => /\d.*(am|pm)/i.test(o)),
    index: timeSel.i,
  };
}

function parseResults(text, route, date, type) {
  const out = [];
  const parts = text.split(/(?=Train\s+[A-Z]\d+\s+-\s+)/i).slice(1);
  for (const p of parts) {
    const id = (p.match(/Train\s+([A-Z]\d+)\s+-/i) || [])[1];
    const first = (p.match(/FIRST CLASS\s*-\s*(\d+)\s*SEATS/i) || [])[1];
    const econ = (p.match(/ECONOMY\s*-\s*(\d+)\s*SEATS/i) || [])[1];
    const dep = (p.match(/Departure\s*:\s*([0-9:]+\s*[ap]m)/i) || [])[1];
    const arr = (p.match(/Arrival\s*:\s*([0-9:]+\s*[ap]m)/i) || [])[1];
    if (!id || econ === undefined) continue;
    out.push({
      route: route.id, date: iso(date), type, train: id,
      departs: dep || '', arrives: arr || '',
      economy: +econ, first: +(first || 0),
    });
  }
  return out;
}

async function searchOnce(page, type, route, date, time) {
  const { times, index } = await setupAndGetTimes(page, type, route, date);
  if (time && index >= 0) await page.locator('select').nth(index).selectOption({ label: time });
  await page.getByRole('button', { name: /book a train/i }).first().click();
  await page.waitForURL(/search-view-results/, { timeout: 60000 });
  await page.waitForLoadState('networkidle').catch(() => {});
  const text = await page.innerText('body');
  return { times, rows: parseResults(text, route, date, type), booked: /fully booked/i.test(text) };
}

async function withRetry(fn, tries = 3) {
  let last;
  for (let n = 1; n <= tries; n++) {
    try { return await fn(); } catch (e) { last = e; await sleep(2000 * n); }
  }
  throw last;
}

const browser = await chromium.launch();
const ctx = await browser.newContext({ timezoneId: 'Africa/Nairobi', locale: 'en-GB' });
const page = await ctx.newPage();
const results = [];
const errors = [];
const start = nairobiToday();

for (const route of ROUTES) {
  for (let d = 0; d < DAYS; d++) {
    const date = new Date(start.getTime() + d * 86400000);
    for (const type of TYPES) {
      try {
        const first = await withRetry(() => searchOnce(page, type, route, date, null));
        if (first.times.length === 0) {
          results.push(...first.rows);
        } else {
          for (const t of first.times) {
            const r = await withRetry(() => searchOnce(page, type, route, date, t));
            results.push(...r.rows);
            await sleep(700);
          }
        }
      } catch (e) {
        errors.push(`${route.id} ${iso(date)} ${type}: ${String(e.message).split('\n')[0]}`);
      }
      await sleep(700);
    }
  }
}
await browser.close();

// de-duplicate (same train can be returned by several time searches)
const seen = new Map();
for (const r of results) seen.set(`${r.route}|${r.date}|${r.type}|${r.train}|${r.departs}`, r);
const trains = [...seen.values()].sort((a, b) => (a.date + a.departs).localeCompare(b.date + b.departs));

const attemptedAt = new Date().toISOString();
if (trains.length === 0) {
  writeFileSync('status.json', JSON.stringify({ attemptedAt, ok: false, errors: errors.slice(0, 10) }, null, 1));
  console.error('No results parsed. Errors:\n' + errors.join('\n'));
  process.exit(1); // keep the previous data.json
}
writeFileSync('status.json', JSON.stringify({ attemptedAt, ok: true, errors: errors.slice(0, 10) }, null, 1));
writeFileSync('data.json', JSON.stringify({
  source: 'live', generatedAt: new Date().toISOString(), days: DAYS, errors: errors.slice(0, 20), trains,
}, null, 1));
console.log(`Saved ${trains.length} trains, ${errors.length} errors`);
