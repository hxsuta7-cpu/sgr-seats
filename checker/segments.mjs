// Inter-County segment checker: searches every station pair, writes segments.json
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';

const SITE = process.env.SITE || 'https://metickets.krc.co.ke/';
const STATIONS = process.env.STATIONS ? process.env.STATIONS.split('|') : ['Nairobi Terminus', 'Athi River', 'Emali', 'Kibwezi', 'Mtito Andei', 'Voi', 'Miaseny', 'Mariakani', 'Mombasa Terminus'];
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
const FIND = `(() => { const ty = [...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.textContent.trim() === 'Inter-County')); return ty ? (ty.closest('form') || document) : null; })()`;
async function openForm(page) {
  for (let n = 0; n < 3; n++) {
    const resp = await page.goto(SITE, { waitUntil: 'domcontentloaded', timeout: 30000 });
    if (resp && resp.status() >= 400) throw new Error(`site answered HTTP ${resp.status()} (server: ${resp.headers()['server'] || 'unknown'})`);
    if (!/simultaneous bookings/i.test(await page.innerText('body'))) return;
    await sleep(1500);
  }
}
async function hasOption(page, idx, text) {
  return page.evaluate(([i, t]) => {
    const ty = [...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.textContent.trim() === 'Inter-County'));
    const s = ty && (ty.closest('form') || document).querySelectorAll('select')[i];
    return !!s && [...s.options].some((o) => o.textContent.trim() === t);
  }, [idx, text]);
}
async function setSelect(page, idx, text) {
  await page.waitForFunction(([i, t]) => {
    const ty = [...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.textContent.trim() === 'Inter-County'));
    const s = ty && (ty.closest('form') || document).querySelectorAll('select')[i];
    return !!s && [...s.options].some((o) => o.textContent.trim() === t);
  }, [idx, text], { timeout: 15000 });
  await page.evaluate(([i, t]) => {
    const ty = [...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.textContent.trim() === 'Inter-County'));
    const s = (ty.closest('form') || document).querySelectorAll('select')[i];
    s.value = [...s.options].find((x) => x.textContent.trim() === t).value;
    s.dispatchEvent(new Event('input', { bubbles: true }));
    s.dispatchEvent(new Event('change', { bubbles: true }));
  }, [idx, text]);
  await sleep(400);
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
    out.push({ date: iso(date), from, to, train, departs: dep, arrives: arr || '', economy: +econ, first: +(first || 0) });
  }
  return out;
}
async function search(page, from, to, date) {
  await openForm(page);
  await setSelect(page, 0, 'Inter-County');
  await setSelect(page, 1, from);
  await sleep(600);
  if (!(await hasOption(page, 2, to))) return null; // not a valid pair on the KRC site
  await setSelect(page, 2, to);
  await page.evaluate((v) => {
    const i = [...document.querySelectorAll('input')].find((x) => /mm\/dd/i.test(x.placeholder || ''));
    if (!i) throw new Error('date box not found');
    i.value = v;
    ['input', 'change', 'blur'].forEach((e) => i.dispatchEvent(new Event(e, { bubbles: true })));
  }, us(date));
  await sleep(500);
  await Promise.all([
    page.waitForURL(/search-view-results/, { timeout: 30000 }),
    page.evaluate(() => {
      const ty = [...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.textContent.trim() === 'Inter-County'));
      const f = ty.closest('form') || document;
      const b = [...f.querySelectorAll('button, input[type=submit], input[type=button], a')].find((x) => /book a train/i.test(x.textContent || x.value || ''));
      if (!b) throw new Error('search button not found');
      b.click();
    }),
  ]);
  await page.waitForFunction(() => /seats open|fully booked|no (train|result)/i.test(document.body.innerText), null, { timeout: 15000 }).catch(() => {});
  const text = await page.innerText('body');
  const rows = parse(text, from, to, date);
  if (!rows.length && !/fully booked|no (train|result)/i.test(text)) throw new Error('results page unreadable: ' + text.replace(/\s+/g, ' ').slice(0, 120));
  return rows;
}

const DAY = parseInt(process.env.DAY || '0', 10);
const DIR = process.env.DIR || 'down'; // down = towards Mombasa, up = towards Nairobi
const OUT = process.env.OUT || 'segpart.json';
const deadline = Date.now() + parseFloat(process.env.BUDGET_MIN || '11') * 60000;
const browser = await chromium.launch();
const page = await (await browser.newContext({ timezoneId: 'Africa/Nairobi', locale: 'en-GB', userAgent: process.env.UA || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36' })).newPage();
page.setDefaultTimeout(15000);
const segments = [], errors = [];
const date = new Date(nairobiToday().getTime() + DAY * 86400000);
let searched = 0, fails = 0, complete = true;
const pairs = [];
for (let i = 0; i < STATIONS.length; i++) for (let j = 0; j < STATIONS.length; j++) {
  if (i !== j && (DIR === 'down' ? i < j : i > j)) pairs.push([STATIONS[i], STATIONS[j]]);
}
for (const [from, to] of pairs) {
  if (Date.now() > deadline) { complete = false; break; }
  try {
    const r = await withRetry(() => search(page, from, to, date), 2);
    if (r) { segments.push(...r); searched++; fails = 0; }
  } catch (e) {
    errors.push(`${from}>${to} ${iso(date)}: ${String(e.message).split('\n')[0]}`); fails++;
    if (searched === 0 && fails >= 4) { complete = false; break; }
  }
  await sleep(400);
}
await browser.close();
writeFileSync(OUT, JSON.stringify({ source: searched > 0 ? 'live' : 'failed', generatedAt: new Date().toISOString(), day: DAY, dir: DIR, date: iso(date), complete, searched, errors: errors.slice(0, 10), segments }, null, 1));
console.log(`Day ${DAY} ${DIR}: ${segments.length} segment trains from ${searched} searches, ${errors.length} errors`);
if (searched === 0) process.exit(1);
