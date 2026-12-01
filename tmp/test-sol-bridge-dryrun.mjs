// Dry-run for the SOL -> Hadrian bridge flow (Phase 1).
// NO signing, NO funds moved. Proves, with a REAL live quote:
//  1. the quote shape matches what web/app.js bridgeSol() expects
//     (5 instructions, known programs, feePayer, ix1/ix4 carry the amount),
//  2. the 5 instructions build into a valid legacy Transaction using the
//     REBUILT web/rome-sdk.bundle.js exports (Transaction +
//     TransactionInstruction), and serialize unsigned.
// Run: node tmp/test-sol-bridge-dryrun.mjs
import { requestQuote } from '/home/hatch/workspace/bull-rome/vendor/rome-sdk-ts/dist/bridge.js';
import fs from 'node:fs';
import vm from 'node:vm';
import { TextEncoder, TextDecoder } from 'node:util';

const SENDER = 'wwLM2eDzEM9gDRxWFzK1BQDRRCFD6bQCMe3yrGq7777'; // sol7777
const RECIPIENT = '0xb8dce4df4d857286dcf04a80c86b1a5e20c51219'; // deployer
const LAMPORTS = 20000000; // 0.02 SOL
const BASE = 'https://bridge-api.devnet.romeprotocol.xyz';

// --- load the rebuilt browser bundle in a vm sandbox (browser-like globals)
const sandbox = { console, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, fetch };
sandbox.window = sandbox; sandbox.self = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync('/home/hatch/workspace/bull-rome/web/rome-sdk.bundle.js', 'utf8'), sandbox);
const R = sandbox.RomeSDK;
console.log('bundle exports: Transaction=' + typeof R.Transaction + ' TransactionInstruction=' + typeof R.TransactionInstruction + ' PublicKey=' + typeof R.PublicKey);

// --- real quote
const quote = await requestQuote({
  asset: 'SOL', direction: 'to-rome',
  sourceChain: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
  romeChainId: '200010', amount: String(LAMPORTS),
  sender: { solana: SENDER }, recipient: RECIPIENT,
}, { base: BASE });
console.log('quoteId:', quote.quoteId, '| route:', quote.route, '| amountIn:', quote.amountIn, '| amountOut:', quote.amountOut, '| etaSeconds:', quote.etaSeconds, '| landsAs:', quote.landsAs);
console.log('signatureRequests:', JSON.stringify(quote.signatureRequests));

// --- same validation as web/app.js bridgeSol()
const step = (quote.steps || [])[0];
if (!step || step.kind !== 'solana-wsol-transfer' || !step.unsignedTx || step.unsignedTx.kind !== 'solana-instructions') {
  throw new Error('unexpected quote step shape');
}
const ixs = step.unsignedTx.instructions;
console.log('instructions:', ixs.length, '| feePayer:', step.unsignedTx.feePayer, '| recentBlockhashPlaceholder:', step.unsignedTx.recentBlockhashPlaceholder);
if (ixs.length !== 5) throw new Error('expected 5 instructions');
if (step.unsignedTx.feePayer !== SENDER) throw new Error('feePayer mismatch');
const EXPECTED_PROGRAMS = [
  'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
  '11111111111111111111111111111111',
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
];
for (let v = 0; v < 5; v++) {
  if (ixs[v].programId !== EXPECTED_PROGRAMS[v]) throw new Error('ix ' + v + ' program mismatch: ' + ixs[v].programId);
}
const leU64 = (buf, off) => buf.readBigUInt64LE(off);
const sysData = Buffer.from(ixs[1].data, 'base64');
const tcData = Buffer.from(ixs[4].data, 'base64');
console.log('ix1 System transfer: len', sysData.length, 'disc', sysData[0], 'amount', leU64(sysData, 4).toString());
console.log('ix2 SyncNative: data', Buffer.from(ixs[2].data, 'base64').toString('hex'));
console.log('ix4 TransferChecked: len', tcData.length, 'disc', tcData[0], 'amount', leU64(tcData, 1).toString(), 'decimals', tcData[9]);
if (sysData.length !== 12 || sysData[0] !== 2 || leU64(sysData, 4) !== BigInt(LAMPORTS)) throw new Error('ix1 amount check failed');
if (tcData.length !== 10 || tcData[0] !== 12 || leU64(tcData, 1) !== BigInt(LAMPORTS) || tcData[9] !== 9) throw new Error('ix4 amount check failed');

// --- build the Transaction EXACTLY as app.js does, then serialize unsigned
const tx = new R.Transaction();
tx.feePayer = new R.PublicKey(SENDER);
ixs.forEach((ix) => {
  tx.add(new R.TransactionInstruction({
    programId: new R.PublicKey(ix.programId),
    keys: ix.keys.map((k) => ({ pubkey: new R.PublicKey(k.pubkey), isSigner: !!k.isSigner, isWritable: !!k.isWritable })),
    data: Buffer.from(ix.data, 'base64'),
  }));
});
tx.recentBlockhash = '11111111111111111111111111111111'; // dummy 32-byte blockhash, serialization only
const serialized = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
const msg = tx.compileMessage();
console.log('compiled message: instructions=' + msg.instructions.length + ' accounts=' + msg.accountKeys.length + ' serializedBytes=' + serialized.length);
msg.instructions.forEach((ci, i) => {
  console.log('  compiled ix[' + i + '] program=' + msg.accountKeys[ci.programIdIndex].toBase58() + ' data=' + Buffer.from(ci.data).toString('hex'));
});
console.log('DRY-RUN OK: 5-instruction legacy Transaction builds + serializes from the real quote, no signing performed.');
