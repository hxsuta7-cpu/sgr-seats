// SGR seat checker: drives metickets.krc.co.ke like a person would and writes data.json
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';

const SITE = process.env.SITE || 'https://metickets.krc.co.ke/';
const DAYS = parseInt(process.env.DAYS || '10', 10);
const START = parseInt(process.env.START || '0', 10);
const OUT = process.env.OUT || 'data.json';
const STATUS = process.env.STATUS || 'status.json';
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

const diag = { firstError: null, samples: [] };
function note(msg) { if (diag.samples.length < 8) diag.samples.push(String(msg).slice(0, 300)); }

async function openForm(page) {
  for (let n = 0; n < 3; n++) {
    const resp = await page.goto(SITE, { waitUntil: 'domcontentloaded', timeout: 30000 });
    if (resp && resp.status() >= 400) throw new Error(`site answered HTTP ${resp.status()} (server: ${resp.headers()['server'] || 'unknown'})`);
    const txt = await page.innerText('body');
    if (!/simultaneous bookings/i.test(txt)) return;
    await sleep(1500);
  }
}

// Works on the page's own <select> elements even when a plugin hides or restyles them.
async function setSelect(page, idx, text) {
  await page.waitForFunction(([i, t]) => {
    const ty = [...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.textContent.trim() === 'Inter-County'));
    if (!ty) return false;
    const f = ty.closest('form') || document;
    const s = f.querySelectorAll('select')[i];
    return !!s && [...s.options].some((o) => o.textContent.trim() === t);
  }, [idx, text], { timeout: 15000 });
  await page.evaluate(([i, t]) => {
    const ty = [...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.textContent.trim() === 'Inter-County'));
    const f = ty.closest('form') || document;
    const s = f.querySelectorAll('select')[i];
    const o = [...s.options].find((x) => x.textContent.trim() === t);
    s.value = o.value;
    s.dispatchEvent(new Event('input', { bubbles: true }));
    s.dispatchEvent(new Event('change', { bubbles: true }));
  }, [idx, text]);
  await sleep(400);
}

// Returns the list of departure times offered for this type/route (empty for Inter-County).
async function setupAndGetTimes(page, type, route, date) {
  await openForm(page);
  await setSelect(page, 0, type);
  await setSelect(page, 1, route.from);
  await setSelect(page, 2, route.to);
  await page.evaluate((v) => {
    const i = [...document.querySelectorAll('input')].find((x) => /mm\/dd/i.test(x.placeholder || ''));
    if (!i) throw new Error('date box not found');
    i.value = v;
    ['input', 'change', 'blur'].forEach((e) => i.dispatchEvent(new Event(e, { bubbles: true })));
  }, us(date));
  await sleep(800);
  return page.evaluate(() => {
    const ty = [...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.textContent.trim() === 'Inter-County'));
    const f = ty.closest('form') || document;
    const sels = [...f.querySelectorAll('select')];
    const ts = sels.findIndex((s, i) => i > 2 && [...s.options].some((o) => /\d.*(am|pm)/i.test(o.textContent)));
    if (ts < 0) return { times: [], index: -1 };
    return { times: [...sels[ts].options].map((o) => o.textContent.trim()).filter((o) => /\d.*(am|pm)/i.test(o)), index: ts };
  });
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
  if (index >= 0 && !time) return { times, rows: [], booked: false }; // time list only; search happens per time
  if (time && index >= 0) await setSelect(page, index, time);
  await Promise.all([
    page.waitForURL(/search-view-results/, { timeout: 30000 }),
    page.evaluate(() => {
      const ty = [...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.textContent.trim() === 'Inter-County'));
      const f = ty.closest('form') || document;
      const btn = [...f.querySelectorAll('button, input[type=submit], input[type=button], a')].find((b) => /book a train/i.test(b.textContent || b.value || ''));
      if (!btn) throw new Error('search button not found');
      btn.click();
    }),
  ]);
  await page.waitForLoadState('domcontentloaded').catch(() => {});
  await page.waitForFunction(() => /seats open|fully booked|no (train|result)/i.test(document.body.innerText), null, { timeout: 15000 }).catch(() => {});
  const text = await page.innerText('body');
  const rows = parseResults(text, route, date, type);
  if (!rows.length && !/fully booked|no (train|result)/i.test(text)) {
    throw new Error('results page had no trains and no "fully booked" notice: ' + text.replace(/\s+/g, ' ').slice(0, 160));
  }
  return { times, rows, booked: /fully booked/i.test(text) };
}

async function withRetry(fn, tries = 3) {
  let last;
  for (let n = 1; n <= tries; n++) {
    try { return await fn(); } catch (e) { last = e; await sleep(2000 * n); }
  }
  throw last;
}

const browser = await chromium.launch();
const ctx = await browser.newContext({ timezoneId: 'Africa/Nairobi', locale: 'en-GB', userAgent: process.env.UA || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36' });
const page = await ctx.newPage();
page.setDefaultTimeout(15000);
const results = [];
const errors = [];
const start = nairobiToday();
let okSearches = 0, consecutiveFails = 0, aborted = false;

async function trySearch(fn) {
  try { const r = await withRetry(fn, 2); okSearches++; consecutiveFails = 0; return r; }
  catch (e) { consecutiveFails++; throw e; }
}

const deadline = Date.now() + parseFloat(process.env.BUDGET_MIN || '11') * 60000;
let doneDays = 0;
outer:
for (let d = START; d < START + DAYS; d++) {
  if (Date.now() > deadline) break;
  const date = new Date(start.getTime() + d * 86400000);
  for (const route of ROUTES) {
    for (const type of TYPES) {
      try {
        const first = await trySearch(() => searchOnce(page, type, route, date, null));
        if (first.times.length === 0) {
          results.push(...first.rows);
        } else {
          for (const t of first.times) {
            const r = await trySearch(() => searchOnce(page, type, route, date, t));
            results.push(...r.rows);
            await sleep(500);
          }
        }
      } catch (e) {
        const msg = `${route.id} ${iso(date)} ${type}: ${String(e.message).split('\n')[0]}`;
        errors.push(msg);
        if (!diag.firstError) {
          diag.firstError = msg;
          try { diag.url = page.url(); diag.title = await page.title(); diag.body = (await page.innerText('body')).replace(/\s+/g, ' ').slice(0, 300); } catch {}
        }
      }
      if (okSearches === 0 && consecutiveFails >= 4) { aborted = true; break outer; }
      await sleep(400);
    }
  }
  doneDays = d - START + 1;
}
await browser.close();

// de-duplicate (same train can be returned by several time searches)
const seen = new Map();
for (const r of results) seen.set(`${r.route}|${r.date}|${r.type}|${r.train}|${r.departs}`, r);
const trains = [...seen.values()].sort((a, b) => (a.date + a.departs).localeCompare(b.date + b.departs));

if (okSearches === 0) {
  writeFileSync(OUT, JSON.stringify({ source: 'failed', generatedAt: new Date().toISOString(), start: START, days: DAYS, aborted, errors: errors.slice(0, 10), diag, trains: [] }, null, 1));
  console.error('No search succeeded. Errors:\n' + errors.join('\n'));
  process.exit(1);
}
// a chunk with successful searches but no trains means every train on those dates was reported as fully booked
writeFileSync(OUT, JSON.stringify({
  source: 'live', generatedAt: new Date().toISOString(), days: DAYS, start: START, doneDays, okSearches, errors: errors.slice(0, 20), trains,
}, null, 1));
console.log(`Saved ${trains.length} trains from ${okSearches} searches, ${errors.length} errors`);
