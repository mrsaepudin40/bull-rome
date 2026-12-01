// Read-only on-chain verification of all Bull Rome contracts on Hadrian.
// Usage: node scripts/verify.mjs
import { ethers } from 'ethers';
import fs from 'node:fs';

const RPC = 'https://hadrian.testnet.romeprotocol.xyz/';
const provider = new ethers.JsonRpcProvider(RPC);
const deployer = '0xb8dce4df4d857286dcf04a80c86b1a5e20c51219';
const contracts = [
  { name: 'HelloRome', file: 'build/deployment.json' },
  { name: 'BullVault', file: 'build/BullVault-deployment.json' },
  { name: 'BullBoard', file: 'build/BullBoard-deployment.json' },
];
for (const c of contracts) {
  const { address } = JSON.parse(fs.readFileSync(c.file, 'utf8'));
  const { abi } = JSON.parse(fs.readFileSync(`build/${c.name}.json`, 'utf8'));
  const code = await provider.getCode(address);
  const contract = new ethers.Contract(address, abi, provider);
  const reads = {};
  if (c.name === 'HelloRome') {
    reads.counter = (await contract.counter()).toString();
    reads.greeting = await contract.greeting();
  } else if (c.name === 'BullVault') {
    reads.balanceOfDeployer = ethers.formatUnits(await contract.balanceOf(deployer), 18);
    reads.totalDeposited = ethers.formatUnits(await contract.totalDeposited(), 18);
  } else if (c.name === 'BullBoard') {
    reads.priceOfROMEUSDC = (await contract.priceOf('ROME/USDC')).toString();
    reads.quoteCount = (await contract.quoteCount()).toString();
  }
  console.log(`${c.name} ${address} code=${code === '0x' ? 'EMPTY!' : code.length + ' bytes'}`, JSON.stringify(reads));
}
console.log('Wallet balance (USDC 18dp):', ethers.formatUnits(await provider.getBalance(deployer), 18));
