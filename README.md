# Vinonimous — Long-Tail Payout Lens

**CoinGecko × Superteam "Long Tail" hackathon entry — Analytics, Data & Media track.**
Live demo: https://synthesis-sorry-owns-agents.trycloudflare.com
(quick-tunnel URL; if it rotates, the current one is in `/root/longtail-coingecko/tunnel.log` on the VPS)

## What it is

Creators increasingly get paid in long-tail Solana tokens, not just SOL and USDC.
A headline amount like "100,000 tokens" tells a creator nothing: what is it worth
in USD, how deep is the pool, and can that value actually be realized?

Long-Tail Payout Lens answers that in one page:

1. **Long-tail board** — trending Solana pools from GeckoTerminal (CoinGecko's
   onchain API) with price, 24h change, liquidity reserve, market cap, and a
   **tail score** that rewards small market cap with real liquidity and volume
   (discoverable long-tail, not dead pools). SOL/USDC majors come from the
   CoinGecko API `/simple/price`.
2. **Payout valuation** — paste any token mint + amount: USD value, tier
   (major / large / mid / long-tail / unpriced), market cap, pool reserve, and
   the payout as a **percentage of pool reserve** with a plain-English verdict
   (healthy <1%, caution 1–5%, risky >5%). Unpriced tokens are reported as
   unpriced — never guessed.
3. **Wallet lens** — paste any Solana wallet: every SPL holding priced via
   GeckoTerminal `tokens/multi`, total USD value, long-tail value and share,
   and a count of unpriced tokens. Read-only: no keys, no signing, no custody.

## What's new for the hackathon

The base project is the Vinonimous Creator Payout Tracker (live SOL + USDC
balance and per-transaction deltas for a creator wallet), built for the
Superteam Vietnam Winter Challenge. **The Long-Tail Payout Lens is a new,
separate feature built during the Long Tail hackathon (15 Dec 2026)**: all
CoinGecko/GeckoTerminal integration, the trending long-tail board with tail
score, arbitrary-mint payout valuation with pool-absorption verdicts, and
full-portfolio pricing with long-tail share are new code in this repo
(`server.js` + `index.html`, zero dependencies).

## Data sources

- CoinGecko API — `/simple/price` (SOL, USDC: price, 24h change, market cap)
- GeckoTerminal API (CoinGecko onchain) — `/networks/solana/trending_pools`,
  `/networks/solana/tokens/multi/{mints}` (long-tail price, reserve, mcap, volume)
- Solana mainnet JSON-RPC — balances, token accounts, slot

Free/public endpoints, no API key required; responses cached 60s server-side.

## Run it

```bash
node server.js          # PORT env optional, default 8901
# open http://localhost:8901
```

API: `GET /api/health` · `GET /api/market` · `GET /api/wallet?address=…` ·
`GET /api/value?mint=…&amount=…`

## Verified live (15 Dec 2026)

- `/api/health` → `{"ok":true,"solUsd":55.06,"pools":12}` on the public demo.
- Payout valuation example: 100,000 TWO (TwoStrangers, long-tail) ≈ $445.01 at
  $0.00445, pool reserve ≈ $106,991, payout = 0.42% of reserve → "Healthy".
- Wallet lens prices every SPL holding and reports unpriced tokens honestly.

## Builder

Vmousjr (Vinonimous) — solo. Automated film-clip pipeline posting 3×/day;
this is the payout-analytics component of that pipeline. X: @Museiaf8.
