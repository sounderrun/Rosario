// Downloads the daily liturgical calendar and Mass reading references from
// cpbjr/catholic-readings-api (MIT, US calendar) and merges them into src/data/liturgy.json.
// Run by hand when a new year is published: node scripts/import-liturgy.mjs 2028
import fs from 'node:fs';

const BASE = 'https://raw.githubusercontent.com/cpbjr/catholic-readings-api/main';
const OUT = new URL('../src/data/liturgy.json', import.meta.url);
const WEBC_INDEX = new URL('../src/data/bible/webc/index.json', import.meta.url);
const ORDER = ['firstReading', 'psalm', 'secondReading', 'gospel'];
const REQUIRED = ['firstReading', 'psalm', 'gospel'];

// Known upstream omissions and malformed references verified against USCCB.
const MISSING_READINGS = {
  '2027-02-01': { psalm: 'Psalm 31:20, 21, 22, 23, 24' },
};
const REF_FIXES = {
  'Psalm 23:1-3a, 3b4, 5, 6': 'Psalm 23:1-3a, 3b-4, 5, 6',
  'Psalm 85:9-10-11-12, 13-14': 'Psalm 85:9-10, 11-12, 13-14',
  'Jonah 1:1–2:1-2, 11': 'Jonah 1:1–2:2, 11',
};
const BOOK_FIXES = [
  [/^Phiippians\b/, 'Philippians'],
  [/^Sirarch\b/, 'Sirach'],
];
const ALIASES = { psalm: 'psalms', 'song of songs': 'song of solomon' };

function cleanRef(slot, raw) {
  let ref = raw.replace(/\u00a0/g, ' ').replace(/:\s+/g, ':').replace(/\s+/g, ' ').trim();
  for (const [re, fix] of BOOK_FIXES) ref = ref.replace(re, fix);
  if (slot === 'psalm' && /^\d+:/.test(ref)) ref = `Psalm ${ref}`;
  return REF_FIXES[ref] ?? ref;
}

function cleanReadings(date, raw) {
  const merged = { ...MISSING_READINGS[date], ...raw };
  const out = {};
  for (const key of ORDER) {
    if (merged[key]) out[key] = cleanRef(key, merged[key]);
  }
  return out;
}

function validateDays(days) {
  const webc = JSON.parse(fs.readFileSync(WEBC_INDEX, 'utf8')).books;
  const books = new Map(webc.map((b) => [b.name.replace(/ \(Greek\)$/, '').toLowerCase(), b]));
  for (const day of days) {
    for (const key of REQUIRED) {
      if (!day.readings[key]) throw new Error(`${day.date}: missing ${key}`);
    }
    for (const [slot, ref] of Object.entries(day.readings)) {
      const m = /^((?:[123] )?[A-Za-z][A-Za-z ]*?)\s+([A-F]:.*|\d.*)$/.exec(ref);
      if (!m) throw new Error(`${day.date} ${slot}: unparsable ref "${ref}"`);
      const name = m[1].toLowerCase();
      const book = books.get(ALIASES[name] ?? name);
      if (!book) throw new Error(`${day.date} ${slot}: unknown book "${m[1]}" in "${ref}"`);
      if (/^[A-F]:/.test(m[2])) {
        if (book.id !== 'ESG') throw new Error(`${day.date} ${slot}: lettered chapter on ${book.id}`);
        continue;
      }
      const verses = m[2]
        .split(/\s+or\s+/)[0]
        .replace(/[–—]/g, '-')
        .replace(/\s*([:-])\s*/g, '$1')
        .replace(/\s*(?:\band\b|&)\s*/g, ',')
        .replace(/(\d)\s+([a-z]+)\b/g, '$1$2')
        .replace(/\.$/, '');
      let c = book.chapters === 1 ? 1 : 0;
      for (const part of verses.split(';')) {
        for (const item of part.split(',').map((s) => s.trim()).filter(Boolean)) {
          const r = /^(?:(\d+):)?(\d+)[a-z]*(?:-(?:(\d+):)?(\d+)[a-z]*)?$/i.exec(item);
          if (!r) throw new Error(`${day.date} ${slot}: bad verse range "${item}" in "${ref}"`);
          if (r[1]) c = Number(r[1]);
          const maxC = book.id === 'JOL' ? 4 : book.chapters; // NAB Joel has 4 chapters (ch. 4 = WEBC ch. 3).
          if (!c || c > maxC) throw new Error(`${day.date} ${slot}: chapter ${c} out of range for ${book.id} in "${ref}"`);
          if (r[3]) {
            const endC = Number(r[3]);
            if (endC < c || endC > maxC) throw new Error(`${day.date} ${slot}: chapter ${endC} out of range for ${book.id} in "${ref}"`);
            c = endC;
          } else if (r[4] && Number(r[4]) < Number(r[2])) {
            throw new Error(`${day.date} ${slot}: reversed verse range "${item}" in "${ref}"`);
          }
        }
      }
    }
  }
}

const years = process.argv.slice(2).map(Number);
if (!years.length || years.some((y) => !Number.isInteger(y))) {
  console.error('Usage: node scripts/import-liturgy.mjs <year> [year...]');
  process.exit(1);
}

async function get(path) {
  const res = await fetch(`${BASE}/${path}`);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

const dates = years.flatMap((y) => {
  const out = [];
  for (let d = new Date(Date.UTC(y, 0, 1)); d.getUTCFullYear() === y; d.setUTCDate(d.getUTCDate() + 1)) {
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
});

const byDate = new Map();
if (fs.existsSync(OUT)) {
  for (const day of JSON.parse(fs.readFileSync(OUT, 'utf8'))) {
    byDate.set(day.date, { ...day, readings: cleanReadings(day.date, day.readings) });
  }
}

for (let i = 0; i < dates.length; i += 16) {
  const batch = await Promise.all(
    dates.slice(i, i + 16).map(async (date) => {
      const [y, md] = [date.slice(0, 4), date.slice(5)];
      const [cal, rd] = await Promise.all([
        get(`liturgical-calendar/${y}/${md}.json`),
        get(`readings/${y}/${md}.json`),
      ]);
      return {
        date,
        season: cal.season,
        name: cal.celebration.name,
        rank: cal.celebration.type,
        readings: cleanReadings(date, rd.readings),
        usccb: rd.usccbLink,
      };
    }),
  );
  for (const day of batch) byDate.set(day.date, day);
}

const days = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
validateDays(days);
fs.writeFileSync(OUT, `${JSON.stringify(days, null, 1)}\n`);
console.log(`Wrote ${days.length} days (${days[0].date} to ${days.at(-1).date}).`);
