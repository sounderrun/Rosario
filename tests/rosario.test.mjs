import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { getBooks, getChapters, mapChapter } from '../src/lib/bible.ts';
import { dayMeta, dayRefs, fallbackDay, getDays, getReadings, parseVerses } from '../src/lib/liturgy.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const DIST = path.join(ROOT, 'dist');
const CANONICAL_KEYS = ['firstReading', 'psalm', 'secondReading', 'gospel'];
const DEAD_WEBC_KEYS = ['abbr', 'intro', 'omitted'];

function walkFiles(dir, ext, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, ext, out);
    else if (!ext || entry.name.endsWith(ext)) out.push(full);
  }
  return out;
}

test('liturgy.json: complete, ordered, clean, and every reading resolves to a WEBC chapter', () => {
  const days = getDays();
  assert.ok(days.length >= 365, `expected at least 365 days, got ${days.length}`);

  const chapterVerses = new Map();
  const webcBySlug = new Map(getBooks('webc').map((b) => [b.slug, b]));

  for (const day of days) {
    assert.ok(day.readings.firstReading, `${day.date}: missing firstReading`);
    assert.ok(day.readings.psalm, `${day.date}: missing psalm`);
    assert.ok(day.readings.gospel, `${day.date}: missing gospel`);

    // Canonical reading key order
    const keys = Object.keys(day.readings);
    const ordered = CANONICAL_KEYS.filter((k) => k in day.readings);
    assert.deepEqual(keys, ordered, `${day.date}: reading keys out of order (${keys.join(', ')})`);

    for (const val of [day.season, day.name, ...Object.values(day.readings)]) {
      assert.ok(!val.includes('\u00a0'), `${day.date}: raw NBSP found in "${val}"`);
    }
    for (const ref of Object.values(day.readings)) {
      assert.ok(!/\b(Phiippians|Sirarch)\b/i.test(ref), `${day.date}: unpatched typo in "${ref}"`);
    }

    for (const r of getReadings(day)) {
      const m = /^\/bible\/webc\/([a-z0-9-]+)\/(\d+)\/(?:#v(\d+))?$/.exec(r.href);
      assert.ok(m, `${day.date} (${r.label} "${r.ref}"): unresolved href "${r.href}"`);
      if (m[3]) {
        const key = `${m[1]}/${m[2]}`;
        if (!chapterVerses.has(key)) {
          const ch = getChapters('webc', webcBySlug.get(m[1])).find((c) => c.c === Number(m[2]));
          chapterVerses.set(key, new Set(ch.verses.filter((v) => v.t.trim()).map((v) => v.v)));
        }
        assert.ok(chapterVerses.get(key).has(m[3]), `${day.date} "${r.ref}": missing anchor #v${m[3]}`);
      }
    }
  }
});

test('liturgy.json: calendar has at least 60 days of runway left', () => {
  const last = getDays().at(-1).date;
  const daysLeft = (Date.parse(`${last}T00:00:00Z`) - Date.now()) / 864e5;
  assert.ok(daysLeft >= 60, `liturgy.json ends ${last} (${Math.floor(daysLeft)} days left; < 60)`);
});

test('liturgy helpers: parseVerses, special ref resolution, dayRefs, dayMeta, fallbackDay', () => {
  assert.deepEqual(parseVerses('7-20', 1), [{ c: 1, from: 7, to: 20 }]);
  assert.deepEqual(parseVerses('1:1-3:5'), [
    { c: 1, from: 1, to: Infinity },
    { c: 2, from: 1, to: Infinity },
    { c: 3, from: 1, to: 5 },
  ]);
  assert.equal(parseVerses('3:1-1:5'), undefined);
  assert.equal(parseVerses('1:5-3'), undefined);
  assert.equal(parseVerses('2:5-2:3'), undefined);

  // Split-verse deduplication, Greek Esther C -> ch 4, bare psalm, NAB Joel 4 -> ch 3, Rev 13:1 guard
  const sample = (readings) => ({ date: '2026-01-01', season: 'Lent', name: 'Test', rank: 'FERIA', readings, usccb: '' });
  const split = getReadings(sample({ gospel: 'John 1:1-3a, 3b-4' }))[0];
  assert.deepEqual(split.verses.map((v) => v.v), ['1', '2', '3', '4']);
  assert.equal(getReadings(sample({ firstReading: 'Esther C:12, 14-16, 23-25' }))[0].href, '/bible/webc/esther/4/');
  const barePsalm = getReadings(sample({ psalm: '137:1-2, 3, 4-5, 6' }))[0];
  assert.equal(barePsalm.href, '/bible/webc/psalms/137/');
  assert.equal(barePsalm.ref, 'Psalm 137:1-2, 3, 4-5, 6');
  assert.equal(getReadings(sample({ firstReading: 'Joel 4:12-21' }))[0].href, '/bible/webc/joel/3/');
  assert.deepEqual(getReadings(sample({ firstReading: 'Revelation 13:1-2' }))[0].verses, []);

  // dayRefs canonical ordering (both real Palm Sunday/Easter Vigil and scrambled keys)
  const days = getDays();
  const palm = days.find((d) => d.date === '2026-03-29');
  const vigil = days.find((d) => d.date === '2026-04-04');
  assert.ok(dayRefs(palm).at(-1).startsWith('Matthew 26:'));
  assert.ok(dayRefs(vigil).at(-1).startsWith('Matthew 28:'));
  assert.deepEqual(
    dayRefs(sample({ gospel: 'G', psalm: 'P', secondReading: 'S', firstReading: 'F' })),
    ['F', 'P', 'S', 'G'],
  );

  // dayMeta deduplication & fallbackDay boundaries
  assert.equal(dayMeta({ ...sample({}), season: 'Holy Week', rank: 'HOLY_WEEK' }), 'Holy Week');
  assert.equal(dayMeta({ ...sample({}), season: 'Ordinary Time', rank: 'FERIA' }), 'Ordinary Time · Weekday');
  assert.equal(dayMeta({ ...sample({}), season: 'Lent', rank: 'UNKNOWN' }), 'Lent');
  assert.equal(fallbackDay(new Date('2026-06-15T12:00:00Z')).date, '2026-06-15');
  assert.equal(fallbackDay(new Date('2025-01-01T12:00:00Z')).date, days[0].date);
  assert.equal(fallbackDay(new Date('2028-01-01T12:00:00Z')).date, days.at(-1).date);
});

test('bible: 73 aligned books and Psalm/Esther chapter mapping boundaries', () => {
  const webc = getBooks('webc');
  const drc = getBooks('drc');
  assert.equal(webc.length, 73);
  assert.equal(drc.length, 73);
  assert.deepEqual(webc.map((b) => b.slug), drc.map((b) => b.slug));

  const wPsa = webc.find((b) => b.id === 'PSA');
  const dPsa = drc.find((b) => b.id === 'PSA');
  const hToV = [[8, 8], [9, 9], [10, 9], [11, 10], [113, 112], [114, 113], [115, 113], [116, 114], [117, 116], [146, 145], [147, 146], [148, 148]];
  for (const [h, v] of hToV) assert.equal(mapChapter('webc', 'drc', wPsa, h), v, `Ps webc ${h} -> drc ${v}`);
  const vToH = [[8, 8], [9, 9], [10, 11], [112, 113], [113, 114], [114, 116], [115, 116], [116, 117], [145, 146], [146, 147], [147, 147], [148, 148]];
  for (const [v, h] of vToH) assert.equal(mapChapter('drc', 'webc', dPsa, v), h, `Ps drc ${v} -> webc ${h}`);

  const wEst = webc.find((b) => b.id === 'ESG');
  const dEst = drc.find((b) => b.id === 'EST');
  for (const [d, w] of [[1, 1], [10, 10], [11, 1], [12, 1], [13, 3], [14, 4], [15, 5], [16, 8]]) {
    assert.equal(mapChapter('drc', 'webc', dEst, d), w, `Est drc ${d} -> webc ${w}`);
  }
  assert.equal(mapChapter('webc', 'drc', wEst, 1), 1);
  assert.equal(mapChapter('webc', 'drc', wEst, 10), 10);
});

test('webc JSON data contains no dead fields (abbr, intro, title, omitted)', () => {
  const dir = path.join(ROOT, 'src/data/bible/webc');
  const index = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
  for (const b of index.books) {
    for (const k of DEAD_WEBC_KEYS) assert.ok(!(k in b), `webc/index.json ${b.id}: dead key "${k}"`);
    const data = JSON.parse(fs.readFileSync(path.join(dir, `${b.slug}.json`), 'utf8'));
    for (const k of DEAD_WEBC_KEYS) assert.ok(!(k in data), `webc/${b.slug}.json: dead key "${k}"`);
    for (const ch of data.chapters) {
      assert.ok(!('title' in ch), `webc/${b.slug}.json ch.${ch.c}: dead key "title"`);
      for (const v of ch.verses) {
        assert.ok(!('omitted' in v), `webc/${b.slug}.json ch.${ch.c}:${v.v}: dead key "omitted"`);
      }
    }
  }
});

test('post-build dist/: internal links, anchors, CSP hashes, .mark styling, and backdrop-filter', { skip: !fs.existsSync(DIST) }, () => {
  const htmlFiles = walkFiles(DIST, '.html');
  assert.ok(htmlFiles.length > 3500, `expected >3500 built HTML pages, got ${htmlFiles.length}`);

  const pageIds = new Map();
  const pageRefs = [];
  let cspPages = 0;

  for (const file of htmlFiles) {
    const html = fs.readFileSync(file, 'utf8');
    const rel = `/${path.relative(DIST, file).replace(/\\/g, '/')}`;
    const route = rel.endsWith('/index.html') ? rel.slice(0, -'index.html'.length) : rel;

    const ids = new Set();
    for (const m of html.matchAll(/\bid="([^"]+)"/g)) ids.add(m[1]);
    pageIds.set(route, ids);

    const stripped = html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
    for (const m of stripped.matchAll(/\b(?:href|src)="(\/[^"]*)"/g)) pageRefs.push([route, m[1]]);

    const csp = /<meta http-equiv="content-security-policy" content="([^"]+)"/i.exec(html)?.[1];
    if (csp) {
      cspPages++;
      const styleSrc = /style-src([^;]*)/.exec(csp)?.[1] ?? '';
      const scriptSrc = /script-src([^;]*)/.exec(csp)?.[1] ?? '';
      assert.ok(!/<[^>]*\sstyle\s*=/i.test(stripped), `${route}: inline style attribute violates CSP`);
      assert.ok(!/<[^>]*\son[a-z]+\s*=/i.test(stripped), `${route}: inline event handler violates CSP`);

      for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
        const hash = `sha256-${crypto.createHash('sha256').update(m[1], 'utf8').digest('base64')}`;
        assert.ok(styleSrc.includes(hash), `${route}: unhashed <style> (${hash})`);
      }
      for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
        const attrs = m[1];
        if (/\bsrc=|\btype=["']application\/json["']/i.test(attrs)) continue;
        const hash = `sha256-${crypto.createHash('sha256').update(m[2], 'utf8').digest('base64')}`;
        assert.ok(scriptSrc.includes(hash), `${route}: unhashed <script> (${hash})`);
      }
    } else {
      assert.ok(!/<script\b|<style\b/i.test(html), `${route}: missing CSP on page with script/style`);
    }
  }
  assert.ok(cspPages > 3500, `expected >3500 CSP pages, got ${cspPages}`);

  for (const [from, raw] of pageRefs) {
    if (raw.startsWith('//')) continue;
    const [urlPath, hash] = raw.split('#');
    const clean = urlPath.split('?')[0];
    const targetRoute = clean.endsWith('/') ? clean : `${clean}/`;
    const diskPath = path.join(DIST, clean.replace(/^\//, ''));
    const exists = pageIds.has(clean) || pageIds.has(targetRoute) || fs.existsSync(diskPath);
    assert.ok(exists, `${from}: broken internal link "${raw}"`);
    if (hash) {
      const targetIds = pageIds.get(clean) ?? pageIds.get(targetRoute);
      assert.ok(targetIds?.has(hash), `${from}: missing anchor #${hash} on "${clean}"`);
    }
  }

  // Verify unprefixed backdrop-filter and .mark header styling in built CSS
  const indexHtml = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8');
  const astroDir = path.join(DIST, '_astro');
  const cssTexts = [
    ...(fs.existsSync(astroDir) ? walkFiles(astroDir, '.css').map((f) => fs.readFileSync(f, 'utf8')) : []),
    ...[...indexHtml.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]),
  ];
  const allCss = cssTexts.join('\n');
  assert.ok(/(?:^|[{;])\s*backdrop-filter\s*:\s*blur\(10px\)/.test(allCss), 'built CSS missing unprefixed backdrop-filter');

  const brandTag = /<a\b[^>]*class="[^"]*\bbrand\b[^"]*"[^>]*>/i.exec(indexHtml)?.[0] ?? '';
  const markTag = /<svg\b[^>]*class="[^"]*\bmark\b[^"]*"[^>]*>/i.exec(indexHtml)?.[0] ?? '';
  assert.ok(brandTag && markTag, 'dist/index.html missing .brand or .mark SVG');
  const brandCid = /data-astro-cid-[a-z0-9]+/i.exec(brandTag)?.[0];
  const markCid = /data-astro-cid-[a-z0-9]+/i.exec(markTag)?.[0];
  const validMarkSelectors = new Set(
    [
      brandCid && `.brand[${brandCid}] .mark`,
      markCid && `.mark[${markCid}]`,
      markCid && `svg[${markCid}]`,
      '.mark',
      '.brand .mark',
      '.site-header .mark',
    ].filter(Boolean),
  );
  const rubricSelectors = [...allCss.matchAll(/([^{}]+)\{[^{}]*color\s*:\s*var\(--rubric\)[^{}]*\}/g)]
    .flatMap((m) => m[1].split(',').map((s) => s.trim()));
  assert.ok(
    rubricSelectors.some((sel) => validMarkSelectors.has(sel)),
    `no CSS rule with color:var(--rubric) matches ${markTag} (brandCid=${brandCid}, markCid=${markCid})`,
  );
});
