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
  { label: 'BullPool-USDT', file: 'BullPool.sol', contract: 'BullPool', address: '0x5099A70b9Af487B7569256374b5A6bF4cC7fe225', deployTx: '0x3ca35c5b82765da23ffe0398c5c9b7e55ad405916e6da60cd5c9d7c788586e43', ctorArgs: ['address'], ctorValues: ['0xbdff7cae5b3fec6e758f05b3f8172a85d6ce9fac'] },
  { label: 'BullPool-TROME', file: 'BullPool.sol', contract: 'BullPool', address: '0x52E30fB5F9b00423B5487F3987FE383f8604a583', deployTx: '0xb026490562d80f8dcca72852aade679389cfeaf745103b0d13fbf6e4d71c7d3a', ctorArgs: ['address'], ctorValues: ['0x518ccb47cd145b9cf1f65dd6adb6ba5f579274c5'] },
  { label: 'BullPool-WBTC', file: 'BullPool.sol', contract: 'BullPool', address: '0x568b25EaC76d7A7Ae90E9d7451d57B5EBE5d013F', deployTx: '0x684ab429556738973fead4aef8716a3ad4e0fc249730e6dd87c9aca95d86c81b', ctorArgs: ['address'], ctorValues: ['0x94834153ea70219d44edfe295697ff0c204ec68c'] },
  { label: 'BullPool-WUSDC', file: 'BullPool.sol', contract: 'BullPool', address: '0x76DA50feb9Dd4c39Dd683b90493C49e744e0647a', deployTx: '0x6e4711db122d2173df4f1cc89a2287ca1bf71426d98d9254a27fb15105040493', ctorArgs: ['address'], ctorValues: ['0xbce339ba4c3a8de3bb8af1c5539e6ac11da3112d'] },
  { label: 'BullPool-WSOL', file: 'BullPool.sol', contract: 'BullPool', address: '0xA1f467f18928a59e9dF4c4D2374fD53C9b51231b', deployTx: '0x1dd11bb827df46642ed881d691b3796b412d7aac02ed9a53ee462402e4a65306', ctorArgs: ['address'], ctorValues: ['0x39f36444fcb79b3e691544aee2a832ebef54ca9f'] },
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
