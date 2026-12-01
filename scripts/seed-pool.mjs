// Seed the BullPool with initial liquidity: 5 test USDC + 5,000 BULL
// (price 0.001 USDC/BULL). Reads seed from ~/.rome-builder/key (600),
// never prints it. Hadrian testnet only.
// Usage: node scripts/seed-pool.mjs
import { ethers } from 'ethers';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const RPC = 'https://hadrian.testnet.romeprotocol.xyz/';
const seed = fs.readFileSync(path.join(os.homedir(), '.rome-builder', 'key'), 'utf8').trim();
const wallet = ethers.Wallet.fromPhrase(seed);
const provider = new ethers.JsonRpcProvider(RPC);
const signer = wallet.connect(provider);
console.log('Seeder:', signer.address);
console.log('Balance (USDC 18dp):', ethers.formatUnits(await provider.getBalance(signer.address), 18));

const { address: bullTokenAddr } = JSON.parse(fs.readFileSync('build/BullToken-deployment.json', 'utf8'));
const { address: poolAddr } = JSON.parse(fs.readFileSync('build/BullPool-deployment.json', 'utf8'));
const bullAbi = JSON.parse(fs.readFileSync('build/BullToken.json', 'utf8')).abi;
const poolAbi = JSON.parse(fs.readFileSync('build/BullPool.json', 'utf8')).abi;
const bull = new ethers.Contract(bullTokenAddr, bullAbi, signer);
const pool = new ethers.Contract(poolAddr, poolAbi, signer);

const BULL_AMOUNT = ethers.parseUnits('5000', 18);
const USDC_AMOUNT = ethers.parseUnits('5', 18);

const bal = await bull.balanceOf(signer.address);
console.log('BULL balance:', ethers.formatUnits(bal, 18));
if (bal < BULL_AMOUNT) throw new Error('insufficient BULL');
const walletBal = await provider.getBalance(signer.address);
if (walletBal < USDC_AMOUNT) throw new Error('insufficient test USDC');

// 1. Approve the pool to pull BULL
const approveTx = await bull.approve(poolAddr, BULL_AMOUNT);
console.log('approve tx:', approveTx.hash);
await approveTx.wait();
console.log('allowance:', ethers.formatUnits(await bull.allowance(signer.address, poolAddr), 18));

// 2. Add liquidity
const addTx = await pool.addLiquidity(BULL_AMOUNT, { value: USDC_AMOUNT });
console.log('addLiquidity tx:', addTx.hash);
const rc = await addTx.wait();
console.log('addLiquidity receipt status:', rc.status, 'block:', rc.blockNumber, 'gasUsed:', rc.gasUsed.toString());
if (rc.status !== 1) throw new Error('addLiquidity failed');

// 3. Verify reserves + shares
const [rUsdc, rBull] = await pool.getReserves();
const shares = await pool.shares(signer.address);
const totalShares = await pool.totalShares();
console.log('Reserves after seed — USDC:', ethers.formatUnits(rUsdc, 18), 'BULL:', ethers.formatUnits(rBull, 18));
console.log('My LP shares:', shares.toString(), 'totalShares:', totalShares.toString());
console.log('Implied price: 1 BULL =', Number(ethers.formatUnits(rUsdc, 18)) / Number(ethers.formatUnits(rBull, 18)), 'USDC');

fs.writeFileSync(
  'build/seed-pool.json',
  JSON.stringify(
    {
      pool: poolAddr,
      bullToken: bullTokenAddr,
      approveTx: approveTx.hash,
      addLiquidityTx: addTx.hash,
      block: rc.blockNumber,
      gasUsed: rc.gasUsed.toString(),
      usdcAdded: '5',
      bullAdded: '5000',
      reserveUSDC: ethers.formatUnits(rUsdc, 18),
      reserveBULL: ethers.formatUnits(rBull, 18),
      myShares: shares.toString(),
      totalShares: totalShares.toString(),
    },
    null,
    2
  )
);
console.log('Saved build/seed-pool.json');
