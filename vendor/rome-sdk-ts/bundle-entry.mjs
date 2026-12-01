// Browser bundle entry for the Bull Rome DEX Solana lane.
// Re-exports only what web/app.js needs from @rome-protocol/sdk v0.7.0
// (legacy Solana lane — Phantom signs legacy transactions; it does not sign
// Solana v1 transactions on devnet yet, per the SDK's own AGENTS.md rule 6)
// plus the @solana/web3.js / @solana/spl-token pieces the lane needs.
// Built with esbuild into web/rome-sdk.bundle.js (IIFE, global `RomeSDK`).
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
export { Connection, PublicKey } from '@solana/web3.js';
export { getAssociatedTokenAddressSync } from '@solana/spl-token';
