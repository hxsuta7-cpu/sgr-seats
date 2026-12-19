// Merges the Inter-County segment shards into segments.json. Only site-read data is kept.
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
const SHARDS = JSON.parse(process.env.SHARDS); // [{day,dir}]
const ORDER = ['Nairobi Terminus', 'Athi River', 'Emali', 'Kibwezi', 'Mtito Andei', 'Voi', 'Miaseny', 'Mariakani', 'Mombasa Terminus'];
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi' }).format(new Date());
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dirOf = (r) => (ORDER.indexOf(r.from) < ORDER.indexOf(r.to) ? 'down' : 'up');
const old = existsSync('segments.json') ? JSON.parse(readFileSync('segments.json', 'utf8')) : { segments: [], shards: [] };
const parts = {};
if (existsSync('segparts')) for (const f of readdirSync('segparts', { recursive: true })) {
  if (String(f).endsWith('.json')) { const j = JSON.parse(readFileSync('segparts/' + f, 'utf8')); parts[j.day + j.dir] = j; }
}
const segments = [], shards = [], errors = [];
let anyNew = false;
for (const sh of SHARDS) {
  const date = addDays(today, sh.day), p = parts[sh.day + sh.dir];
  if (p && p.source === 'live') {
    anyNew = true;
    segments.push(...p.segments);
    shards.push({ ...sh, date, checkedAt: p.generatedAt, complete: p.complete });
    errors.push(...p.errors.map((e) => `[${sh.day}${sh.dir}] ${e}`));
  } else {
    segments.push(...old.segments.filter((r) => r.date === date && dirOf(r) === sh.dir));
    const prev = (old.shards || []).find((x) => x.date === date && x.dir === sh.dir);
    shards.push({ ...sh, date, checkedAt: prev ? prev.checkedAt : null, failed: true });
    if (p) errors.push(...(p.errors || []).map((e) => `[${sh.day}${sh.dir}] ${e}`));
  }
}
writeFileSync('segments_status.json', JSON.stringify({ attemptedAt: new Date().toISOString(), ok: anyNew && shards.every((x) => !x.failed), errors: errors.slice(0, 12) }, null, 1));
if (anyNew) writeFileSync('segments.json', JSON.stringify({ source: 'live', generatedAt: new Date().toISOString(), shards, segments }, null, 1));
console.log(`shards refreshed ${shards.filter((x) => !x.failed).length}/${shards.length}, segment trains ${segments.length}`);
