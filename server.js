// Vinonimous Long-Tail Payout Lens v2 — CoinGecko x Superteam "Long Tail"
// hackathon (Analytics, Data & Media), built 15 Dec 2026.
//
// The question this answers: a creator gets paid in a long-tail Solana token.
// The headline amount means nothing. What is it worth in USD, what would it
// actually realize if sold into its pool, and how risky is holding it?
//
// Data: CoinGecko API (majors, global, SOL chart, trending) +
// GeckoTerminal, CoinGecko's onchain API (pools, reserves, OHLCV, token
// info, GT score) + Solana mainnet JSON-RPC (wallet holdings, slot).
// Zero dependencies. Read-only: no keys, no signing, no custody.
// Optional COINGECKO_API_KEY raises rate limits; never required, never logged.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

export const VERSION = '2.0.0';
const PORT = process.env.PORT || 8901;
const RPC = process.env.SOLANA_RPC || 'https://api.mainnet-beta.solana.com';
const CG = 'https://api.coingecko.com/api/v3';
const GT = 'https://api.geckoterminal.com/api/v2';
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const WSOL_MINT = 'So11111111111111111111111111111111111111112';
const TOKEN_PROGRAMS = [
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', // SPL Token
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', // Token-2022
];
const here = dirname(fileURLToPath(import.meta.url));
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const round = (n, d = 2) => (n == null ? null : Math.round(n * 10 ** d) / 10 ** d);
export const median = (xs) => {
  const a = xs.filter((x) => x != null && Number.isFinite(x)).sort((x, y) => x - y);
  if (!a.length) return null;
  return a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2;
};

// ---------- resilient fetching: TTL cache + stale-on-error, always labeled --
const cache = new Map();
async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return { val: hit.val, stale: false };
  try {
    const val = await fn();
    cache.set(key, { at: Date.now(), val });
    return { val, stale: false };
  } catch (e) {
    if (hit) return { val: hit.val, stale: true, staleReason: String(e.message || e), staleSince: new Date(hit.at).toISOString() };
    throw e;
  }
}
async function getJson(url, { cg = false } = {}) {
  const headers = { Accept: 'application/json' };
  if (cg && process.env.COINGECKO_API_KEY) headers['x-cg-demo-api-key'] = process.env.COINGECKO_API_KEY;
  const attempt = async () => {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw Object.assign(new Error(`${new URL(url).hostname} HTTP ${r.status}`), { status: r.status });
    return r.json();
  };
  // GeckoTerminal free tier is ~30 calls/min: serialize + space GT calls and
  // retry once on 429 instead of failing the whole page.
  if (url.startsWith(GT)) {
    const run = gtQueue.then(async () => {
      const wait = Math.max(0, gtLastAt + 350 - Date.now());
      if (wait) await new Promise((res) => setTimeout(res, wait));
      gtLastAt = Date.now();
      try { return await attempt(); }
      catch (e) {
        if (e.status !== 429) throw e;
        await new Promise((res) => setTimeout(res, 1500));
        gtLastAt = Date.now();
        return attempt();
      }
    });
    gtQueue = run.catch(() => {});
    return run;
  }
  try { return await attempt(); }
  catch (e) {
    if (e.status !== 429) throw e;
    await new Promise((res) => setTimeout(res, 1500));
    return attempt();
  }
}
let gtQueue = Promise.resolve();
let gtLastAt = 0;
async function rpc(method, params) {
  const r = await fetch(RPC, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(20000),
  });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message || 'RPC error');
  return j.result;
}
const settle = async (p) => { try { return { ok: true, ...(await p) }; } catch (e) { return { ok: false, error: String(e.message || e) }; } };

// ---------- analytics core (pure, unit-tested in test.mjs) -------------------
// Constant-product realizable-value model. GeckoTerminal reserve_in_usd is
// the whole pool (both sides); a balanced pool holds ~half in the base token
// and ~half in the quote. Selling spot value x into it realizes
// quote * x / (base + x). This is an estimate, labeled as such in the UI —
// concentrated-liquidity pools differ, and routing across pools helps.
export function realizable(spotValueUsd, reserveUsd) {
  if (spotValueUsd == null || !(spotValueUsd > 0)) return null;
  if (!reserveUsd || !(reserveUsd > 0)) return { spotUsd: spotValueUsd, realizableUsd: null, haircutPct: null };
  const half = reserveUsd / 2;
  const got = (half * spotValueUsd) / (half + spotValueUsd);
  return { spotUsd: spotValueUsd, realizableUsd: got, haircutPct: (1 - got / spotValueUsd) * 100 };
}
// Largest spot value whose sale keeps the model haircut at or below h%.
export function maxSpotForHaircut(reserveUsd, haircutPct) {
  if (!reserveUsd || !(reserveUsd > 0) || !(haircutPct > 0 && haircutPct < 100)) return null;
  const h = haircutPct / 100;
  return (reserveUsd / 2) * (h / (1 - h));
}
export const classify = (mcapUsd, mint) =>
  mint === USDC_MINT || mint === WSOL_MINT ? 'major'
  : mcapUsd == null ? 'long-tail' // priced or not, no reported mcap = deep long tail
  : mcapUsd >= 100_000_000 ? 'large-cap'
  : mcapUsd >= 10_000_000 ? 'mid-cap' : 'long-tail';

