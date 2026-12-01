// Bridge 5 test USDC Sepolia -> Hadrian gas via Rome Bridge API (CCTP).
// Steps: approve + depositForBurn on Sepolia, sign EIP712 SettleAuthorization, POST /v1/transfers, poll to completion.
// Reads seed from ~/.rome-builder/key (600), never prints it. Testnet only.
import { ethers } from 'ethers';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SEPOLIA_RPC = 'https://ethereum-sepolia-rpc.publicnode.com';
const BRIDGE_API = 'https://bridge-api.devnet.romeprotocol.xyz';
const AMOUNT = process.env.BRIDGE_AMOUNT || '5000000'; // USDC base units (6 decimals)
const ADDR = '0xb8dce4df4d857286dcf04a80c86b1a5e20c51219';

const seed = fs.readFileSync(path.join(os.homedir(), '.rome-builder', 'key'), 'utf8').trim();
const wallet = ethers.Wallet.fromPhrase(seed);
if (wallet.address.toLowerCase() !== ADDR.toLowerCase()) throw new Error('derived address mismatch');
const provider = new ethers.JsonRpcProvider(SEPOLIA_RPC);
const signer = wallet.connect(provider);
console.log('Sender:', signer.address);

// 1. Fresh quote
const qres = await fetch(`${BRIDGE_API}/v1/quote`, { method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ asset: 'USDC', direction: 'to-rome', sourceChain: 'eip155:11155111', romeChainId: '200010', amount: AMOUNT, sender: { ethereum: ADDR }, recipient: ADDR }) });
const quote = await qres.json();
if (!quote.quoteId) throw new Error('quote failed: ' + JSON.stringify(quote).slice(0, 500));
console.log('Quote:', quote.quoteId, 'in', quote.amountIn, 'out', quote.amountOut, 'eta', quote.etaSeconds, 's');
if (quote.amountIn !== AMOUNT || quote.recipient.toLowerCase() !== ADDR.toLowerCase()) throw new Error('quote mismatch');
const step1 = quote.steps[0];
console.log('Step1 txs:', step1.unsignedTxs.map(t => t.to + ' gas~' + t.estimatedGas).join(' | '));

// 2. Balance check
const usdc = new ethers.Contract('0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238', ['function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)'], provider);
const bal = await usdc.balanceOf(ADDR);
console.log('Sepolia USDC balance:', (Number(bal) / 1e6).toString());
if (bal < BigInt(AMOUNT)) throw new Error('insufficient Sepolia USDC');

// 3. Approve + burn (exact calldata from the official Rome quote)
for (const utx of step1.unsignedTxs) {
  const tx = await signer.sendTransaction({ to: utx.to, data: utx.data, value: BigInt(utx.value || '0') });
  console.log('Sent:', utx.description, 'hash:', tx.hash);
  const rc = await tx.wait();
  console.log('Confirmed block', rc.blockNumber, 'status', rc.status);
  if (rc.status !== 1) throw new Error('tx failed: ' + tx.hash);
  if (utx.description.includes('Burn')) var burnTx = tx.hash;
}
console.log('Burn tx:', burnTx);

// 4. Sign SettleAuthorization EIP712 with real burn hash
const authReq = (quote.signatureRequests || [])[0];
let sig = null;
if (authReq) {
  const td = JSON.parse(JSON.stringify(authReq.typedData));
  td.message[authReq.fillFromBurn] = burnTx;
  const domain = { name: td.domain.name, version: td.domain.version, chainId: BigInt(td.domain.chainId), salt: td.domain.salt };
  const types = { SettleAuthorization: td.types.SettleAuthorization };
  const msg = { destinationChainId: BigInt(td.message.destinationChainId), mint: td.message.mint, amount: BigInt(td.message.amount), sourceChain: BigInt(td.message.sourceChain), sourceTxHash: td.message.sourceTxHash, deadline: BigInt(td.message.deadline) };
  sig = await signer.signTypedData(domain, types, msg);
  console.log('SettleAuthorization signed');
}

// 5. Register transfer with Rome API
const body = { quoteId: quote.quoteId, step1TxHash: burnTx };
if (sig) body.userSettleSig = sig;
const tres = await fetch(`${BRIDGE_API}/v1/transfers`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const rec = await tres.json();
console.log('Transfer registered:', JSON.stringify(rec).slice(0, 800));
if (!rec.id) throw new Error('transfer register failed');
fs.writeFileSync('build/bridge-transfer.json', JSON.stringify({ transferId: rec.id, quoteId: quote.quoteId, burnTx, amount: AMOUNT }, null, 2));

// 6. Poll to completion (ETA ~19 min standard)
const started = Date.now();
while (Date.now() - started < 30 * 60 * 1000) {
  await new Promise(r => setTimeout(r, 60000));
  const s = await (await fetch(`${BRIDGE_API}/v1/transfers/${rec.id}`)).json();
  console.log(`[${Math.round((Date.now() - started) / 60000)}m] status:`, s.status || s.outcome || s.claimState, '|', JSON.stringify(s).slice(0, 400));
  const done = (s.outcome === 'complete' || s.status === 'complete' || s.status === 'completed');
  const failed = (s.outcome === 'failed' || s.status === 'failed');
  if (done || failed) {
    fs.writeFileSync('build/bridge-result.json', JSON.stringify(s, null, 2));
    console.log(done ? 'BRIDGE COMPLETE' : 'BRIDGE FAILED');
    process.exit(done ? 0 : 1);
  }
}
console.log('POLL TIMEOUT after 30m - transfer still pending, check manually');
process.exit(2);
