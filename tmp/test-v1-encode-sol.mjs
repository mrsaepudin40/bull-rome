// Offline test: my app's solEncodeV1 port vs the official bridge page's
// reference solEncodeV1 — same real quote + blockhash, outputs must be
// byte-identical. Run: node tmp/test-v1-encode.mjs
import { readFileSync, writeFileSync } from 'fs';

const ALPH = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58decode(s) {
  let n = 0n;
  for (const c of s) n = n * 58n + BigInt(ALPH.indexOf(c));
  const bytes = n === 0n ? Buffer.alloc(0) : Buffer.from((n.toString(16).length % 2 ? '0' : '') + n.toString(16), 'hex');
  const pad = s.length - s.replace(/^1+/, '').length;
  return Buffer.concat([Buffer.alloc(pad), bytes]);
}
function b58encode(buf) {
  let n = 0n;
  for (const b of buf) n = n * 256n + BigInt(b);
  let out = '';
  while (n > 0n) { out = ALPH[Number(n % 58n)] + out; n /= 58n; }
  for (const b of buf) { if (b === 0) out = '1' + out; else break; }
  return out || '1';
}
class PublicKey {
  constructor(s) { this._b = b58decode(s); if (this._b.length !== 32) throw new Error('bad pubkey len ' + this._b.length); }
  toBase58() { return b58encode(this._b); }
  toBytes() { return Uint8Array.from(this._b); }
}
const web3 = { PublicKey };
globalThis.window = { RomeSDK: { PublicKey } };
globalThis.atob = (s) => Buffer.from(s, 'base64').toString('binary');
function b64ToBytes(b64) {
  const bin = globalThis.atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// Extract a function by brace-matching from its definition start.
function extractFn(src, marker) {
  const i = src.indexOf(marker);
  if (i < 0) throw new Error('marker not found: ' + marker);
  const open = src.indexOf('{', i);
  let depth = 0;
  for (let j = open; j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}') { depth--; if (depth === 0) return src.slice(i, j + 1); }
  }
  throw new Error('unbalanced braces for ' + marker);
}

const pageHtml = readFileSync('/tmp/bridge-page.html', 'utf8');
const appJs = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
const refSrc = extractFn(pageHtml, 'function solEncodeV1(web3, u, blockhash)');
const mySrc = extractFn(appJs, 'function solEncodeV1(u, blockhash)');
// The app's port references window.RomeSDK + b64ToBytes; the reference
// references web3 + atob. Both shims are in scope here.
const refFn = new Function('web3', 'b64ToBytes', refSrc + '; return solEncodeV1;')(web3, b64ToBytes);
const myFn = new Function('b64ToBytes', mySrc + '; return solEncodeV1;')(b64ToBytes);

// Live inputs: a real USDC quote + a real blockhash.
const quoteRes = await fetch('https://bridge-api.devnet.romeprotocol.xyz/v1/quote', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    asset: 'SOL', direction: 'to-rome', sourceChain: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
    romeChainId: '200010', amount: '100000000',
    sender: { solana: 'wwLM2eDzEM9gDRxWFzK1BQDRRCFD6bQCMe3yrGq7777' },
    recipient: '0xecacb6f80d96810be4ff6d51860b60fb9eb63628',
  }),
});
const quote = await quoteRes.json();
const bh = await (await fetch('https://bridge-api.devnet.romeprotocol.xyz/v1/solana/latest-blockhash')).json();
console.log('quoteId:', quote.quoteId, '| blockhash:', bh.blockhash);
const u = quote.steps[0].unsignedTx;
console.log('v1 spec:', JSON.stringify(u.v1), '| instructions:', u.instructions.length);

const refWire = refFn(web3, u, bh.blockhash);
const myWire = myFn(u, bh.blockhash);
console.log('ref len:', refWire.length, '| mine len:', myWire.length);
let diff = -1;
for (let i = 0; i < Math.max(refWire.length, myWire.length); i++) {
  if (refWire[i] !== myWire[i]) { diff = i; break; }
}
if (diff === -1 && refWire.length === myWire.length) {
  console.log('MATCH — byte-identical v1 wire ✓');
} else {
  console.log('MISMATCH at byte', diff, 'ref=', refWire[diff], 'mine=', myWire[diff]);
  process.exit(1);
}
// Structure sanity checks on the wire.
console.log('header bytes:', [...myWire.slice(0, 8)].join(','));
console.log('version byte 0x81:', myWire[0] === 0x81, '| signers:', myWire[1]);
console.log('last 64 bytes all zero (signature slot):', myWire.slice(-64).every((b) => b === 0));
// Fee (8B LE) + CU limit (u32) + data size (u32) sit right after the
// account table: header 8 + blockhash 32 + 2 count bytes + accounts*32.
// Find them by scanning for the known values.
const feeLE = Buffer.from(myWire).indexOf(Buffer.from([1, 0, 0, 0, 0, 0, 0, 0]));
console.log('priority fee 1 (8B LE) at offset:', feeLE);
const cuLE = Buffer.from([0x40, 0x0d, 0x03, 0x00]); // 200000
console.log('computeUnitLimit 200000 at offset:', Buffer.from(myWire).indexOf(cuLE));
const dsLE = Buffer.from([0x00, 0x00, 0x00, 0x04]); // 67108864
console.log('loadedAccountsDataSize 67108864 at offset:', Buffer.from(myWire).indexOf(dsLE));
writeFileSync('/tmp/v1-wire-test.bin', Buffer.from(myWire));
console.log('wire saved to /tmp/v1-wire-test.bin');
