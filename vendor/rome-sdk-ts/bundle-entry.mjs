// Browser bundle entry for the Bull Rome DEX Solana lane.
// Re-exports only what web/app.js needs from @rome-protocol/sdk v0.7.0
// (legacy Solana lane — Phantom signs legacy transactions; it does not sign
// Solana v1 transactions on devnet yet, per the SDK's own AGENTS.md rule 6)
// plus the @solana/web3.js / @solana/spl-token pieces the lane needs.
// Built with esbuild into web/rome-sdk.bundle.js (IIFE, global `RomeSDK`).
//
// NOTE (2 Dec 2026, Buffer fix): @solana/web3.js and the SDK use the Node
// `Buffer` global, which does not exist in browsers — the first live Solana
// swap failed with "Buffer is not defined". The `buffer` package (already a
// transitive dep in vendor node_modules) is imported first and installed on
// globalThis before anything else in the bundle runs.
import { Buffer } from 'buffer';
if (typeof globalThis.Buffer === 'undefined') globalThis.Buffer = Buffer;
export {
  submitRomeTxSolanaLane,
  syntheticAddress,
  buildFundLeg,
  submitSolanaInstructions,
  buildSweepLeg,
  isSyntheticProvisioned,
  provisionSynthetic,
  sizeSolanaLaneFee,
  deriveAuthorityPda,
} from './dist/index.js';
export { Connection, PublicKey, Transaction, TransactionInstruction } from '@solana/web3.js';
export { getAssociatedTokenAddressSync } from '@solana/spl-token';
