// Deploy a BullPool for any ERC20 token to Hadrian.
// Usage: node scripts/deploy-pool.mjs <TokenAddress> <Label>
// e.g. node scripts/deploy-pool.mjs 0x02aeace038269f9961c93d04dcacd6fb3adfa55f WETH
// Reads seed from ~/.rome-builder/key (600), never prints it. Hadrian only.
// Uses build/BullPool.json (solc 0.8.39 bytecode, same as the deployed BULL pool).
import { ethers } from 'ethers';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [tokenAddress, label] = process.argv.slice(2);
if (!tokenAddress || !ethers.isAddress(tokenAddress) || !label) {
  console.error('Usage: node scripts/deploy-pool.mjs <TokenAddress> <Label>');
  process.exit(1);
}

const RPC = 'https://hadrian.testnet.romeprotocol.xyz/';
const seed = fs.readFileSync(path.join(os.homedir(), '.rome-builder', 'key'), 'utf8').trim();
const wallet = ethers.Wallet.fromPhrase(seed);
const provider = new ethers.JsonRpcProvider(RPC);
const signer = wallet.connect(provider);
console.log('Deployer:', signer.address);
console.log('Balance (USDC 18dp):', ethers.formatUnits(await provider.getBalance(signer.address), 18));
console.log('Pool token:', tokenAddress, 'label:', label);

const { abi, bytecode } = JSON.parse(fs.readFileSync('build/BullPool.json', 'utf8'));
const factory = new ethers.ContractFactory(abi, bytecode, signer);
const deployTx = await factory.getDeployTransaction(tokenAddress);
deployTx.from = signer.address;
const gas = await provider.estimateGas(deployTx);
const gasLimit = (gas * 13n) / 10n;
console.log('Estimated gas:', gas.toString(), '-> gasLimit (1.3x):', gasLimit.toString());
const sent = await signer.sendTransaction({ ...deployTx, gasLimit });
console.log('Deploy tx sent:', sent.hash);
const rc = await sent.wait();
console.log('Deploy receipt status:', rc.status, 'block:', rc.blockNumber, 'gasUsed:', rc.gasUsed.toString());
if (rc.status !== 1 || !rc.contractAddress) throw new Error('deploy failed');
console.log(`BullPool-${label} deployed to:`, rc.contractAddress);

const contract = new ethers.Contract(rc.contractAddress, abi, signer);
const calls = {
  token: await contract.bull(),
  reserveUSDC: ethers.formatUnits((await contract.getReserves())[0], 18),
  totalShares: (await contract.totalShares()).toString(),
};
console.log('Smoke-test calls:', JSON.stringify(calls));

fs.writeFileSync(
  `build/BullPool-${label}-deployment.json`,
  JSON.stringify(
    {
      name: 'BullPool',
      label,
      token: tokenAddress,
      address: rc.contractAddress,
      deployTx: sent.hash,
      deployer: signer.address,
      chainId: 200010,
      network: 'Hadrian',
      gasUsed: rc.gasUsed.toString(),
      calls,
    },
    null,
    2
  )
);
console.log(`Saved build/BullPool-${label}-deployment.json`);