// Explainable 0-100 scores. Every component is shown in the UI/README.
export function scorePool(p) {
  const logScore = (v, lo, hi) => (v == null || v <= 0 ? 0 : clamp(((Math.log10(v) - lo) / (hi - lo)) * 100, 0, 100));
  const liquidity = logScore(p.reserveUsd, 3, 6);            // $1k -> 0, $1M -> 100
  const activity = logScore(p.volume24h, 3, 7);              // $1k -> 0, $10M -> 100
  const smallCap = p.mcapUsd == null ? 50
    : clamp(100 - ((Math.log10(Math.max(p.mcapUsd, 1e4)) - 4) / 4) * 100, 0, 100); // $10k -> 100, $100M -> 0
  const tail = Math.round(0.4 * smallCap + 0.3 * liquidity + 0.3 * activity);
  const mcapReserve = p.mcapUsd && p.reserveUsd ? p.mcapUsd / p.reserveUsd : null;
  const turnover = p.volume24h && p.reserveUsd ? p.volume24h / p.reserveUsd : null;
  const vol = Math.abs(p.change1h || 0) + Math.abs(p.change6h || 0) / 2;
  let risk = 0;
  risk += p.reserveUsd == null ? 30 : p.reserveUsd < 10_000 ? 35 : p.reserveUsd < 50_000 ? 25 : p.reserveUsd < 250_000 ? 12 : 4;
  risk += mcapReserve == null ? 10 : mcapReserve > 100 ? 25 : mcapReserve > 50 ? 18 : mcapReserve > 20 ? 10 : 3;
  risk += clamp(vol / 2, 0, 20);
  risk += p.ageHours != null && p.ageHours < 24 ? 12 : p.ageHours != null && p.ageHours < 24 * 7 ? 6 : 0;
  risk += p.buyPressure != null && p.buyPressure < 0.45 ? 8 : 0;
  const flags = [];
  if (p.reserveUsd != null && p.reserveUsd < 25_000) flags.push('thin liquidity (<$25k reserve)');
  if (mcapReserve != null && mcapReserve > 50) flags.push(`market cap ${Math.round(mcapReserve)}x pool reserve`);
  if (turnover != null && turnover > 10) flags.push(`churn: 24h volume ${turnover.toFixed(1)}x reserve`);
  if (p.ageHours != null && p.ageHours < 24) flags.push('pool under 24h old');
  if (p.change24h != null && Math.abs(p.change24h) > 100) flags.push(`24h move ${p.change24h > 0 ? '+' : ''}${Math.round(p.change24h)}%`);
  if (p.buyPressure != null && p.buyPressure < 0.45) flags.push('sell pressure (buys <45% of trades)');
  return {
    tailScore: tail,
    scores: { liquidity: Math.round(liquidity), activity: Math.round(activity), smallCap: Math.round(smallCap), risk: Math.round(clamp(risk, 0, 100)) },
    mcapReserve: round(mcapReserve, 1), turnover: round(turnover, 2), flags,
  };
}
export function payoutGrade(haircutPct, reserveUsd) {
  if (haircutPct == null) return { grade: '?', label: 'Unknown — pool reserve not reported' };
  if (haircutPct < 1 && (reserveUsd ?? 0) >= 100_000) return { grade: 'A', label: 'Realizable — deep pool, negligible exit cost' };
  if (haircutPct < 2) return { grade: 'B', label: 'Mostly realizable — small exit cost' };
  if (haircutPct < 5) return { grade: 'C', label: 'Noticeable exit cost — sell in tranches' };
  if (haircutPct < 15) return { grade: 'D', label: 'Headline value overstates cash value' };
  return { grade: 'F', label: 'Mirage — pool cannot absorb this payout' };
}

