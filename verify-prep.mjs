// Pre-check for Sourcify verification of the 5 Bull Rome contracts.
// Recompiles each source with the exact deploy-time settings (solc 0.8.28,
// no optimizer, no evmVersion override) and compares the creation bytecode
// against the on-chain deploy transaction input. Also writes the metadata.json
// + source copy Sourcify needs into verify/<Name>/.
// Read-only except for writing verify/ files. No signing, no seed use.
import solc from 'solc';
import fs from 'node:fs';
import path from 'node:path';
import { ethers } from 'ethers';

const RPC = 'https://hadrian.testnet.romeprotocol.xyz/';
const provider = new ethers.JsonRpcProvider(RPC);
const deployments = JSON.parse(fs.readFileSync('deployments.json', 'utf8'));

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

const BULL_TOKEN = '0xaC59e20d1fE4c88d50f892aB36d11Ea8d686f2D6';
for (const c of deployments.contracts) {
  const file = c.name + '.sol';
  const compiled = out.contracts[file][c.name];
  const creation = compiled.evm.bytecode.object; // no 0x
  const tx = await provider.getTransaction(c.deployTx);
  if (!tx) { console.log(c.name + ': DEPLOY TX NOT FOUND'); continue; }
  const inputData = tx.data.startsWith('0x') ? tx.data.slice(2) : tx.data;
  let expected = creation;
  if (c.name === 'BullPool') {
    // constructor(address bullToken) — 32-byte ABI-encoded address
    expected += BULL_TOKEN.slice(2).toLowerCase().padStart(64, '0');
  }
  const match = inputData.toLowerCase() === expected.toLowerCase();
  console.log(c.name + ': ' + (match ? 'MATCH' : 'MISMATCH') + ' (deploy input ' + inputData.length / 2 + 'B, compiled ' + expected.length / 2 + 'B)');
  if (!match) {
    // find first differing byte for diagnosis
    let i = 0;
    while (i < Math.min(inputData.length, expected.length) && inputData[i] === expected[i]) i++;
    console.log('  first diff at hex pos ' + i + ' of ' + inputData.length);
  }
  // write Sourcify inputs
  const dir = path.join('verify', c.name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'metadata.json'), compiled.metadata);
  fs.writeFileSync(path.join(dir, file), sources[file].content);
  console.log('  wrote verify/' + c.name + '/metadata.json + ' + file);
}
console.log('solc: ' + solc.version());
