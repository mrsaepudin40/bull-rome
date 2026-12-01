# Rome Bridge — supported routes (researched 2026-12-02 ~00:01 WIB)

Source: live Rome Bridge API `https://bridge-api.devnet.romeprotocol.xyz`
endpoints `/v1/routes`, `/v1/chains`, `/v1/tokens` (all read-only GETs).
This is the **devnet/testnet** bridge API. Mainnet Rubicon is NOT in it.

## Rome chains live in this API

| Chain | Chain ID | Status | Token wrappers listed |
| --- | --- | --- | --- |
| Rome Hadrian | 200010 | live | 93 |
| Rome Martius | 121214 | live | 13 |

No Ostia (32452) and no Rubicon (7531) here. No direct Hadrian ↔ Martius route —
every route is external chain ↔ one Rome chain.

## Hadrian (200010) routes — all `active`, both directions unless noted

### USDC via CCTP v2 (decimals 6, min 1 unit = 0.000001 USDC, max 100,000 USDC)
| Source chain | to-rome ETA standard / fast | from-rome ETA |
| --- | --- | --- |
| Sepolia (11155111) | ~1144s (~19 min) / 24s | ~17s (standard only) |
| Monad Testnet (10143) | 9s / 9s | ~17s |
| Polygon Amoy (80002) | 12s / 12s | ~17s |
| Arbitrum Sepolia (421614) | ~1144s / 10s | ~17s |
| Base Sepolia (84532) | ~1144s / 10s | ~17s |
| Avalanche Fuji (43113) | 12s / 12s | ~17s |
| OP Sepolia (11155420) | ~1144s / 10s | ~17s |

Fast transfers charge a Circle fast-transfer fee (paid in USDC to Circle).
`to-rome` = external → Hadrian, `from-rome` = Hadrian → external.

### ETH via Wormhole (decimals 18)
- Sepolia ↔ Hadrian, both directions, ETA ~900s (~15 min).

### SOL via Solana rail (decimals 9)
- Solana devnet (`solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1`) ↔ Hadrian, both
  directions, ETA ~2–3s.

### USDC via Solana rail (decimals 6)
- Solana devnet ↔ Hadrian, both directions, ETA ~2–3s.

## Martius (121214) routes — same shape, minus OP Sepolia for USDC/CCTP
- USDC/CCTP: Sepolia, Monad, Amoy, Arbitrum Sepolia, Base Sepolia, Avalanche Fuji
- ETH/Wormhole: Sepolia
- SOL + USDC via Solana rail: Solana devnet
- All both directions, same ETAs as Hadrian.

## Tokens already wrapped on Hadrian (93 total, `/v1/tokens?chainId=200010`)
Natural pool candidates for a multi-token DEX (each is an SPL mint + EVM wrapper
address on Hadrian): wETH, wBTC, wSOL, wUSDC, wJUP, wBONK, wJitoSOL, wmSOL,
DAI, USDT, AAVE, LINK, EURS, SGS2, WBTC, tROME, msol, nSol, rUSDC, plus
`ro*` variants (roETH, roDAI, roUSDT, roWBTC, roAAVE, roEURS, roSGS2) and
 assorted test tokens (MyTOK, RomeT, ROP, GATE, SPLTEST, ...).
Martius has 13: tROME, wETH, wSOL, wUSDC, wBONK, wBTC, wJTO, wJUP, wJitoSOL,
wmSOL, SPLTEST, SPLTESTv5, SPLTESTv6.

## What a multi-chain Bull Rome DEX still needs (our side)
1. **Pools per pair per chain** — one BullPool deployment + seed liquidity for
   each token pair on each chain (Hadrian first; Martius needs its own deploys).
2. **Bridge tab per route** — the current Bridge tab only does Sepolia → Hadrian
   USDC/CCTP. Each route needs its rail flow: CCTP (approve+burn+EIP712+POST
   /v1/transfers), Wormhole (different flow), Solana rail (different flow).
3. **Cross-chain swap routing** — swap on source chain → bridge → swap on
   destination chain, with quotes from `/v1/quote` + pool quotes on both ends.
4. **Chain/token selector UI** — the frontend currently hardcodes Hadrian +
   USDC/BULL.
5. **Mainnet is a separate decision** — Rubicon (7531, real USDC) is not in
   this API and needs Bos's separate order.
