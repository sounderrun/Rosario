import days from '../data/liturgy.json' with { type: 'json' };
import { bookHref, chapterHref, getBooks, getChapters, type Book } from './bible.ts';

/* Daily Mass calendar (US) from cpbjr/catholic-readings-api, imported by
   scripts/import-liturgy.mjs. Only the references come from there; the text is
   read from our own WEBC data at build time. */

export interface Day {
  date: string;
  season: string;
  name: string;
  rank: string;
  readings: Partial<Record<ReadingKey, string>>;
  usccb: string;
}

type ReadingKey = 'firstReading' | 'psalm' | 'secondReading' | 'gospel';

const LABELS: Record<ReadingKey, string> = {
  firstReading: 'First reading',
  psalm: 'Responsorial psalm',
  secondReading: 'Second reading',
  gospel: 'Gospel',
};

const READING_KEYS = Object.keys(LABELS) as ReadingKey[];

export interface Verse { c: number; v: string; t: string }

export interface Reading {
  label: string;
  ref: string;
  /** Link into the WEBC reader. */
  href: string;
  /** WEBC text; empty when the lectionary numbering may differ from the WEBC. */
  verses: Verse[];
}

export const getDays = () => days as Day[];

export const dayHref = (date: string) => `/liturgy/${date}/`;

const RANKS: Record<string, string> = {
  SOLEMNITY: 'Solemnity',
  FEAST: 'Feast',
  MEMORIAL: 'Memorial',
  OPT_MEMORIAL: 'Optional memorial',
  COMMEMORATION: 'Commemoration',
  SUNDAY: 'Sunday',
  HOLY_WEEK: 'Holy Week',
  TRIDUUM: 'Paschal Triduum',
  FERIA: 'Weekday',
};

export const dayRefs = (day: Day): string[] =>
  READING_KEYS.map((key) => day.readings[key]).filter((ref): ref is string => Boolean(ref));

export const dayMeta = (day: Day): string =>
  [day.season, RANKS[day.rank]].filter((x, i, a) => x && a.indexOf(x) === i).join(' · ');

export function fallbackDay(now = new Date()): Day {
  const list = getDays();
  const today = now.toISOString().slice(0, 10);
  return list.find((d) => d.date >= today) ?? list.at(-1)!;
}

/* Naming differences between the lectionary and WEBC. */
const ALIASES: Record<string, string> = {
  psalm: 'psalms',
  'song of songs': 'song of solomon',
};

/* Greek additions to Esther (NAB chapters A-F) live inside WEBC Esther chapters 1-10. */
const ESTHER_ADDITION: Record<string, number> = { A: 1, B: 3, C: 4, D: 5, E: 8, F: 10 };

const NT = new Set([
  'MAT', 'MRK', 'LUK', 'JHN', 'ACT', 'ROM', '1CO', '2CO', 'GAL', 'EPH', 'PHP', 'COL', '1TH', '2TH',
  '1TI', '2TI', 'TIT', 'PHM', 'HEB', 'JAS', '1PE', '2PE', '1JN', '2JN', '3JN', 'JUD', 'REV',
]);

/* New Testament places where the lectionary (NAB) and WEBC verse numbers differ. */
const NT_DIFFERS = (id: string, c: number, v: number) =>
  (id === '2CO' && c === 13 && v >= 12) || (id === '3JN' && v >= 14) || (id === 'REV' && c === 13 && v === 1);

let byName: Map<string, Book> | undefined;

function findBook(name: string) {
  byName ??= new Map(getBooks('webc').map((b) => [b.name.toLowerCase(), b]));
  const key = name.toLowerCase();
  return byName.get(ALIASES[key] ?? key);
}

interface Range { c: number; from: number; to: number }

