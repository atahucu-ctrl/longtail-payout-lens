# Vinonimous — Long-Tail Payout Lens

**CoinGecko × Superteam "Long Tail" hackathon — Analytics, Data & Media track.**

**Live demo:** https://atahucu-ctrl.github.io/longtail-payout-lens/ (static snapshot demo on GitHub Pages; run locally for live data)
(Cloudflare quick tunnel to our VPS; if the URL rotates, the current one is in
`/root/longtail-coingecko/tunnel.log` on the VPS. A watchdog keeps it up.)

![Today's long-tail story + board](screenshots/home.png)

## The problem

Creators increasingly get paid in long-tail Solana tokens, not just SOL and
USDC. A headline amount like "100,000 tokens" tells a creator nothing: what
is it worth in USD, what would it **actually realize** if sold into its pool,
and how risky is it to hold? Most dashboards show the spot number and stop.
Spot is not cash — in a thin pool, the exit can cost 17%, 50%, or everything.

**Long-Tail Payout Lens grades any payout A–F** and shows the exit math.

## What it does

1. **Today's long-tail story** — an auto-written, fully checkable insight
   brief generated live from CoinGecko + GeckoTerminal data: liquidity
   concentration across trending pools, how many pools are too thin to exit,
   median turnover, and a newborn-pool survival proxy (share of the newest
   pools launched under $5k reserve / under $1k daily volume). Every sentence
   is arithmetic on the numbers on the same page. Plus SOL 7-day chart,
   global market cap, SOL dominance, and CoinGecko trending coins.
2. **Long-tail board** — 20 trending Solana pools with an explainable
   **tail score** (small cap + real liquidity + real activity) and a
   **risk score** (thin reserve, market cap far above reserve, volatility,
   young pool, sell pressure), risk flags, a log-scale market-cap-vs-reserve
   scatter (bottom-right = danger zone), sorting, filtering, and CSV export.
   Click any pool for its 24h hourly OHLCV chart, volatility, max drawdown,
   unique traders, buy pressure, and full score breakdown.
3. **Payout grader** — paste any mint + amount: spot USD value, **estimated
   realizable value** from a constant-product exit model on the deepest pool,
   an A–F grade, an exit-cost curve, sell scenarios (25/50/100%), and a
   negotiation ladder — the maximum amount you could accept while keeping
   exit cost under 1/2/5/10%. GeckoTerminal GT score and all listed pools
   included. Unpriced tokens grade F and are reported as unpriced, never
   guessed. One click copies a shareable text report or a deep link to the
   grade.
4. **Wallet X-ray** — paste any Solana wallet: every SPL **and Token-2022**
   holding priced, spot vs realizable totals, full-exit cost, long-tail
   share, tier donut, concentration (HHI, top holding), and risk flags.
   Read-only: no keys, no signing, no custody.

![Payout grader](screenshots/payout.png)
![Wallet X-ray](screenshots/wallet.png)

## Verified live examples (15 Dec 2026)

- `GET /api/health` on the public demo →
  `{"ok":true,"version":"2.0.0","solanaRpc":"ok","pools":20,"stale":false}`
- **100,000 TWO** (TwoStrangers, long-tail): spot **$419.17**, estimated
  realizable **$417.91** (0.3% exit cost), **grade A**, GT score 86. Accept up
  to ~334,646 TWO and still exit under 1% cost; up to ~1.74M under 5%.
- Demo wallet X-ray: spot **$1,116.02**, realizable **$1,113.31** (0.24%
  full-exit cost), 26.2% long-tail, HHI 0.552 (highly concentrated — SOL is
  74% of value), 8 holdings sitting in pools under $25k reserve.
- The day's story at capture time: top 3 of 20 trending pools held 73.1% of
  their combined $8.32M reserve (median pool: $141k); 30% of trending pools
  had under $50k reserve; 90% of the 20 newest pools launched under $5k.

## How CoinGecko API is used

CoinGecko data is the product, not a decoration:

- **CoinGecko API** `/simple/price` (SOL/USDC price, 24h change, market cap),
  `/global` (total market cap, BTC/SOL dominance, active coins),
  `/coins/solana/market_chart` (7-day SOL chart), `/search/trending`.
- **GeckoTerminal (CoinGecko's onchain API)** `/networks/solana/trending_pools`
  and `/new_pools` (the board + survival stats), `/pools/{pool}/ohlcv/hour`
  (24h charts, volatility, drawdown), `/tokens/multi/{mints}` (batch pricing
  of arbitrary long-tail mints and wallet holdings), `/tokens/{mint}/pools`
  (deepest-pool exit model), `/tokens/{mint}/info` (GT score, CoinGecko coin
  id, links).
- Optional `COINGECKO_API_KEY` raises rate limits (see `.env.example`); the
  app runs with zero config on public endpoints. GeckoTerminal calls are
  serialized, spaced, cached, and retried on 429; if upstream rate-limits
  anyway, the last good snapshot is served **labeled as stale** — numbers are
  never fabricated. Data is attributed on the page footer and in API payloads.

## How Solana is used

- Solana mainnet JSON-RPC: SOL balance, SPL + Token-2022 token accounts by
  owner, recent signatures, current slot — the wallet X-ray is real onchain
  state, read-only.
- All pool/reserve/OHLCV data is Solana DEX data via GeckoTerminal; every
  pool links out to GeckoTerminal, every wallet to Solscan.
- The use case is Solana-native: creator payouts in Solana long-tail tokens.

## Methodology (so the insight can be checked)

- **Realizable value:** constant-product model on the deepest pool.
  `reserve_in_usd` is the whole pool; a balanced pool holds ~half in the base
  token, so selling spot value `x` realizes `(reserve/2 · x) / (reserve/2 + x)`.
  An estimate, not a quote — routing across pools and tranches over time can
  beat it; concentrated-liquidity pools can differ. The UI says this wherever
  the number appears.
- **Tail score** = 40% small market cap + 30% liquidity depth + 30% activity
  (log-scaled). **Risk score** adds points for thin reserve, market-cap/
  reserve ratio, short-window volatility, young pools, sell pressure. All
  components are shown per pool.
- **Grades:** A = <1% exit cost in a deep pool; B = <2%; C = <5%; D = <15%;
  F = ≥15% or unpriced.
- Pure analytics core is unit-tested: `node --test test.mjs` (7 tests).

## What was built during the hackathon (from 1 Dec 2026)

The base project is the Vinonimous Creator Payout Tracker (live SOL + USDC
balance and per-transaction deltas for a creator wallet), built for the
Superteam Vietnam Winter Challenge. **Everything in this repo is the new,
separate Long Tail feature built during the hackathon (15 Dec 2026):** all
CoinGecko/GeckoTerminal integration, the insight brief, board + scores +
scatter, pool OHLCV detail, the payout grader with exit model and ladder,
the wallet X-ray with realizable totals and concentration, shareable
reports, stale-snapshot fallback, and tests. Zero dependencies — one Node
server file, one HTML file.

## Run it

```bash
node server.js            # PORT env optional, default 8901
# open http://localhost:8901
node --test test.mjs      # analytics-core unit tests
```

No install step, no API key required. Optional config in `.env.example`
(`PORT`, `COINGECKO_API_KEY`, `SOLANA_RPC`) — never commit a real key.

API: `GET /api/health` · `GET /api/market` · `GET /api/pool?address=…` ·
`GET /api/value?mint=…&amount=…` · `GET /api/wallet?address=…` ·
`GET /api/report?mint=…&amount=…` (shareable text; `format=json` optional)

Try it: `/?mint=7jHGjfwer6d7eMjvPuHJdxpRxsQk7TDZ7BxVyHEFpump&amount=100000`
or click **Try demo wallet** (an active public wallet, example only).

## Honest limits

- Exit model is constant-product on the deepest pool; it does not simulate
  Jupiter routing, MEV, or concentrated-liquidity ranges.
- GeckoTerminal free-tier rate limits apply; caching + stale-labeled
  snapshot keep the demo honest under load.
- Demo URL is a Cloudflare quick tunnel (rotates if the tunnel restarts;
  watchdog restarts it, current URL in the VPS tunnel log).
- Not financial advice. Prices are live at fetch time.

## Builder

Vmousjr (Vinonimous) — solo. Runs an automated film-clip pipeline posting
3×/day; this is the payout-analytics component of that pipeline.
X: [@Museiaf8](https://x.com/Museiaf8).
