// Deploy a TestToken (synthetic, clearly-labeled test token) to Hadrian.
// Usage: node scripts/deploy-test-token.mjs "Test SOL" TSOL 1000000
// Reads seed from ~/.rome-builder/key (600), never prints it. Hadrian only.
import { ethers } from 'ethers';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [tokenName, tokenSymbol, supplyWhole] = process.argv.slice(2);
if (!tokenName || !tokenSymbol || !supplyWhole) {
  console.error('Usage: node scripts/deploy-test-token.mjs "<Name>" <SYMBOL> <supplyWholeTokens>');
  process.exit(1);
}

const RPC = 'https://hadrian.testnet.romeprotocol.xyz/';
const seed = fs.readFileSync(path.join(os.homedir(), '.rome-builder', 'key'), 'utf8').trim();
const wallet = ethers.Wallet.fromPhrase(seed);
const provider = new ethers.JsonRpcProvider(RPC);
const signer = wallet.connect(provider);
console.log('Deployer:', signer.address);
console.log('Balance (USDC 18dp):', ethers.formatUnits(await provider.getBalance(signer.address), 18));

const { abi, bytecode } = JSON.parse(fs.readFileSync('build/TestToken.json', 'utf8'));
const factory = new ethers.ContractFactory(abi, bytecode, signer);
const deployTx = await factory.getDeployTransaction(tokenName, tokenSymbol, BigInt(supplyWhole));
deployTx.from = signer.address;
const gas = await provider.estimateGas(deployTx);
const gasLimit = (gas * 13n) / 10n;
console.log('Estimated gas:', gas.toString(), '-> gasLimit (1.3x):', gasLimit.toString());
const sent = await signer.sendTransaction({ ...deployTx, gasLimit });
console.log('Deploy tx sent:', sent.hash);
const rc = await sent.wait();
console.log('Deploy receipt status:', rc.status, 'block:', rc.blockNumber, 'gasUsed:', rc.gasUsed.toString());
if (rc.status !== 1 || !rc.contractAddress) throw new Error('deploy failed');
console.log(`TestToken ${tokenSymbol} deployed to:`, rc.contractAddress);

const contract = new ethers.Contract(rc.contractAddress, abi, signer);
const calls = {
  name: await contract.name(),
  symbol: await contract.symbol(),
  decimals: (await contract.decimals()).toString(),
  totalSupply: ethers.formatUnits(await contract.totalSupply(), 18),
  balanceOfDeployer: ethers.formatUnits(await contract.balanceOf(signer.address), 18),
};
console.log('Smoke-test calls:', JSON.stringify(calls));

fs.writeFileSync(
  `build/TestToken-${tokenSymbol}-deployment.json`,
  JSON.stringify(
    {
      name: 'TestToken',
      tokenName,
      tokenSymbol,
      supplyWhole,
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
console.log(`Saved build/TestToken-${tokenSymbol}-deployment.json`);