function shapePool(p) {
  const a = p.attributes || {};
  const created = a.pool_created_at ? Date.parse(a.pool_created_at) : null;
  const tx = a.transactions?.h24 || {};
  const buys = num(tx.buys), sells = num(tx.sells);
  const base = {
    pool: a.address, name: a.name,
    dex: p.relationships?.dex?.data?.id || null,
    priceUsd: num(a.base_token_price_usd),
    change5m: num(a.price_change_percentage?.m5),
    change1h: num(a.price_change_percentage?.h1),
    change6h: num(a.price_change_percentage?.h6),
    change24h: num(a.price_change_percentage?.h24),
    reserveUsd: num(a.reserve_in_usd),
    volume24h: num(a.volume_usd?.h24), volume1h: num(a.volume_usd?.h1),
    mcapUsd: (() => { const m = num(a.market_cap_usd) ?? num(a.fdv_usd); return m && m > 0 ? m : null; })(),
    createdAt: a.pool_created_at || null,
    ageHours: created ? round((Date.now() - created) / 3_600_000, 1) : null,
    buys24h: buys, sells24h: sells,
    uniqueTraders24h: num(tx.unique_traders),
    buyPressure: buys != null && sells != null && buys + sells > 0 ? round(buys / (buys + sells), 3) : null,
    baseMint: (p.relationships?.base_token?.data?.id || '').replace('solana_', '') || null,
    geckoterminal: `https://www.geckoterminal.com/solana/pools/${a.address}`,
  };
  return { ...base, ...scorePool(base) };
}
const fmtUsd = (n) => (n == null ? '—' : '$' + Math.round(n).toLocaleString('en-US'));

