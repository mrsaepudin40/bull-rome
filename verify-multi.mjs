// Verify the new multi-token contracts on Rome's Sourcify verifier.
// For each entry: recompile with the deploy-time compiler (solc 0.8.39 in
// bull-rome, no optimizer), check the creation bytecode MATCHES the on-chain
// deploy tx input (with constructor args), then submit sources + metadata to
// POST /v2/verify/metadata/200010/<address> and confirm exact_match.
// Free, no signing, no seed. Edit DEPLOYMENTS to add more contracts.
import solc from 'solc';
import fs from 'node:fs';
import path from 'node:path';
import { ethers } from 'ethers';

const VERIFIER = 'https://verify.testnet.romeprotocol.xyz';
const CHAIN = 200010;
const RPC = 'https://hadrian.testnet.romeprotocol.xyz/';
const provider = new ethers.JsonRpcProvider(RPC);

const DEPLOYMENTS = [
  { label: 'TestToken-TSOL', file: 'TestToken.sol', contract: 'TestToken', address: '0xC53C4Cb68fe8b23BAFfF74a53465b2aceB065254', deployTx: '0xa19849a00539140b238c707a025edce0da095321d665e7809e0438ccb168bb92', ctorArgs: ['string', 'string', 'uint256'], ctorValues: ['Test SOL', 'TSOL', 1000000n] },
  { label: 'TestToken-TUSDC', file: 'TestToken.sol', contract: 'TestToken', address: '0x4eEBB0cd7486371f9f0E3134380C949c7e9934d9', deployTx: '0xca691678d96f6e331cd21560b86b65aa39bfaee9330c9a93c9e13159bd3d6d07', ctorArgs: ['string', 'string', 'uint256'], ctorValues: ['Test USDC', 'TUSDC', 1000000n] },
  { label: 'BullPool-TSOL', file: 'BullPool.sol', contract: 'BullPool', address: '0x1d5ce4bf9d235E8eCf50102A2E8BFBEAb989b5b3', deployTx: '0x2cb2718055d61a0f3e3a0c69f2dd559f7056d2e547f2584da2fff54fb07e779f', ctorArgs: ['address'], ctorValues: ['0xC53C4Cb68fe8b23BAFfF74a53465b2aceB065254'] },
  { label: 'BullPool-TUSDC', file: 'BullPool.sol', contract: 'BullPool', address: '0x4eF9C8265a34def866CCd445d59C9f8D26ece319', deployTx: '0xd396a10291221d695ad7c5bd212eaaff05f16678742f3fccdde23576b504b4c3', ctorArgs: ['address'], ctorValues: ['0x4eEBB0cd7486371f9f0E3134380C949c7e9934d9'] },
  { label: 'BullPool-WETH', file: 'BullPool.sol', contract: 'BullPool', address: '0xA2F48d419A78751D56F8198A5aD8F8a48d85EEEa', deployTx: '0x8ed8f6d99fa3f734137f02488819d2208e4438c91d79b2cee51359f9a8d24ac7', ctorArgs: ['address'], ctorValues: ['0x02aeace038269f9961c93d04dcacd6fb3adfa55f'] },
];

const sources = {};
for (const f of fs.readdirSync('contracts').filter((x) => x.endsWith('.sol'))) {
  sources[f] = { content: fs.readFileSync(path.join('contracts', f), 'utf8') };
}
const input = {
  language: 'Solidity',
  sources,
  settings: { outputSelection: { '*': { '*': ['abi', 'evm.bytecode', 'metadata'] } } },
};
const out = JSON.parse(solc.compile(JSON.stringify(input)));
if (out.errors) {
  for (const e of out.errors) if (e.severity === 'error') console.log('ERROR: ' + e.formattedMessage);
  if (out.errors.some((e) => e.severity === 'error')) process.exit(1);
}
console.log('solc:', solc.version());

async function pollJob(id) {
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const res = await fetch(`${VERIFIER}/v2/verify/${id}`);
    const body = await res.json().catch(() => ({}));
    if (body.isJobCompleted) return JSON.stringify(body.contract || body).slice(0, 300);
  }
  return 'poll-timeout';
}

for (const d of DEPLOYMENTS) {
  console.log('--- ' + d.label + ' ' + d.address + ' ---');
  const compiled = out.contracts[d.file][d.contract];
  const creation = compiled.evm.bytecode.object;
  const tx = await provider.getTransaction(d.deployTx);
  const inputData = (tx.data.startsWith('0x') ? tx.data.slice(2) : tx.data).toLowerCase();
  const args = ethers.AbiCoder.defaultAbiCoder().encode(d.ctorArgs, d.ctorValues).slice(2).toLowerCase();
  const expected = (creation + args).toLowerCase();
  console.log('bytecode match:', inputData === expected ? 'MATCH' : 'MISMATCH');
  if (inputData !== expected) { console.log('SKIPPING submit (bytecode mismatch)'); continue; }
  const payload = {
    sources: { [d.file]: sources[d.file].content },
    metadata: JSON.parse(compiled.metadata),
    creationTransactionHash: d.deployTx,
  };
  const res = await fetch(`${VERIFIER}/v2/verify/metadata/${CHAIN}/${d.address}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  console.log('submit HTTP ' + res.status + ': ' + text.slice(0, 300));
  if (res.status === 202 || res.status === 200) {
    let job = null;
    try { job = JSON.parse(text).verificationId; } catch {}
    if (job) console.log('job ->', await pollJob(job));
  }
  const chk = await fetch(`${VERIFIER}/v2/contract/${CHAIN}/${d.address}`);
  console.log('status check:', (await chk.text()).slice(0, 250));
}
console.log('DONE');
