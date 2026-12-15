// Vinonimous Long-Tail Payout Lens — CoinGecko Long Tail hackathon build (15 Dec 2026).
// New feature built during the hackathon on top of the Creator Payout Tracker:
// value ANY Solana payout — including long-tail tokens — in USD with CoinGecko
// market data + GeckoTerminal (CoinGecko onchain) liquidity, and flag payouts
// that are too big for the pool that would have to absorb them.
// Zero-dependency Node. Read-only: no keys, no signing, no custody.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const PORT = process.env.PORT || 8901;
const RPC = process.env.SOLANA_RPC || 'https://api.mainnet-beta.solana.com';
const CG = 'https://api.coingecko.com/api/v3';
const GT = 'https://api.geckoterminal.com/api/v2';
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const WSOL_MINT = 'So11111111111111111111111111111111111111112';
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const here = dirname(fileURLToPath(import.meta.url));
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const cache = new Map();
const cached = async (key, ttlMs, fn) => {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.val;
  const val = await fn();
  cache.set(key, { at: Date.now(), val });
  return val;
};
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };

async function getJson(url) {
  const r = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`${new URL(url).hostname} HTTP ${r.status}`);
  return r.json();
}
async function rpc(method, params) {
  const r = await fetch(RPC, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(15000),
  });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message || 'RPC error');
  return j.result;
}

// CoinGecko majors + GeckoTerminal trending Solana pools = the long-tail board.
async function market() {
  return cached('market', 60_000, async () => {
    const [majors, trending] = await Promise.all([
      getJson(`${CG}/simple/price?ids=solana,usd-coin&vs_currencies=usd&include_24hr_change=true&include_market_cap=true`),
      getJson(`${GT}/networks/solana/trending_pools?page=1`),
    ]);
    const pools = (trending.data || []).slice(0, 12).map((p) => {
      const a = p.attributes || {};
      const mcap = num(a.market_cap_usd) ?? num(a.fdv_usd);
      const reserve = num(a.reserve_in_usd);
      const vol24 = num(a.volume_usd?.h24);
      // Tail score: small cap + real liquidity + real volume = discoverable long tail.
      const tailScore = mcap && reserve && vol24
        ? Math.round(Math.max(0, Math.min(100,
            40 * Math.max(0, 1 - Math.log10(Math.max(mcap, 1e4) / 1e4) / 4)
            + 30 * Math.min(1, reserve / 250_000)
            + 30 * Math.min(1, vol24 / 1_000_000))))
        : null;
      return {
        pool: a.address, name: a.name,
        priceUsd: num(a.base_token_price_usd),
        change24h: num(a.price_change_percentage?.h24),
        change1h: num(a.price_change_percentage?.h1),
        reserveUsd: reserve, volume24h: vol24, mcapUsd: mcap,
        createdAt: a.pool_created_at, tailScore,
        baseMint: (p.relationships?.base_token?.data?.id || '').replace('solana_', '') || null,
        geckoterminal: `https://www.geckoterminal.com/solana/pools/${a.address}`,
      };
    });
    return {
      sol: { usd: majors.solana?.usd, change24h: majors.solana?.usd_24h_change, mcap: majors.solana?.usd_market_cap },
      usdc: { usd: majors['usd-coin']?.usd, change24h: majors['usd-coin']?.usd_24h_change },
      pools, fetchedAt: new Date().toISOString(),
      sources: ['CoinGecko API /simple/price', 'GeckoTerminal (CoinGecko onchain) /networks/solana/trending_pools'],
    };
  });
}

// Price a batch of mints via GeckoTerminal; majors fall back to CoinGecko.
async function priceMints(mints) {
  const out = new Map();
  const majors = await cached('majors', 60_000, () =>
    getJson(`${CG}/simple/price?ids=solana,usd-coin&vs_currencies=usd`));
  out.set(WSOL_MINT, { symbol: 'SOL', name: 'Solana', priceUsd: majors.solana?.usd, reserveUsd: null, mcapUsd: null, source: 'CoinGecko' });
  out.set(USDC_MINT, { symbol: 'USDC', name: 'USD Coin', priceUsd: majors['usd-coin']?.usd, reserveUsd: null, mcapUsd: null, source: 'CoinGecko' });
  const rest = [...new Set(mints.filter((m) => !out.has(m)))].slice(0, 30);
  if (rest.length) {
    try {
      const j = await getJson(`${GT}/networks/solana/tokens/multi/${rest.join(',')}`);
      for (const t of j.data || []) {
        const a = t.attributes || {};
        out.set(a.address, {
          symbol: a.symbol, name: a.name, image: a.image_url,
          priceUsd: num(a.price_usd), reserveUsd: num(a.total_reserve_in_usd),
          mcapUsd: num(a.market_cap_usd) ?? num(a.fdv_usd),
          volume24h: num(a.volume_usd?.h24), source: 'GeckoTerminal',
        });
      }
    } catch { /* unpriced mints stay unpriced — reported honestly */ }
  }
  return out;
}