// ---------- market board + the day's long-tail story -------------------------
async function fetchMarket() {
  const [majorsR, trendingR, newR, globalR, chartR, trendCoinsR] = await Promise.all([
    settle(cached('majors', 60_000, () => getJson(`${CG}/simple/price?ids=solana,usd-coin&vs_currencies=usd&include_24hr_change=true&include_market_cap=true`, { cg: true }))),
    settle(cached('trending', 60_000, () => getJson(`${GT}/networks/solana/trending_pools?page=1`))),
    settle(cached('newpools', 120_000, () => getJson(`${GT}/networks/solana/new_pools?page=1`))),
    settle(cached('global', 300_000, () => getJson(`${CG}/global`, { cg: true }))),
    settle(cached('solchart', 600_000, () => getJson(`${CG}/coins/solana/market_chart?vs_currency=usd&days=7`, { cg: true }))),
    settle(cached('trendcoins', 300_000, () => getJson(`${CG}/search/trending`, { cg: true }))),
  ]);
  const sources = [
    ['CoinGecko /simple/price', majorsR], ['GeckoTerminal trending_pools', trendingR],
    ['GeckoTerminal new_pools', newR], ['CoinGecko /global', globalR],
    ['CoinGecko SOL market_chart', chartR], ['CoinGecko search/trending', trendCoinsR],
  ].map(([name, r]) => ({ name, ok: r.ok, stale: !!r.stale, error: r.ok ? null : r.error }));
  if (!trendingR.ok && !majorsR.ok) throw new Error('CoinGecko and GeckoTerminal both unreachable');
  const pools = (trendingR.val?.data || []).map(shapePool)
    .sort((a, b) => b.tailScore - a.tailScore).slice(0, 20);
  const newPools = (newR.val?.data || []).map(shapePool);
  const majors = majorsR.val || {};
  const g = globalR.val?.data || {};
  const chart = (chartR.val?.prices || []).filter((_, i) => i % 4 === 0)
    .map(([t, v]) => ({ t, usd: round(v, 2) }));
  const totalReserve = pools.reduce((n, p) => n + (p.reserveUsd || 0), 0);
  const totalVol = pools.reduce((n, p) => n + (p.volume24h || 0), 0);
  const byReserve = [...pools].sort((a, b) => (b.reserveUsd || 0) - (a.reserveUsd || 0));
  const stats = {
    poolsTracked: pools.length,
    totalReserveUsd: round(totalReserve, 0), totalVolume24hUsd: round(totalVol, 0),
    medianReserveUsd: round(median(pools.map((p) => p.reserveUsd)), 0),
    medianMcapUsd: round(median(pools.map((p) => p.mcapUsd)), 0),
    medianTurnover: round(median(pools.map((p) => p.turnover)), 2),
    medianChange24h: round(median(pools.map((p) => p.change24h)), 1),
    top3ReserveSharePct: totalReserve ? round((byReserve.slice(0, 3).reduce((n, p) => n + (p.reserveUsd || 0), 0) / totalReserve) * 100, 1) : null,
    thinPoolsPct: pools.length ? round((pools.filter((p) => (p.reserveUsd ?? 0) < 50_000).length / pools.length) * 100, 0) : null,
    gainers: pools.filter((p) => (p.change24h || 0) > 0).length,
    newPoolsSampled: newPools.length,
    newMedianReserveUsd: round(median(newPools.map((p) => p.reserveUsd)), 0),
    newThinPct: newPools.length ? round((newPools.filter((p) => (p.reserveUsd ?? 0) < 5_000).length / newPools.length) * 100, 0) : null,
    newQuietPct: newPools.length ? round((newPools.filter((p) => (p.volume24h ?? 0) < 1_000).length / newPools.length) * 100, 0) : null,
  };
  // Auto-written insight: every sentence is arithmetic on the numbers above.
  const insights = [];
  if (pools.length) {
    insights.push(`Liquidity is concentrated: the top 3 of ${pools.length} trending Solana pools hold ${stats.top3ReserveSharePct}% of their combined ${fmtUsd(totalReserve)} reserve, while the median pool holds only ${fmtUsd(stats.medianReserveUsd)}.`);
    insights.push(`${stats.thinPoolsPct}% of trending pools have under $50k of reserve — exiting a $5,000 payout from even a $50k pool costs ~17% in the constant-product model, and more from thinner ones. Headline token amounts there are not cash.`);
    insights.push(`Median 24h turnover is ${stats.medianTurnover}x reserve and the median trending pool moved ${stats.medianChange24h > 0 ? '+' : ''}${stats.medianChange24h}% in 24h (${stats.gainers}/${pools.length} green): the long tail churns far faster than it accumulates depth.`);
  }
  if (newPools.length) {
    insights.push(`Birth is cheap, survival is not: of the ${newPools.length} newest Solana pools, ${stats.newThinPct}% launched with under $5k reserve and ${stats.newQuietPct}% did under $1k of 24h volume. Getting paid in a newborn token is usually getting paid in an IOU.`);
  }
  const best = pools[0];
  if (best) insights.push(`Highest tail score now: ${best.name} (${best.tailScore}/100, reserve ${fmtUsd(best.reserveUsd)}, mcap ${fmtUsd(best.mcapUsd)}, risk ${best.scores.risk}/100${best.flags.length ? '; flags: ' + best.flags.join(', ') : ''}).`);
  return {
    version: VERSION, fetchedAt: new Date().toISOString(),
    stale: sources.some((s) => s.stale),
    sol: { usd: majors.solana?.usd ?? null, change24h: round(majors.solana?.usd_24h_change, 2), mcap: majors.solana?.usd_market_cap ?? null, chart7d: chart },
    usdc: { usd: majors['usd-coin']?.usd ?? null, change24h: round(majors['usd-coin']?.usd_24h_change, 3) },
    global: {
      totalMcapUsd: g.total_market_cap?.usd ?? null, totalVolume24hUsd: g.total_volume?.usd ?? null,
      btcDominancePct: round(g.market_cap_percentage?.btc, 1), solDominancePct: round(g.market_cap_percentage?.sol, 2),
      activeCoins: g.active_cryptocurrencies ?? null,
    },
    trendingCoins: (trendCoinsR.val?.coins || []).slice(0, 7).map((c) => ({
      name: c.item?.name, symbol: (c.item?.symbol || '').toUpperCase(),
      rank: c.item?.market_cap_rank ?? null,
      change24h: round(c.item?.data?.price_change_percentage_24h?.usd, 1),
    })),
    pools, stats, insights, sources,
    attribution: 'Data by CoinGecko API and GeckoTerminal (CoinGecko onchain).',
  };
}
let snapshot = null;
async function market() {
  try {
    const { val, stale } = await cached('market', 60_000, fetchMarket);
    return { ...val, stale: stale || val.stale };
  } catch (e) {
    if (!snapshot) {
      try { snapshot = JSON.parse(await readFile(join(here, 'snapshot.json'), 'utf8')); } catch { /* none */ }
    }
    if (snapshot) return { ...snapshot.market, stale: true, snapshotAt: snapshot.capturedAt, staleReason: String(e.message || e) };
    throw e;
  }
}

