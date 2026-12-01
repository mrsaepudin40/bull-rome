// Submit the 5 Bull Rome contracts to Rome's Sourcify verifier
// (verify.testnet.romeprotocol.xyz) via the v2 metadata endpoint.
// Free, read-only w.r.t. the chain: no signing, no transactions, no seed.
// For each contract: POST /v2/verify/metadata/200010/<address> with
// {sources, metadata, creationTransactionHash}, then poll the job.
import fs from 'node:fs';
import path from 'node:path';

const VERIFIER = 'https://verify.testnet.romeprotocol.xyz';
const CHAIN = 200010;
const deployments = JSON.parse(fs.readFileSync('deployments.json', 'utf8'));

async function pollJob(id, name) {
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const res = await fetch(`${VERIFIER}/v2/verify/${id}`);
    const body = await res.json().catch(() => ({}));
    const s = body.verificationStatus || body.status || JSON.stringify(body).slice(0, 200);
    if (s && s !== 'pending') return s;
  }
  return 'poll-timeout';
}

for (const c of deployments.contracts) {
  const dir = path.join('verify', c.name);
  const metadata = JSON.parse(fs.readFileSync(path.join(dir, 'metadata.json'), 'utf8'));
  const file = c.name + '.sol';
  const source = fs.readFileSync(path.join(dir, file), 'utf8');
  const payload = {
    sources: { [file]: source },
    metadata,
    creationTransactionHash: c.deployTx,
  };
  console.log('--- ' + c.name + ' ' + c.address + ' ---');
  const res = await fetch(`${VERIFIER}/v2/verify/metadata/${CHAIN}/${c.address}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  console.log('submit HTTP ' + res.status + ': ' + text.slice(0, 400));
  if (res.status === 202 || res.status === 200) {
    let job = null;
    try { job = JSON.parse(text).verificationId || JSON.parse(text).id; } catch {}
    if (job) {
      const status = await pollJob(job, c.name);
      console.log('job ' + job + ' -> ' + status);
    }
  }
  // final status check via the v2 contract endpoint
  const chk = await fetch(`${VERIFIER}/v2/contract/${CHAIN}/${c.address}`);
  const chkText = await chk.text();
  console.log('status check HTTP ' + chk.status + ': ' + chkText.slice(0, 300));
}
console.log('DONE');
