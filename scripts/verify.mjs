// Read-only on-chain verification of all Bull Rome contracts on Hadrian.
// Usage: node scripts/verify.mjs — reads addresses from deployments.json.
import { ethers } from 'ethers';
import fs from 'node:fs';

const RPC = 'https://hadrian.testnet.romeprotocol.xyz/';
const provider = new ethers.JsonRpcProvider(RPC);
const deployer = '0xb8dce4df4d857286dcf04a80c86b1a5e20c51219';
const dep = JSON.parse(fs.readFileSync('deployments.json', 'utf8'));

for (const c of dep.contracts) {
  const { abi } = JSON.parse(fs.readFileSync(`build/${c.name}.json`, 'utf8'));
  const code = await provider.getCode(c.address);
  const contract = new ethers.Contract(c.address, abi, provider);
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
  } else if (c.name === 'BullToken') {
    reads.name = await contract.name();
    reads.symbol = await contract.symbol();
    reads.totalSupply = ethers.formatUnits(await contract.totalSupply(), 18);
    reads.balanceOfDeployer = ethers.formatUnits(await contract.balanceOf(deployer), 18);
  } else if (c.name === 'BullPool') {
    const [rUsdc, rBull] = await contract.getReserves();
    reads.reserveUSDC = ethers.formatUnits(rUsdc, 18);
    reads.reserveBULL = ethers.formatUnits(rBull, 18);
    reads.totalShares = (await contract.totalShares()).toString();
    reads.myShares = (await contract.shares(deployer)).toString();
  }
  console.log(`${c.name} ${c.address} code=${code === '0x' ? 'EMPTY!' : code.length + ' bytes'}`, JSON.stringify(reads));
}
console.log('Wallet balance (USDC 18dp):', ethers.formatUnits(await provider.getBalance(deployer), 18));