// ---------- pool detail: OHLCV-derived volatility ----------------------------
async function poolDetail(address) {
  const [poolR, ohlcvR] = await Promise.all([
    settle(cached(`pool:${address}`, 60_000, () => getJson(`${GT}/networks/solana/pools/${address}`))),
    settle(cached(`ohlcv:${address}`, 120_000, () => getJson(`${GT}/networks/solana/pools/${address}/ohlcv/hour?aggregate=1&limit=24`))),
  ]);
  if (!poolR.ok) throw new Error(poolR.error);
  const pool = shapePool(poolR.val.data);
  const candles = (ohlcvR.val?.data?.attributes?.ohlcv_list || [])
    .map(([t, o, h, l, c, v]) => ({ t, open: o, high: h, low: l, close: c, volumeUsd: round(v, 0) }))
    .sort((a, b) => a.t - b.t);
  let volatilityPct = null, maxDrawdownPct = null, rangePct = null;
  if (candles.length > 2) {
    const rets = candles.slice(1).map((c, i) => Math.log(c.close / candles[i].close)).filter(Number.isFinite);
    const mean = rets.reduce((n, x) => n + x, 0) / rets.length;
    volatilityPct = round(Math.sqrt(rets.reduce((n, x) => n + (x - mean) ** 2, 0) / rets.length) * 100, 2);
    let peak = -Infinity, dd = 0;
    for (const c of candles) { peak = Math.max(peak, c.close); dd = Math.max(dd, (peak - c.close) / peak); }
    maxDrawdownPct = round(dd * 100, 1);
    const hi = Math.max(...candles.map((c) => c.high)), lo = Math.min(...candles.map((c) => c.low));
    rangePct = lo > 0 ? round(((hi - lo) / lo) * 100, 1) : null;
  }
  return { pool, candles, volatilityHourlyPct: volatilityPct, maxDrawdown24hPct: maxDrawdownPct, range24hPct: rangePct, fetchedAt: new Date().toISOString() };
}

// ---------- pricing -----------------------------------------------------------
async function priceMints(mints) {
  const out = new Map();
  const majorsR = await settle(cached('majors', 60_000, () =>
    getJson(`${CG}/simple/price?ids=solana,usd-coin&vs_currencies=usd&include_24hr_change=true&include_market_cap=true`, { cg: true })));
  const majors = majorsR.val || {};
  out.set(WSOL_MINT, { symbol: 'SOL', name: 'Solana', priceUsd: majors.solana?.usd ?? null, reserveUsd: null, mcapUsd: majors.solana?.usd_market_cap ?? null, source: 'CoinGecko' });
  out.set(USDC_MINT, { symbol: 'USDC', name: 'USD Coin', priceUsd: majors['usd-coin']?.usd ?? null, reserveUsd: null, mcapUsd: null, source: 'CoinGecko' });
  const rest = [...new Set(mints.filter((m) => !out.has(m)))];
  for (let i = 0; i < rest.length; i += 30) {
    const batch = rest.slice(i, i + 30);
    const r = await settle(cached(`multi:${batch.join(',')}`, 60_000,
      () => getJson(`${GT}/networks/solana/tokens/multi/${batch.join(',')}`)));
    for (const t of r.val?.data || []) {
      const a = t.attributes || {};
      out.set(a.address, {
        symbol: a.symbol, name: a.name, image: a.image_url || null,
        priceUsd: num(a.price_usd), reserveUsd: num(a.total_reserve_in_usd) || null,
        mcapUsd: (() => { const m = num(a.market_cap_usd) ?? num(a.fdv_usd); return m && m > 0 ? m : null; })(),
        volume24h: num(a.volume_usd?.h24), source: 'GeckoTerminal',
      });
    }
  }
  return out;
}

