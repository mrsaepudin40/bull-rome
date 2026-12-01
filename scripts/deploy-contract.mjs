// Deploy any Bull Rome contract to Hadrian (chain 200010).
// Usage: node scripts/deploy-contract.mjs <ContractName>
// Reads seed from ~/.rome-builder/key (600), never prints it.
// NOTE: Rome's eth_estimateGas rejects calls without an explicit `from`,
// so we estimate once with `from` set, then send with 1.3x-padded gasLimit.
import { ethers } from 'ethers';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const name = process.argv[2];
if (!name) {
  console.error('Usage: node scripts/deploy-contract.mjs <ContractName>');
  process.exit(1);
}

const RPC = 'https://hadrian.testnet.romeprotocol.xyz/';
const seed = fs.readFileSync(path.join(os.homedir(), '.rome-builder', 'key'), 'utf8').trim();
const wallet = ethers.Wallet.fromPhrase(seed);
const provider = new ethers.JsonRpcProvider(RPC);
const signer = wallet.connect(provider);
console.log('Deployer:', signer.address);
console.log('Balance (USDC 18dp):', ethers.formatUnits(await provider.getBalance(signer.address), 18));
console.log('Nonce:', await provider.getTransactionCount(signer.address));

const { abi, bytecode } = JSON.parse(fs.readFileSync(`build/${name}.json`, 'utf8'));
const factory = new ethers.ContractFactory(abi, bytecode, signer);
let deployTx;
if (name === 'BullPool') {
  const { address: bullToken } = JSON.parse(fs.readFileSync('build/BullToken-deployment.json', 'utf8'));
  console.log('BullPool constructor arg (BullToken):', bullToken);
  deployTx = await factory.getDeployTransaction(bullToken);
} else {
  deployTx = await factory.getDeployTransaction();
}
deployTx.from = signer.address;
const gas = await provider.estimateGas(deployTx);
const gasLimit = (gas * 13n) / 10n;
console.log('Estimated gas:', gas.toString(), '-> gasLimit (1.3x):', gasLimit.toString());
const sent = await signer.sendTransaction({ ...deployTx, gasLimit });
console.log('Deploy tx sent:', sent.hash);
const rc = await sent.wait();
console.log('Deploy receipt status:', rc.status, 'block:', rc.blockNumber, 'gasUsed:', rc.gasUsed.toString());
if (rc.status !== 1 || !rc.contractAddress) throw new Error('deploy failed');
console.log(`${name} deployed to:`, rc.contractAddress);

const contract = new ethers.Contract(rc.contractAddress, abi, signer);
const calls = {};
if (name === 'HelloRome') {
  const tx = await contract.greet();
  console.log('greet() tx:', tx.hash);
  await tx.wait();
  calls.counter = (await contract.counter()).toString();
  calls.greeting = await contract.greeting();
} else if (name === 'BullVault') {
  const tx = await contract.deposit({ value: ethers.parseUnits('0.01', 18) });
  console.log('deposit(0.01 USDC) tx:', tx.hash);
  await tx.wait();
  calls.balanceOf = ethers.formatUnits(await contract.balanceOf(signer.address), 18);
  calls.totalDeposited = ethers.formatUnits(await contract.totalDeposited(), 18);
} else if (name === 'BullBoard') {
  const tx = await contract.postQuote('ROME/USDC', 1000000);
  console.log('postQuote(ROME/USDC, 1000000) tx:', tx.hash);
  await tx.wait();
  calls.priceOf = (await contract.priceOf('ROME/USDC')).toString();
  calls.quoteCount = (await contract.quoteCount()).toString();
} else if (name === 'BullToken') {
  calls.name = await contract.name();
  calls.symbol = await contract.symbol();
  calls.totalSupply = ethers.formatUnits(await contract.totalSupply(), 18);
  calls.balanceOfDeployer = ethers.formatUnits(await contract.balanceOf(signer.address), 18);
} else if (name === 'BullPool') {
  const [rUsdc, rBull] = await contract.getReserves();
  calls.reserveUSDC = ethers.formatUnits(rUsdc, 18);
  calls.reserveBULL = ethers.formatUnits(rBull, 18);
  calls.totalShares = (await contract.totalShares()).toString();
}
console.log('Smoke-test calls:', JSON.stringify(calls));

fs.writeFileSync(
  `build/${name}-deployment.json`,
  JSON.stringify(
    {
      name,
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
console.log(`Saved build/${name}-deployment.json`);
