// Dry-run for the USDC (Solana devnet) -> Hadrian bridge flow.
// NO signing, NO funds moved. Proves, with a REAL live quote (via the
// same-origin proxy the browser uses):
//  1. the USDC quote shape: route usdc-solana-to-rome, landsAs "gas",
//     step 1 = solana-spl-transfer with EXACTLY 2 instructions (ATA
//     create-idempotent + TransferChecked of the full amount, 6dp), and
//     step 2 = claim-as-gas (user-signed EVM tx, NOT auto-submitted —
//     for pool seeding the wUSDC must be KEPT, not claimed to gas),
//  2. the 2 instructions build into a valid legacy Transaction using the
//     REBUILT web/rome-sdk.bundle.js exports, and serialize unsigned,
//  3. the bridge ATA + wallet ATA derived via getAssociatedTokenAddressSync
//     match the quote's keys.
// Run: node tmp/test-usdc-bridge-dryrun.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import { TextEncoder, TextDecoder } from 'node:util';

const SENDER = 'wwLM2eDzEM9gDRxWFzK1BQDRRCFD6bQCMe3yrGq7777'; // sol7777
const RECIPIENT = '0xb8dce4df4d857286dcf04a80c86b1a5e20c51219'; // deployer
const AMOUNT6 = 1000000; // 1 USDC, 6dp
const PROXY = 'https://apps.bullrome.workers.dev/api/bridge';
const USDC_MINT = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
const BRIDGE_OWNER = '5N3TkQN4jdXECVpH9mP6rbvp3za44VJc1fg3czwgzVJZ';
const ATA_PROG = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const TOKEN_PROG = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const SYS_PROG = '11111111111111111111111111111111';
const HELPER = '0xff00000000000000000000000000000000000009';

// --- load the rebuilt browser bundle in a vm sandbox (browser-like globals)
const sandbox = { console, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, fetch };
sandbox.window = sandbox; sandbox.self = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync('/home/hatch/workspace/bull-rome/web/rome-sdk.bundle.js', 'utf8'), sandbox);
const R = sandbox.RomeSDK;
console.log('bundle exports: Transaction=' + typeof R.Transaction + ' TransactionInstruction=' + typeof R.TransactionInstruction + ' PublicKey=' + typeof R.PublicKey + ' getAssociatedTokenAddressSync=' + typeof R.getAssociatedTokenAddressSync);

// --- real quote via the live same-origin proxy (the exact path the browser uses)
const qres = await fetch(PROXY + '/quote', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    asset: 'USDC', direction: 'to-rome',
    sourceChain: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
    romeChainId: '200010', amount: String(AMOUNT6),
    sender: { solana: SENDER }, recipient: RECIPIENT,
  }),
});
if (!qres.ok) throw new Error('proxy quote HTTP ' + qres.status);
const quote = await qres.json();
console.log('quoteId:', quote.quoteId, '| route:', quote.route, '| landsAs:', quote.landsAs, '| amountIn:', quote.amountIn, '| amountOut:', quote.amountOut, '| etaSeconds:', quote.etaSeconds, '| fee:', JSON.stringify(quote.fee));
console.log('signatureRequests:', JSON.stringify(quote.signatureRequests));
if (!quote.quoteId) throw new Error('no quoteId');
if (quote.route !== 'usdc-solana-to-rome') throw new Error('unexpected route');
if (quote.landsAs !== 'gas') throw new Error('unexpected landsAs (expected gas)');
if (quote.amountIn !== String(AMOUNT6) || quote.amountOut !== String(AMOUNT6)) throw new Error('amount mismatch');
if (quote.sender.solana !== SENDER || quote.recipient.toLowerCase() !== RECIPIENT.toLowerCase()) throw new Error('sender/recipient mismatch');

// --- step 1 validation (mirrors web/app.js bridgeUsdcSol())
const step = (quote.steps || [])[0];
if (!step || step.kind !== 'solana-spl-transfer' || !step.unsignedTx || step.unsignedTx.kind !== 'solana-instructions') {
  throw new Error('unexpected quote step shape: ' + JSON.stringify(quote.steps).slice(0, 300));
}
const ixs = step.unsignedTx.instructions;
console.log('step1 instructions:', ixs.length, '| feePayer:', step.unsignedTx.feePayer);
if (ixs.length !== 2) throw new Error('expected 2 instructions, got ' + ixs.length);
if (step.unsignedTx.feePayer !== SENDER) throw new Error('feePayer mismatch');

