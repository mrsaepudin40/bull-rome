// Node test for worker.js routing/proxy logic (no live deploy, no network).
// Mocks global fetch (upstream) and env.ASSETS, then exercises the handler.
import fs from 'node:fs';

const src = fs.readFileSync('/home/hatch/workspace/bull-rome/worker.js', 'utf8');
fs.writeFileSync('/tmp/worker-test.mjs', src);
const { default: worker } = await import('/tmp/worker-test.mjs');

let upstreamCalls = [];
globalThis.fetch = async (url, init) => {
  upstreamCalls.push({ url: String(url), method: init?.method, headers: init?.headers, body: init?.body });
  const bodyText = init?.body ? Buffer.from(init.body).toString() : '';
  if (String(url).includes('/v1/quote')) {
    return new Response(JSON.stringify({ quoteId: 'q-test', route: 'sol-solana-to-rome' }), {
      status: 200, headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
    });
  }
  if (String(url).includes('/v1/transfers/err')) {
    return new Response(JSON.stringify({ error: 'not found' }), { status: 404, headers: { 'content-type': 'application/json' } });
  }
  return new Response(JSON.stringify({ ok: true, echo: bodyText }), { status: 200, headers: { 'content-type': 'application/json' } });
};

const env = {
  ASSETS: {
    fetch: async (req) => new Response('ASSET:' + new URL(req.url).pathname, { status: 200, headers: { 'content-type': 'text/html' } }),
  },
};

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra ?? ''); }
}

// 1. POST /api/bridge/quote -> upstream POST /v1/quote, body + content-type preserved
upstreamCalls = [];
let r = await worker.fetch(new Request('https://apps.bullrome.workers.dev/api/bridge/quote', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ asset: 'SOL', amount: '1000000000' }),
}), env);
let j = await r.json();
check('quote status 200', r.status === 200);
check('quote upstream URL', upstreamCalls[0].url === 'https://bridge-api.devnet.romeprotocol.xyz/v1/quote', upstreamCalls[0].url);
check('quote upstream method POST', upstreamCalls[0].method === 'POST');
check('quote upstream content-type', upstreamCalls[0].headers.get('content-type') === 'application/json');
check('quote upstream body preserved', Buffer.from(upstreamCalls[0].body).toString() === JSON.stringify({ asset: 'SOL', amount: '1000000000' }));
check('quote body passthrough', j.quoteId === 'q-test' && j.route === 'sol-solana-to-rome');
check('quote content-encoding stripped', !r.headers.get('content-encoding'));
check('quote content-type passthrough', r.headers.get('content-type') === 'application/json');

// 2. GET /api/bridge/transfers/abc123 -> upstream GET, no body
upstreamCalls = [];
r = await worker.fetch(new Request('https://apps.bullrome.workers.dev/api/bridge/transfers/abc123'), env);
check('poll upstream URL', upstreamCalls[0].url === 'https://bridge-api.devnet.romeprotocol.xyz/v1/transfers/abc123', upstreamCalls[0].url);
check('poll upstream method GET', upstreamCalls[0].method === 'GET');
check('poll upstream no body', upstreamCalls[0].body === undefined);

// 3. query string preserved
upstreamCalls = [];
r = await worker.fetch(new Request('https://apps.bullrome.workers.dev/api/bridge/transfers?id=x&foo=bar'), env);
check('query preserved', upstreamCalls[0].url === 'https://bridge-api.devnet.romeprotocol.xyz/v1/transfers?id=x&foo=bar', upstreamCalls[0].url);

// 4. upstream error status passes through
upstreamCalls = [];
r = await worker.fetch(new Request('https://apps.bullrome.workers.dev/api/bridge/transfers/err'), env);
check('error status passthrough', r.status === 404);
j = await r.json();
check('error body passthrough', j.error === 'not found');

// 5. non-/api/bridge paths go to assets
upstreamCalls = [];
r = await worker.fetch(new Request('https://apps.bullrome.workers.dev/app.js'), env);
check('app.js -> assets, no upstream call', upstreamCalls.length === 0 && (await r.text()) === 'ASSET:/app.js');
r = await worker.fetch(new Request('https://apps.bullrome.workers.dev/'), env);
check('root -> assets', upstreamCalls.length === 0 && (await r.text()) === 'ASSET:/');
r = await worker.fetch(new Request('https://apps.bullrome.workers.dev/api/other'), env);
check('/api/other (not /api/bridge) -> assets', upstreamCalls.length === 0 && (await r.text()) === 'ASSET:/api/other');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