// ---------- payout valuation: spot vs realizable ------------------------------
async function valuePayout(mint, amount) {
  const [prices, infoR, poolsR] = await Promise.all([
    priceMints([mint]),
    settle(cached(`info:${mint}`, 300_000, () => getJson(`${GT}/networks/solana/tokens/${mint}/info`))),
    settle(cached(`tpools:${mint}`, 60_000, () => getJson(`${GT}/networks/solana/tokens/${mint}/pools?page=1`))),
  ]);
  let p = prices.get(mint);
  const info = infoR.val?.data?.attributes || {};
  const tokenPools = (poolsR.val?.data || []).map(shapePool)
    .sort((a, b) => (b.reserveUsd || 0) - (a.reserveUsd || 0)).slice(0, 5);
  const bestPool = tokenPools[0] || null;
  // tokens/multi sometimes omits a token that clearly trades: fall back to
  // the deepest pool's own base-token price (same GeckoTerminal source).
  if ((!p || p.priceUsd == null) && bestPool?.baseMint === mint && bestPool.priceUsd != null) {
    p = { symbol: info.symbol || (bestPool.name || '').split('/')[0].trim() || 'TOKEN',
      name: info.name || bestPool.name, priceUsd: bestPool.priceUsd,
      reserveUsd: bestPool.reserveUsd, mcapUsd: bestPool.mcapUsd,
      volume24h: bestPool.volume24h, source: 'GeckoTerminal pool' };
  }
  const totalReserve = tokenPools.reduce((n, x) => n + (x.reserveUsd || 0), 0) || null;
  const meta = {
    gtScore: round(num(info.gt_score), 1), coingeckoCoinId: info.coingecko_coin_id || null,
    websites: info.websites || [], twitter: info.twitter_handle || null,
    pools: tokenPools, totalReserveUsd: totalReserve,
  };
  if (!p || p.priceUsd == null) {
    return { mint, amount, priced: false, ...meta, grade: 'F',
      verdict: 'No CoinGecko/GeckoTerminal price found. Treat this payout as unpriced long-tail: verify the mint, the pool, and who would ever buy it before accepting it as payment.' };
  }
  const spotUsd = amount * p.priceUsd;
  const isMajor = mint === USDC_MINT || mint === WSOL_MINT;
  const reserveForModel = isMajor ? null : (bestPool?.reserveUsd ?? p.reserveUsd);
  const exit = isMajor
    ? { spotUsd, realizableUsd: spotUsd, haircutPct: 0 }
    : realizable(spotUsd, reserveForModel);
  const grade = isMajor ? { grade: 'A', label: 'Major asset — realizable at spot' } : payoutGrade(exit.haircutPct, reserveForModel);
  const ladder = [1, 2, 5, 10].map((h) => {
    const maxSpot = isMajor ? null : maxSpotForHaircut(reserveForModel, h);
    return { maxHaircutPct: h, maxSpotUsd: round(maxSpot, 2), maxAmount: maxSpot && p.priceUsd ? round(maxSpot / p.priceUsd, 2) : null };
  });
  const scenarios = [25, 50, 100].map((pctSell) => {
    const part = (spotUsd * pctSell) / 100;
    const r = isMajor ? { realizableUsd: part, haircutPct: 0 } : realizable(part, reserveForModel);
    return { sellPct: pctSell, spotUsd: round(part, 2), realizableUsd: round(r.realizableUsd, 2), haircutPct: round(r.haircutPct, 2) };
  });
  return {
    mint, amount, priced: true, symbol: p.symbol, name: p.name, image: p.image || info.image_url || null,
    priceUsd: p.priceUsd, spotUsd: round(spotUsd, 2), valueUsd: round(spotUsd, 2),
    realizableUsd: round(exit.realizableUsd, 2), haircutPct: round(exit.haircutPct, 2),
    reserveUsd: reserveForModel, totalReserveUsd: totalReserve, mcapUsd: p.mcapUsd,
    volume24h: p.volume24h ?? bestPool?.volume24h ?? null,
    poolSharePct: reserveForModel ? round((spotUsd / reserveForModel) * 100, 3) : null,
    volumeDays: (p.volume24h || bestPool?.volume24h) ? round(spotUsd / (p.volume24h || bestPool.volume24h), 3) : null,
    tier: classify(p.mcapUsd, mint), grade: grade.grade, gradeLabel: grade.label,
    ladder, scenarios, source: p.source, ...meta,
    model: 'Constant-product estimate on the deepest pool (reserve split ~50/50). Routing across pools and tranches over time can improve on it; concentrated liquidity can differ.',
    verdict: `${grade.label}. Spot ${fmtUsd(spotUsd)}${exit.realizableUsd != null ? `, estimated realizable ${fmtUsd(exit.realizableUsd)} (${round(exit.haircutPct, 2)}% exit cost)` : ''}.`,
    fetchedAt: new Date().toISOString(),
  };
}