// --- derive the ATAs and compare with the quote's keys
const mintPk = new R.PublicKey(USDC_MINT);
const walletPk = new R.PublicKey(SENDER);
const ownerPk = new R.PublicKey(BRIDGE_OWNER);
const walletAta = R.getAssociatedTokenAddressSync(mintPk, walletPk).toBase58();
let bridgeAta = null;
for (const allowOff of [false, true]) {
  try {
    const cand = R.getAssociatedTokenAddressSync(mintPk, ownerPk, allowOff).toBase58();
    console.log('derived bridge ATA (allowOwnerOffCurve=' + allowOff + '):', cand);
    if (cand === ixs[0].keys[1].pubkey) { bridgeAta = cand; console.log('bridge ATA derivation matches quote (allowOwnerOffCurve=' + allowOff + ')'); break; }
  } catch (e) { console.log('derive with allowOwnerOffCurve=' + allowOff + ' threw:', e.message.slice(0, 80)); }
}
console.log('derived wallet ATA:', walletAta, '| quote ix1 keys[0]:', ixs[1].keys[0].pubkey);
if (walletAta !== ixs[1].keys[0].pubkey) throw new Error('wallet ATA mismatch');
if (!bridgeAta) throw new Error('bridge ATA derivation did not match the quote');
if (ixs[0].keys[1].pubkey !== ixs[1].keys[2].pubkey) throw new Error('ix0 created ATA != ix1 destination ATA');

// ix0: Associated Token Program, create-idempotent (data [1])
if (ixs[0].programId !== ATA_PROG) throw new Error('ix0 program mismatch: ' + ixs[0].programId);
const ix0data = Buffer.from(ixs[0].data, 'base64');
console.log('ix0 ATA create: data=' + ix0data.toString('hex') + ' keys=' + ixs[0].keys.map((k) => k.pubkey).join(','));
if (ix0data.length !== 1 || ix0data[0] !== 1) throw new Error('ix0 data is not create-idempotent');
if (ixs[0].keys[0].pubkey !== SENDER || ixs[0].keys[2].pubkey !== BRIDGE_OWNER || ixs[0].keys[3].pubkey !== USDC_MINT) throw new Error('ix0 keys mismatch');
if (ixs[0].keys[4].pubkey !== SYS_PROG || ixs[0].keys[5].pubkey !== TOKEN_PROG) throw new Error('ix0 program keys mismatch');

// ix1: Token program TransferChecked, full amount, 6dp
if (ixs[1].programId !== TOKEN_PROG) throw new Error('ix1 program mismatch: ' + ixs[1].programId);
const tcData = Buffer.from(ixs[1].data, 'base64');
const leU64 = (buf, off) => buf.readBigUInt64LE(off);
console.log('ix1 TransferChecked: len', tcData.length, 'disc', tcData[0], 'amount', leU64(tcData, 1).toString(), 'decimals', tcData[9]);
if (tcData.length !== 10 || tcData[0] !== 12 || leU64(tcData, 1) !== BigInt(AMOUNT6) || tcData[9] !== 6) throw new Error('ix1 amount/decimals check failed');
if (ixs[1].keys[1].pubkey !== USDC_MINT || ixs[1].keys[2].pubkey !== bridgeAta || ixs[1].keys[3].pubkey !== SENDER) throw new Error('ix1 keys mismatch');
if (!ixs[1].keys[3].isSigner) throw new Error('ix1 authority is not a signer');

// --- step 2: claim-as-gas (informational only — NEVER auto-submitted by the app)
const claim = (quote.steps || [])[1];
if (!claim || claim.kind !== 'claim-as-gas' || claim.userSigns !== true) throw new Error('unexpected step 2 shape: ' + JSON.stringify(claim).slice(0, 300));
const ct = (claim.unsignedTxs || [])[0];
console.log('step2 claim-as-gas: to=' + ct.to + ' value=' + ct.value + ' estGas=' + ct.estimatedGas + ' data=' + ct.data.slice(0, 40) + '...');
console.log('step2 description:', ct.description);
if (ct.to.toLowerCase() !== HELPER.toLowerCase()) throw new Error('claim to-address mismatch');
if (!ct.data.startsWith('0x4479b709')) throw new Error('claim selector mismatch (expected deposit_from_ata 0x4479b709)');
if (ct.value !== '0') throw new Error('claim value should be 0');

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
if (msg.instructions.length !== 2) throw new Error('compiled instruction count mismatch');
console.log('USDC BRIDGE DRY-RUN OK — quote shape + validation + tx build all pass. No signing, no funds moved.');