/** "Luke 3:15-16, 21-22" -> "Luke", "3:15-16, 21-22". The long form of "A or B" is kept. */
function splitRef(ref: string) {
  const m = /^((?:[123] )?[A-Za-z][A-Za-z ]*?)\s+((?:[A-F]:|\d).*)$/.exec(ref.trim());
  if (!m) return undefined;
  const verses = m[2]
    .split(/\s+or\s+/)[0]
    .replace(/[–—]/g, '-')
    .replace(/\s*([:-])\s*/g, '$1')
    .replace(/\s*(?:\band\b|&)\s*/g, ',')
    .replace(/(\d)\s+([a-z]+)\b/g, '$1$2')
    .replace(/\.$/, '');
  return { book: m[1], verses };
}

/** "3:15-16, 21-22" or "11:19a; 12:1-6a, 10ab" -> verse ranges. Partial-verse letters are
    dropped, so the whole verse is shown. Single-chapter books may omit the chapter. */
export function parseVerses(verses: string, defaultChapter = 0): Range[] | undefined {
  const ranges: Range[] = [];
  let c = defaultChapter;
  for (const part of verses.split(';')) {
    for (const item of part.split(',').map((s) => s.trim()).filter(Boolean)) {
      const r = /^(?:(\d+):)?(\d+)[a-z]*(?:-(?:(\d+):)?(\d+)[a-z]*)?$/i.exec(item);
      if (!r) return undefined;
      if (r[1]) c = Number(r[1]);
      if (!c) return undefined;
      const from = Number(r[2]);
      const endC = r[3] ? Number(r[3]) : c;
      const to = Number(r[4] ?? r[2]);
      if (endC < c || (endC === c && to < from)) return undefined;
      if (endC > c) {
        ranges.push({ c, from, to: Infinity });
        for (let mid = c + 1; mid < endC; mid++) ranges.push({ c: mid, from: 1, to: Infinity });
        c = endC;
        ranges.push({ c, from: 1, to });
      } else {
        ranges.push({ c, from, to });
      }
    }
  }
  return ranges.length ? ranges : undefined;
}

export function getReadings(day: Day): Reading[] {
  return READING_KEYS
    .filter((key) => day.readings[key])
    .map((key) => {
      const raw = day.readings[key]!;
      const ref = key === 'psalm' && /^\d+\s*:/.test(raw.trim()) ? `Psalm ${raw.trim()}` : raw;
      const split = splitRef(ref);
      const book = split && findBook(split.book);
      if (!split || !book) return { label: LABELS[key], ref, href: '/bible/webc/', verses: [] };
      const chapters = getChapters('webc', book);
      const ranges = parseVerses(split.verses, chapters.length === 1 ? 1 : 0);
      // Unparsable verses still link to the chapter named first, if the WEBC has it.
      let firstC = ranges?.[0].c ?? Number(/^(\d+):/.exec(split.verses)?.[1]);
      if (book.id === 'ESG' && !firstC) firstC = ESTHER_ADDITION[/^([A-F]):/.exec(split.verses)?.[1] ?? ''];
      else if (book.id === 'JOL' && firstC >= 3) firstC -= 1;
      const href = chapters.some((ch) => ch.c === firstC) ? chapterHref('webc', book, firstC) : bookHref('webc', book);
      if (!ranges || !NT.has(book.id)) return { label: LABELS[key], ref, href, verses: [] };

      const verses: Verse[] = [];
      const seen = new Set<string>();
      for (const { c, from, to } of ranges) {
        const chapter = chapters.find((ch) => ch.c === c);
        const found = chapter?.verses.filter((v) => Number(v.v) >= from && Number(v.v) <= to) ?? [];
        const complete = found.length > 0 && (to === Infinity || found.length === to - from + 1);
        if (!complete || found.some((v) => NT_DIFFERS(book.id, c, Number(v.v)))) {
          return { label: LABELS[key], ref, href, verses: [] };
        }
        for (const v of found) {
          const k = `${c}:${v.v}`;
          if (v.t.trim() && !seen.has(k)) {
            seen.add(k);
            verses.push({ c, v: v.v, t: v.t });
          }
        }
      }
      return { label: LABELS[key], ref, href: `${href}#v${ranges[0].from}`, verses };
    });
}
