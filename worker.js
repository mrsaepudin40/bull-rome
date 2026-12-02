// Cloudflare Worker entry for apps.bullrome.workers.dev (Bull Rome DEX).
//
// The site is a Worker + Static Assets:
//  - /api/bridge/* -> proxied to the Rome Bridge API. The bridge API sends
//    NO Access-Control-Allow-Origin header for any origin, so a browser fetch
//    to it always fails (CORS). The proxy is same-origin, so the browser
//    never talks to the bridge API cross-origin.
//  - everything else -> the static assets (env.ASSETS).
//
// Proxy contract: upstream is https://bridge-api.devnet.romeprotocol.xyz/v1/
// + the path after /api/bridge/. Method, content-type and other headers and
// the body are passed through; the upstream status, headers and body are
// returned as-is (except content-encoding/content-length, which are dropped
// because the body is re-materialised as an ArrayBuffer).

const BRIDGE_UPSTREAM = 'https://bridge-api.devnet.romeprotocol.xyz/v1/';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/bridge' || url.pathname.startsWith('/api/bridge/')) {
      const rest = url.pathname === '/api/bridge' ? '' : url.pathname.slice('/api/bridge/'.length);
      const upstream = new URL(BRIDGE_UPSTREAM + rest + url.search);
      const headers = new Headers(request.headers);
      headers.delete('host');
      headers.delete('origin');
      headers.delete('referer');
      headers.delete('content-length');
      const init = { method: request.method, headers };
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        init.body = await request.arrayBuffer();
      }
      const res = await fetch(upstream, init);
      const buf = await res.arrayBuffer();
      const outHeaders = new Headers(res.headers);
      outHeaders.delete('content-encoding');
      outHeaders.delete('content-length');
      return new Response(buf, { status: res.status, statusText: res.statusText, headers: outHeaders });
    }
    return env.ASSETS.fetch(request);
  },
};
