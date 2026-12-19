// Merges parallel chunk results into data.json. Only site-read data is kept; nothing is invented.
// Only the date ranges listed in CHUNKS are replaced, everything else in data.json is kept as it was.
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
const CHUNKS = JSON.parse(process.env.CHUNKS); // [{start,days}]
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi' }).format(new Date());
const old = existsSync('data.json') ? JSON.parse(readFileSync('data.json', 'utf8')) : { trains: [], chunks: [] };
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const oldChecked = (date) => { const c = (old.chunks || []).find((x) => date >= x.lo && date <= x.hi); return c ? c.checkedAt : null; };
const parts = {};
if (existsSync('parts')) for (const f of readdirSync('parts', { recursive: true })) {
  if (String(f).endsWith('.json')) { const j = JSON.parse(readFileSync('parts/' + f, 'utf8')); parts[j.start] = j; }
}
const covLo = addDays(today, Math.min(...CHUNKS.map((c) => c.start)));
const covHi = addDays(today, Math.max(...CHUNKS.map((c) => c.start + c.days - 1)));
const outside = (d) => d < covLo || d > covHi;
// keep what lies outside this run's range (and is not in the past)
const trains = old.trains.filter((r) => r.date >= today && outside(r.date));
const chunks = [];
for (const c of old.chunks || []) {
  if (c.hi < today) continue;
  if (c.lo < covLo) chunks.push({ ...c, lo: c.lo < today ? today : c.lo, hi: c.hi >= covLo ? addDays(covLo, -1) : c.hi });
  if (c.hi > covHi) chunks.push({ ...c, lo: c.lo <= covHi ? addDays(covHi, 1) : c.lo });
}
const errors = [], diagAll = [];
let anyNew = false;
for (const c of CHUNKS) {
  const lo = addDays(today, c.start), hi = addDays(today, c.start + c.days - 1);
  const p = parts[c.start];
  let done = 0;
  if (p && p.source === 'live') {
    done = Math.min(c.days, p.doneDays ?? c.days);
    if (done > 0) {
      anyNew = true;
      const dhi = addDays(lo, done - 1);
      trains.push(...p.trains.filter((r) => r.date >= lo && r.date <= dhi));
      chunks.push({ start: c.start, days: done, checkedAt: p.generatedAt, lo, hi: dhi });
    }
    errors.push(...(p.errors || []).map((e) => `[chunk ${c.start}] ${e}`));
  } else if (p) {
    errors.push(...(p.errors || []).map((e) => `[chunk ${c.start}] ${e}`));
    if (p.diag && p.diag.firstError) diagAll.push({ chunk: c.start, ...p.diag });
  }
  if (done < c.days) { // days not refreshed this time keep their earlier site-read rows and time stamp
    const rlo = addDays(lo, done);
    trains.push(...old.trains.filter((r) => r.date >= rlo && r.date <= hi));
    chunks.push({ start: c.start + done, days: c.days - done, checkedAt: oldChecked(rlo), lo: rlo, hi, failed: true });
  }
}
chunks.sort((a, b) => a.lo.localeCompare(b.lo));
const attemptedAt = new Date().toISOString();
writeFileSync('status.json', JSON.stringify({ attemptedAt, ok: anyNew && chunks.every((c) => !c.failed), failedChunks: chunks.filter((c) => c.failed).map((c) => `${c.lo} to ${c.hi}`), errors: errors.slice(0, 12), diag: diagAll.slice(0, 2) }, null, 1));
if (anyNew) {
  trains.sort((a, b) => (a.date + a.departs).localeCompare(b.date + b.departs));
  writeFileSync('data.json', JSON.stringify({ source: 'live', generatedAt: attemptedAt, chunks, trains }, null, 1));
}
console.log(`chunks: ${chunks.length}, trains: ${trains.length}, refreshed: ${anyNew}`);