// ---------- wallet lens: spot vs realizable, concentration -------------------
async function walletLens(address) {
  const [bal, sigs, slot, ...acctSets] = await Promise.all([
    rpc('getBalance', [address]),
    rpc('getSignaturesForAddress', [address, { limit: 10 }]),
    rpc('getSlot', []),
    ...TOKEN_PROGRAMS.map((programId) =>
      rpc('getTokenAccountsByOwner', [address, { programId }, { encoding: 'jsonParsed' }])
        .catch(() => ({ value: [] }))),
  ]);
  const merged = new Map();
  for (const set of acctSets) {
    for (const a of set.value || []) {
      const info = a.account.data.parsed.info;
      const amt = info.tokenAmount.uiAmount || 0;
      if (amt > 0) merged.set(info.mint, (merged.get(info.mint) || 0) + amt);
    }
  }
  const holdingsRaw = [...merged.entries()].map(([mint, amount]) => ({ mint, amount })).slice(0, 90);
  const prices = await priceMints([WSOL_MINT, ...holdingsRaw.map((h) => h.mint)]);
  const sol = bal.value / 1e9;
  const solPrice = prices.get(WSOL_MINT)?.priceUsd || 0;
  const holdings = holdingsRaw.map((h) => {
    const p = prices.get(h.mint) || {};
    const valueUsd = p.priceUsd != null ? h.amount * p.priceUsd : null;
    const isMajor = h.mint === USDC_MINT || h.mint === WSOL_MINT;
    const exit = valueUsd == null ? null
      : isMajor ? { realizableUsd: valueUsd, haircutPct: 0 }
      : realizable(valueUsd, p.reserveUsd);
    return { ...h, symbol: p.symbol || h.mint.slice(0, 6) + '…', name: p.name || 'Unknown token',
      priceUsd: p.priceUsd ?? null, valueUsd: round(valueUsd, 2),
      realizableUsd: round(exit?.realizableUsd, 2), haircutPct: round(exit?.haircutPct, 2),
      reserveUsd: p.reserveUsd ?? null, mcapUsd: p.mcapUsd ?? null,
      tier: classify(p.mcapUsd, h.mint), source: p.source || null };
  }).sort((a, b) => (b.valueUsd || 0) - (a.valueUsd || 0));
  const solUsd = sol * solPrice;
  const tokensUsd = holdings.reduce((n, h) => n + (h.valueUsd || 0), 0);
  const totalUsd = solUsd + tokensUsd;
  const realizableUsd = solUsd + holdings.reduce((n, h) => n + (h.realizableUsd ?? h.valueUsd ?? 0), 0);
  const longTailUsd = holdings.filter((h) => h.tier.includes('long-tail'))
    .reduce((n, h) => n + (h.valueUsd || 0), 0);
  const shares = totalUsd > 0
    ? [{ symbol: 'SOL', share: solUsd / totalUsd }, ...holdings.map((h) => ({ symbol: h.symbol, share: (h.valueUsd || 0) / totalUsd }))]
      .sort((a, b) => b.share - a.share)
    : [];
  const hhi = shares.reduce((n, s) => n + s.share ** 2, 0);
  const tiers = {};
  for (const h of holdings) tiers[h.tier] = (tiers[h.tier] || 0) + (h.valueUsd || 0);
  tiers.major = (tiers.major || 0) + solUsd;
  const flags = [];
  if (shares[0] && shares[0].share > 0.5) flags.push(`concentrated: ${shares[0].symbol} is ${Math.round(shares[0].share * 100)}% of value`);
  const unpricedCount = holdings.filter((h) => h.valueUsd == null).length;
  if (unpricedCount) flags.push(`${unpricedCount} unpriced token(s) — value unknown, not zero`);
  const thin = holdings.filter((h) => h.valueUsd > 0 && h.reserveUsd != null && h.reserveUsd < 25_000);
  if (thin.length) flags.push(`${thin.length} holding(s) sit in pools under $25k reserve`);
  if (totalUsd > 0 && (1 - realizableUsd / totalUsd) * 100 > 5) flags.push('full exit would cost over 5% at current pool depth');
  return {
    address, slot, sol, solPriceUsd: solPrice, solUsd: round(solUsd, 2),
    holdings, totalUsd: round(totalUsd, 2), realizableUsd: round(realizableUsd, 2),
    exitCostPct: totalUsd > 0 ? round((1 - realizableUsd / totalUsd) * 100, 2) : 0,
    longTailUsd: round(longTailUsd, 2),
    longTailSharePct: totalUsd > 0 ? round((longTailUsd / totalUsd) * 100, 1) : 0,
    unpricedCount, tiers: Object.fromEntries(Object.entries(tiers).map(([k, v]) => [k, round(v, 2)])),
    concentration: {
      top1: shares[0] ? { symbol: shares[0].symbol, sharePct: round(shares[0].share * 100, 1) } : null,
      top3SharePct: round(shares.slice(0, 3).reduce((n, s) => n + s.share, 0) * 100, 1),
      hhi: round(hhi, 3),
      label: hhi > 0.5 ? 'highly concentrated' : hhi > 0.25 ? 'concentrated' : hhi > 0.1 ? 'moderate' : 'diversified',
    },
    flags, recentTxCount: sigs.length,
    lastTxAt: sigs[0]?.blockTime ? new Date(sigs[0].blockTime * 1000).toISOString() : null,
    explorer: `https://solscan.io/account/${address}`,
    fetchedAt: new Date().toISOString(),
  };
}

