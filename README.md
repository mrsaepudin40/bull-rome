# Bull Rome

A trading app on [Rome](https://rome.builders) Hadrian testnet (Chain ID 200010) that
lets EVM and Solana wallet users trade from one place.

Bull Rome is a builder app for the Rome [Arena](https://arena.mainnet.romeprotocol.xyz/)
program. Testnet only — no real money, no mainnet.

## Contracts (Hadrian testnet)

| Contract | Address | What it does |
| --- | --- | --- |
| HelloRome | `0xA2d1ef9180812ef1f8E848EF1e02f1FDBcfDAE79` | Greeting counter — first deploy, proves the Rome stack works |
| BullVault | `0x0Be720a04546fb4A94b3dA7e8B5dAc9FB05115af` | Deposit/withdraw test USDC vault, tracks trader balances |
| BullBoard | `0x0255209Dc9EA7f652DFB105811DfD5DA4b69d839` | Price board — post and read quotes like `ROME/USDC` |

Full deployment records (tx hashes, blocks, gas used): [`deployments.json`](deployments.json).
Explorer: https://via-hadrian.testnet.romeprotocol.xyz/

## How it works

- **HelloRome** — `greet()` stores a message and counts every greet.
- **BullVault** — `deposit()` (payable in test USDC, the Hadrian gas token),
  `withdraw(amount)`, `balanceOf(user)`, `totalDeposited`.
- **BullBoard** — `postQuote(symbol, price)` with 6 decimals
  (e.g. `1000000` = 1.00), `priceOf(symbol)`, `getQuote(symbol)`, `quoteCount`.

## Develop

```bash
npm install
node compile.mjs                    # compiles contracts/*.sol -> build/*.json
node scripts/verify.mjs             # read-only on-chain check of all 3 contracts
node scripts/deploy-contract.mjs BullVault   # deploy one contract (+ smoke test)
```

Deploy/bridge scripts read the deployer seed from `~/.rome-builder/key`
(mode 600, local only, **never committed**). They only ever touch the
Hadrian testnet — no mainnet, no real funds.

## Funding (testnet)

Gas on Hadrian is test USDC. Fund it via the
[Circle faucet](https://faucet.circle.com/) (20 test USDC per claim on Sepolia)
then bridge with `scripts/bridge.mjs` (Circle CCTP via the Rome Bridge API).
See `scripts/bridge.mjs` for the flow.

## Links

- Arena: https://arena.mainnet.romeprotocol.xyz/
- Rome docs: https://docs.rome.builders/
- Rome on X: https://x.com/RomeProtocol
- Builder: https://github.com/mrsaepudin40

## Disclaimer

Testnet experiment. Laurels in the Arena program are records of activity —
not money, not tokens, and they give no right to any token, payment or grant.