const classify = (mcapUsd, mint) =>
  mint === USDC_MINT || mint === WSOL_MINT ? 'major'
  : mcapUsd == null ? 'unpriced long-tail'
  : mcapUsd >= 100_000_000 ? 'large-cap'
  : mcapUsd >= 10_000_000 ? 'mid-cap' : 'long-tail';

async function walletLens(address) {
  const [bal, tokenAccounts, sigs, slot] = await Promise.all([
    rpc('getBalance', [address]),
    rpc('getTokenAccountsByOwner', [address, { programId: TOKEN_PROGRAM }, { encoding: 'jsonParsed' }]),
    rpc('getSignaturesForAddress', [address, { limit: 10 }]),
    rpc('getSlot', []),
  ]);
  const holdingsRaw = tokenAccounts.value
    .map((a) => ({ mint: a.account.data.parsed.info.mint, amount: a.account.data.parsed.info.tokenAmount.uiAmount || 0 }))
    .filter((h) => h.amount > 0)
    .sort((x, y) => y.amount - x.amount).slice(0, 30);
  const prices = await priceMints([WSOL_MINT, ...holdingsRaw.map((h) => h.mint)]);
  const sol = bal.value / 1e9;
  const solPrice = prices.get(WSOL_MINT)?.priceUsd || 0;
  const holdings = holdingsRaw.map((h) => {
    const p = prices.get(h.mint) || {};
    const valueUsd = p.priceUsd != null ? h.amount * p.priceUsd : null;
    return { ...h, symbol: p.symbol || h.mint.slice(0, 6) + '…', name: p.name || 'Unknown token',
      priceUsd: p.priceUsd ?? null, valueUsd, reserveUsd: p.reserveUsd ?? null,
      mcapUsd: p.mcapUsd ?? null, tier: classify(p.mcapUsd, h.mint), source: p.source || null };
  }).sort((a, b) => (b.valueUsd || 0) - (a.valueUsd || 0));
  const tokensUsd = holdings.reduce((n, h) => n + (h.valueUsd || 0), 0);
  const longTailUsd = holdings.filter((h) => h.tier.includes('long-tail'))
    .reduce((n, h) => n + (h.valueUsd || 0), 0);
  const totalUsd = sol * solPrice + tokensUsd;
  return {
    address, slot, sol, solPriceUsd: solPrice, solUsd: sol * solPrice,
    holdings, totalUsd, longTailUsd,
    longTailSharePct: totalUsd > 0 ? (longTailUsd / totalUsd) * 100 : 0,
    unpricedCount: holdings.filter((h) => h.valueUsd == null).length,
    recentTxCount: sigs.length,
    explorer: `https://solscan.io/account/${address}`,
    fetchedAt: new Date().toISOString(),
  };
}

// "I just got paid X of token Y — what is it worth, and can the pool absorb it?"
async function valuePayout(mint, amount) {
  const prices = await priceMints([mint]);
  const p = prices.get(mint);
  if (!p || p.priceUsd == null) {
    return { mint, amount, priced: false,
      verdict: 'No CoinGecko/GeckoTerminal price found — treat this payout as unpriced long-tail: verify the mint and pool before accepting it as payment.' };
  }
  const valueUsd = amount * p.priceUsd;
  const poolSharePct = p.reserveUsd ? (valueUsd / p.reserveUsd) * 100 : null;
  const verdict = poolSharePct == null ? 'Priced, but pool reserve unknown — check liquidity before relying on this value.'
    : poolSharePct < 1 ? 'Healthy: payout is under 1% of pool reserve — value should be realizable.'
    : poolSharePct < 5 ? 'Caution: payout is 1–5% of pool reserve — expect slippage if you sell it all at once.'
    : 'Risky: payout exceeds 5% of pool reserve — headline USD value is unlikely to be realizable in one sale.';
  return { mint, amount, priced: true, symbol: p.symbol, name: p.name, priceUsd: p.priceUsd,
    valueUsd, reserveUsd: p.reserveUsd, mcapUsd: p.mcapUsd, tier: classify(p.mcapUsd, mint),
    poolSharePct, verdict, source: p.source };
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
  try {
    if (url.pathname === '/api/health') {
      const [health, m] = await Promise.all([rpc('getHealth', []), market()]);
      return json(200, { ok: health === 'ok', solUsd: m.sol.usd, pools: m.pools.length });
    }
    if (url.pathname === '/api/market') return json(200, await market());
    if (url.pathname === '/api/wallet') {
      const address = (url.searchParams.get('address') || '').trim();
      if (!BASE58.test(address)) return json(400, { error: 'Invalid Solana address' });
      return json(200, await walletLens(address));
    }
    if (url.pathname === '/api/value') {
      const mint = (url.searchParams.get('mint') || '').trim();
      const amount = Number(url.searchParams.get('amount'));
      if (!BASE58.test(mint) || !(amount > 0)) return json(400, { error: 'Need a valid mint and amount > 0' });
      return json(200, await valuePayout(mint, amount));
    }
    const html = await readFile(join(here, 'index.html'));
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  } catch (e) { json(502, { error: String(e.message || e) }); }
});
server.listen(PORT, () => console.log(`Long-Tail Payout Lens on :${PORT}`));
