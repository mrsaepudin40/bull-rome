import solc from 'solc';
import fs from 'node:fs';
import path from 'node:path';

const dir = 'contracts';
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sol'));
const sources = {};
for (const f of files) sources[f] = { content: fs.readFileSync(path.join(dir, f), 'utf8') };
const input = {
  language: 'Solidity',
  sources,
  settings: { outputSelection: { '*': { '*': ['abi', 'evm.bytecode'] } } },
};
const out = JSON.parse(solc.compile(JSON.stringify(input)));
if (out.errors) {
  for (const e of out.errors) console.log(e.severity + ': ' + e.formattedMessage);
  if (out.errors.some((e) => e.severity === 'error')) process.exit(1);
}
fs.mkdirSync('build', { recursive: true });
for (const f of files) {
  const name = f.replace('.sol', '');
  const c = out.contracts[f][name];
  fs.writeFileSync(
    `build/${name}.json`,
    JSON.stringify({ abi: c.abi, bytecode: c.evm.bytecode.object }, null, 2)
  );
  console.log(`COMPILED OK ${name}, bytecode bytes:`, c.evm.bytecode.object.length / 2);
}
