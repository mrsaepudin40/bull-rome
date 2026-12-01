// Seed any BullPool with initial liquidity (USDC + token).
// Usage: node scripts/seed-pool-multi.mjs <PoolLabel> <TokenAddress> <TokenSymbol> <TokenAmountWhole> <TokenDecimals> <UsdcAmountWhole>
// e.g. node scripts/seed-pool-multi.mjs WETH 0x02aeace038269f9961c93d04dcacd6fb3adfa55f wETH 0.02 8 2
// Reads seed from ~/.rome-builder/key (600), never prints it. Hadrian only.
// Token ABI: standard ERC20 subset (same interface as BullToken/TestToken).
import { ethers } from 'ethers';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [poolLabel, tokenAddress, tokenSymbol, tokenAmountWhole, tokenDecimals, usdcAmountWhole] = process.argv.slice(2);
if (!poolLabel || !ethers.isAddress(tokenAddress) || !tokenSymbol || !tokenAmountWhole || !tokenDecimals || !usdcAmountWhole) {
  console.error('Usage: node scripts/seed-pool-multi.mjs <PoolLabel> <TokenAddress> <TokenSymbol> <TokenAmountWhole> <TokenDecimals> <UsdcAmountWhole>');
  process.exit(1);
}

const RPC = 'https://hadrian.testnet.romeprotocol.xyz/';
const seed = fs.readFileSync(path.join(os.homedir(), '.rome-builder', 'key'), 'utf8').trim();
const wallet = ethers.Wallet.fromPhrase(seed);
const provider = new ethers.JsonRpcProvider(RPC);
const signer = wallet.connect(provider);
console.log('Seeder:', signer.address);
console.log('Balance (USDC 18dp):', ethers.formatUnits(await provider.getBalance(signer.address), 18));

const { address: poolAddr } = JSON.parse(fs.readFileSync(`build/BullPool-${poolLabel}-deployment.json`, 'utf8'));
const poolAbi = JSON.parse(fs.readFileSync('build/BullPool.json', 'utf8')).abi;
const tokenAbi = JSON.parse(fs.readFileSync('build/BullToken.json', 'utf8')).abi;
const token = new ethers.Contract(tokenAddress, tokenAbi, signer);
const pool = new ethers.Contract(poolAddr, poolAbi, signer);

const TOKEN_AMOUNT = ethers.parseUnits(tokenAmountWhole, Number(tokenDecimals));
const USDC_AMOUNT = ethers.parseUnits(usdcAmountWhole, 18);
console.log(`Seeding BullPool-${poolLabel} (${poolAddr}) with ${usdcAmountWhole} USDC + ${tokenAmountWhole} ${tokenSymbol}`);

const bal = await token.balanceOf(signer.address);
console.log(`${tokenSymbol} balance:`, ethers.formatUnits(bal, Number(tokenDecimals)));
if (bal < TOKEN_AMOUNT) throw new Error(`insufficient ${tokenSymbol}`);
const walletBal = await provider.getBalance(signer.address);
if (walletBal < USDC_AMOUNT) throw new Error('insufficient test USDC');

const approveTx = await token.approve(poolAddr, TOKEN_AMOUNT);
console.log('approve tx:', approveTx.hash);
await approveTx.wait();
console.log('allowance:', ethers.formatUnits(await token.allowance(signer.address, poolAddr), Number(tokenDecimals)));

const addTx = await pool.addLiquidity(TOKEN_AMOUNT, { value: USDC_AMOUNT });
console.log('addLiquidity tx:', addTx.hash);
const rc = await addTx.wait();
console.log('addLiquidity receipt status:', rc.status, 'block:', rc.blockNumber, 'gasUsed:', rc.gasUsed.toString());
if (rc.status !== 1) throw new Error('addLiquidity failed');

const [rUsdc, rTok] = await pool.getReserves();
const shares = await pool.shares(signer.address);
console.log('Reserves now: USDC', ethers.formatUnits(rUsdc, 18), '|', tokenSymbol, ethers.formatUnits(rTok, Number(tokenDecimals)), '| shares', shares.toString());

fs.writeFileSync(
  `build/BullPool-${poolLabel}-seed.json`,
  JSON.stringify(
    {
      pool: poolAddr,
      token: tokenAddress,
      tokenSymbol,
      usdcAdded: usdcAmountWhole,
      tokenAdded: tokenAmountWhole,
      approveTx: approveTx.hash,
      addLiquidityTx: addTx.hash,
      block: rc.blockNumber,
      reserveUSDC: ethers.formatUnits(rUsdc, 18),
      reserveToken: ethers.formatUnits(rTok, Number(tokenDecimals)),
      lpShares: shares.toString(),
    },
    null,
    2
  )
);
console.log(`Saved build/BullPool-${poolLabel}-seed.json`);
