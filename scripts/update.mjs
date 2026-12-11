// RIND CARDS Markedet – alle sæt – daglig opdatering af Pokémon-priser (Cardmarket via TCGdex)
// Kører i GitHub Actions. Gemmer:
//   data/latest.json        – aktuelle priser for alle fulgte kort
//   data/history/<set>.json – daglig pris-historik pr. kort (trend i EUR)
//   data/movers.json        – månedens / ugens største stigere og faldere
import fs from 'node:fs/promises';
import path from 'node:path';

const API = 'https://api.tcgdex.net/v2/en';
const DATA = path.resolve('data');
const TODAY = new Date().toISOString().slice(0, 10);
const MIN_PRICE = 1;          // gem kun kort med trend >= 1 EUR
const MOVER_MIN_PRICE = 5;    // movers kun for kort >= 5 EUR (undgår "bulk-støj")
const SINCE = '2024-01-01';   // alle sæt udgivet efter denne dato følges
const CLASSIC_SETS = [        // + udvalgte klassiske/populære sæt
  'base1', 'base2', 'base3', 'neo1', 'swsh7', 'swsh12.5', 'swsh4.5', 'cel25',
  'sv03.5', 'sv04.5', 'sv02', 'sv03', 'sv04'
];
const SKIP_RARITY = /^(Common|Uncommon|None)$/i;
const SKIP_SERIES = ['tcgp']; // TCG Pocket er digitale kort uden priser

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(url, tries = 4) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'rindcards-marked/1.0 (+https://rindcards.dk)' } });
      if (r.ok) return await r.json();
      if (r.status === 404) return null;
    } catch (e) { /* retry */ }
    await sleep(1000 * (i + 1));
  }
  return null;
}
async function pool(items, n, fn) {
  const out = []; let i = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}
const readJson = async (f, d) => { try { return JSON.parse(await fs.readFile(f, 'utf8')); } catch { return d; } };
const round = (v) => (v == null || Number.isNaN(v) ? null : Math.round(v * 100) / 100);

function pickPrice(cm) {
  if (!cm) return null;
  const f = (k) => (cm[k] ?? cm[`${k}-holo`] ?? null);
  const trend = f('trend'); if (trend == null) return null;
  return { trend: round(trend), avg1: round(f('avg1')), avg7: round(f('avg7')), avg30: round(f('avg30')), low: round(f('low')) };
}

async function main() {
  await fs.mkdir(path.join(DATA, 'history'), { recursive: true });

  // 1) Find sæt der skal følges
  const series = await get(`${API}/series`) || [];
  const setIds = new Set(CLASSIC_SETS);
  for (const s of series) {
    if (SKIP_SERIES.includes(s.id)) continue;
    const sd = await get(`${API}/series/${s.id}`);
    for (const set of sd?.sets || []) setIds.add(set.id);
  }
  const sets = (await pool([...setIds], 4, (id) => get(`${API}/sets/${id}`))).filter(Boolean);
  console.log('Sæt:', sets.map((s) => s.id).join(', '));

  // 2) Hent alle kort i sættene med priser
  const briefs = sets.flatMap((s) => (s.cards || []).map((c) => ({ ...c, setId: s.id, setName: s.name, release: s.releaseDate })));
  console.log('Kort at hente:', briefs.length);
  const cards = await pool(briefs, 8, async (b) => {
    const c = await get(`${API}/cards/${encodeURIComponent(b.id)}`);
    if (!c || SKIP_RARITY.test(c.rarity || '')) return null;
    const p = pickPrice(c.pricing?.cardmarket);
    if (!p || p.trend < MIN_PRICE) return null;
    return { id: c.id, name: c.name, no: c.localId, set: b.setId, setName: b.setName, release: b.release,
      rarity: c.rarity || '', img: c.image || null, ...p };
  });
  const list = cards.filter(Boolean);
  console.log('Kort med pris:', list.length);

  // 3) Opdater historik pr. sæt (maks 400 dage)
  const bySet = {};
  for (const c of list) (bySet[c.set] ||= []).push(c);
  const histAll = {};
  for (const [setId, arr] of Object.entries(bySet)) {
    const f = path.join(DATA, 'history', `${setId}.json`);
    const h = await readJson(f, {});
    for (const c of arr) {
      const rows = (h[c.id] ||= []).filter((r) => r[0] !== TODAY);
      rows.push([TODAY, c.trend]);
      h[c.id] = rows.slice(-400);
    }
    await fs.writeFile(f, JSON.stringify(h));
    Object.assign(histAll, h);
  }

  // 4) Movers: trend nu vs. ca. 30 dage siden (fra egen historik), ellers vs. 30-dages gennemsnit
  const daysAgo = (d) => new Date(Date.now() - d * 864e5).toISOString().slice(0, 10);
  const refAt = (id, d) => {
    const rows = histAll[id] || []; const target = daysAgo(d);
    const older = rows.filter((r) => r[0] <= target);
    return older.length ? older[older.length - 1][1] : null;
  };
  const moves = (days, fallbackKey) => list
    .filter((c) => c.trend >= MOVER_MIN_PRICE)
    .map((c) => {
      if (!c.avg7 || !c.avg30) return null;
      if (Math.abs(c.trend - c.avg7) / c.avg7 > 0.5) return null; // ustabil pris = tyndt marked, springes over
      const histRef = refAt(c.id, days);
      const now = histRef != null ? c.trend : (fallbackKey === 'avg30' ? c.avg7 : c.trend);
      const ref = histRef ?? c[fallbackKey];
      if (!ref) return null;
      return { id: c.id, name: c.name, setName: c.setName, no: c.no, img: c.img, trend: c.trend, ref: round(ref),
        pct: round(((now - ref) / ref) * 100), basis: histRef != null ? 'historik' : fallbackKey };
    })
    .filter(Boolean);
  const top = (arr, dir) => arr.slice().sort((a, b) => dir * (b.pct - a.pct)).slice(0, 12);
  const m30 = moves(30, 'avg30');
  const m7 = moves(7, 'avg7');
  const month = new Date().toLocaleDateString('da-DK', { month: 'long', year: 'numeric' });
  const movers = {
    updated: TODAY, month,
    month30: { risers: top(m30, 1), fallers: top(m30, -1) },
    week7: { risers: top(m7, 1), fallers: top(m7, -1) },
  };

  // 5) Gem
  list.sort((a, b) => b.trend - a.trend);
  await fs.writeFile(path.join(DATA, 'latest.json'), JSON.stringify({ updated: TODAY, source: 'Cardmarket via TCGdex', eurDkk: 7.46, total: list.length, cards: list.slice(0, 300) }));
  await fs.writeFile(path.join(DATA, 'index.json'), JSON.stringify({ updated: TODAY, cards: list.map((c) => [c.id, c.name, c.no, c.setName, c.trend, c.img]) }));
  await fs.writeFile(path.join(DATA, 'movers.json'), JSON.stringify(movers));

  // Månedsarkiv af movers (gemmes 1. gang hver måned)
  const archF = path.join(DATA, 'movers-archive.json');
  const arch = await readJson(archF, {});
  const key = TODAY.slice(0, 7);
  if (!arch[key]) { arch[key] = { month, risers: movers.month30.risers.slice(0, 10), fallers: movers.month30.fallers.slice(0, 10) }; }
  await fs.writeFile(archF, JSON.stringify(arch));
  console.log('Færdig:', TODAY);
}

main().catch((e) => { console.error(e); process.exit(1); });