// ---------- shareable report (the media part of the track) -------------------
function payoutReport(v) {
  if (!v.priced) return `Long-Tail Payout Lens: ${v.amount} of mint ${v.mint} is UNPRICED on CoinGecko/GeckoTerminal. Grade F. ${v.verdict}`;
  return [
    `Long-Tail Payout Lens — payout grade ${v.grade}`,
    `${Number(v.amount).toLocaleString('en-US')} ${v.symbol} (${v.name}, ${v.tier})`,
    `Spot value: ${fmtUsd(v.spotUsd)} at $${v.priceUsd}`,
    `Estimated realizable: ${fmtUsd(v.realizableUsd)} (${v.haircutPct}% exit cost into ${fmtUsd(v.reserveUsd)} deepest-pool reserve)`,
    `Market cap ${fmtUsd(v.mcapUsd)} · 24h volume ${fmtUsd(v.volume24h)}${v.gtScore != null ? ` · GeckoTerminal GT score ${v.gtScore}` : ''}`,
    v.verdict,
    'Data: CoinGecko API + GeckoTerminal. Model: constant-product estimate, not a quote.',
  ].join('\n');
}
function walletReport(w) {
  return [
    `Long-Tail Payout Lens — wallet X-ray`,
    `${w.address}`,
    `Spot value ${fmtUsd(w.totalUsd)} · estimated realizable ${fmtUsd(w.realizableUsd)} (${w.exitCostPct}% full-exit cost)`,
    `Long-tail share ${w.longTailSharePct}% (${fmtUsd(w.longTailUsd)}) · unpriced tokens ${w.unpricedCount}`,
    `Concentration: ${w.concentration.label} (HHI ${w.concentration.hhi}, top holding ${w.concentration.top1?.symbol} ${w.concentration.top1?.sharePct}%)`,
    w.flags.length ? `Flags: ${w.flags.join('; ')}` : 'Flags: none',
    'Data: CoinGecko API + GeckoTerminal + Solana RPC. Read-only.',
  ].join('\n');
}

// ---------- HTTP ---------------------------------------------------------------
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
  try {
    if (url.pathname === '/api/health') {
      const [health, m] = await Promise.allSettled([rpc('getHealth', []), market()]);
      return json(200, {
        ok: true, version: VERSION,
        solanaRpc: health.status === 'fulfilled' ? health.value : 'unreachable',
        solUsd: m.status === 'fulfilled' ? m.value.sol.usd : null,
        pools: m.status === 'fulfilled' ? m.value.pools.length : 0,
        stale: m.status === 'fulfilled' ? m.value.stale : true,
      });
    }
    if (url.pathname === '/api/market') return json(200, await market());
    if (url.pathname === '/api/pool') {
      const address = (url.searchParams.get('address') || '').trim();
      if (!BASE58.test(address)) return json(400, { error: 'Invalid pool address' });
      return json(200, await poolDetail(address));
    }
    if (url.pathname === '/api/wallet') {
      const address = (url.searchParams.get('address') || '').trim();
      if (!BASE58.test(address)) return json(400, { error: 'Invalid Solana address' });
      return json(200, await walletLens(address));
    }
    if (url.pathname === '/api/value') {
      const mint = (url.searchParams.get('mint') || '').trim();
      const amount = Number(url.searchParams.get('amount'));
      if (!BASE58.test(mint) || !(amount > 0) || !Number.isFinite(amount)) return json(400, { error: 'Need a valid mint and amount > 0' });
      return json(200, await valuePayout(mint, amount));
    }
    if (url.pathname === '/api/report') {
      const mint = (url.searchParams.get('mint') || '').trim();
      const address = (url.searchParams.get('address') || '').trim();
      let text;
      if (BASE58.test(mint)) text = payoutReport(await valuePayout(mint, Number(url.searchParams.get('amount')) || 1));
      else if (BASE58.test(address)) text = walletReport(await walletLens(address));
      else return json(400, { error: 'Pass mint+amount or address' });
      if (url.searchParams.get('format') === 'json') return json(200, { report: text });
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(text);
    }
    if (url.pathname === '/favicon.svg') {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      return res.end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#a3e635"/><text x="32" y="44" font-size="36" font-weight="900" text-anchor="middle" font-family="sans-serif" fill="#0a0f0d">V</text></svg>');
    }
    const html = await readFile(join(here, 'index.html'));
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(html);
  } catch (e) { json(502, { error: String(e.message || e) }); }
});
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  server.listen(PORT, () => console.log(`Long-Tail Payout Lens v${VERSION} on :${PORT}`));
}
export { server, valuePayout, walletLens, market, poolDetail, payoutReport, walletReport };
