// Merges the parallel chunk results into data.json. Only site-read data is kept; nothing is invented.
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
const CHUNKS = JSON.parse(process.env.CHUNKS); // [{start,days}]
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi' }).format(new Date());
const old = existsSync('data.json') ? JSON.parse(readFileSync('data.json', 'utf8')) : { trains: [], chunks: [] };
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const parts = {};
if (existsSync('parts')) for (const f of readdirSync('parts', { recursive: true })) {
  if (String(f).endsWith('.json')) { const j = JSON.parse(readFileSync('parts/' + f, 'utf8')); parts[j.start] = j; }
}
const trains = [], chunks = [], errors = [];
let anyNew = false;
const diagAll = [];
for (const c of CHUNKS) {
  const lo = addDays(today, c.start), hi = addDays(today, c.start + c.days - 1);
  const p = parts[c.start];
  if (p && p.source === 'live') {
    anyNew = true;
    trains.push(...p.trains);
    chunks.push({ start: c.start, days: c.days, checkedAt: p.generatedAt, lo, hi });
    errors.push(...(p.errors || []));
  } else {
    // this chunk failed this time: keep the earlier site-read rows for these dates, with their old time stamp
    if (p && p.errors) errors.push(...p.errors.map((e) => `[chunk ${c.start}] ${e}`));
    if (p && p.diag && p.diag.firstError) diagAll.push({ chunk: c.start, ...p.diag });
    const prev = (old.chunks || []).find((x) => x.start === c.start);
    trains.push(...old.trains.filter((r) => r.date >= lo && r.date <= hi));
    chunks.push({ start: c.start, days: c.days, checkedAt: prev ? prev.checkedAt : null, lo, hi, failed: true });
  }
}
const attemptedAt = new Date().toISOString();
writeFileSync('status.json', JSON.stringify({ attemptedAt, ok: anyNew && chunks.every((c) => !c.failed), failedChunks: chunks.filter((c) => c.failed).map((c) => `${c.lo} to ${c.hi}`), errors: errors.slice(0, 12), diag: diagAll.slice(0, 2) }, null, 1));
if (anyNew) {
  trains.sort((a, b) => (a.date + a.departs).localeCompare(b.date + b.departs));
  writeFileSync('data.json', JSON.stringify({ source: 'live', generatedAt: attemptedAt, chunks, trains }, null, 1));
}
console.log(`chunks ok: ${chunks.filter((c) => !c.failed).length}/${chunks.length}, trains: ${trains.length}`);
