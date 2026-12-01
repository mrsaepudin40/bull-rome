/* Bull Rome — Testnet DEX (Hadrian, Chain ID 200010).
 * Plain JS + ethers v6 (UMD from CDN). No build step. All actions are real
 * on-chain calls; every transaction shows its hash and waits for confirmation.
 * Testnet only — no real value.
 */
(function () {
  'use strict';

  var CFG = window.BULL_ABI;
  var ADDR = CFG.ADDRESSES;
  var ABI = CFG.ABI;

  var HADRIAN = {
    chainId: 200010,
    chainIdHex: '0x30D4A',
    rpc: 'https://hadrian.testnet.romeprotocol.xyz/',
    name: 'Rome Hadrian Testnet',
    symbol: 'USDC',
    decimals: 18,
    explorer: 'https://via-hadrian.testnet.romeprotocol.xyz/',
  };
  var SEPOLIA = {
    chainId: 11155111,
    chainIdHex: '0xAA36A7',
    rpc: 'https://ethereum-sepolia-rpc.publicnode.com',
    name: 'Ethereum Sepolia',
    symbol: 'SepoliaETH',
    decimals: 18,
    explorer: 'https://sepolia.etherscan.io/',
  };
  var BRIDGE_API = 'https://bridge-api.devnet.romeprotocol.xyz';
  var SEPOLIA_USDC = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238'; // 6 decimals
  var SEPOLIA_USDC_ABI = [
    'function balanceOf(address) view returns (uint256)',
    'function allowance(address,address) view returns (uint256)',
    'function approve(address,uint256) returns (bool)',
  ];

  var readProvider = new ethers.JsonRpcProvider(HADRIAN.rpc);
  var sepoliaRead = new ethers.JsonRpcProvider(SEPOLIA.rpc);

  var browserProvider = null;
  var signer = null;
  var account = null;
  var paySym = 'USDC'; // swap "you pay" token
  var recvSym = 'BULL'; // swap "you receive" token (one side is always USDC)
  var lpPoolSym = 'BULL'; // pools view: selected pool token
  var bridgePollTimer = null;
  var walletBalances = { USDC: null, BULL: null, wETH: null, TSOL: null, TUSDC: null };

  // ---------- token registry (all pools are USDC-based) ----------
  // wETH is the real Rome wrapper (bridged via Wormhole); TSOL/TUSDC are
  // synthetic test tokens, clearly labeled, until real wSOL/wUSDC are bridged.
  var TOKENS = {
    USDC:  { symbol: 'USDC',  address: null,            decimals: 18, pool: null,              dot: 'usdc',  dotChar: '$',  synthetic: false },
    BULL:  { symbol: 'BULL',  address: ADDR.BullToken,  decimals: 18, pool: ADDR.BullPool,     dot: 'bull',  dotChar: '🐂', synthetic: false },
    wETH:  { symbol: 'wETH',  address: ADDR.WETH,       decimals: 8,  pool: ADDR.BullPoolWETH, dot: 'weth',  dotChar: 'Ξ',  synthetic: false },
    TSOL:  { symbol: 'TSOL',  address: ADDR.TSOL,       decimals: 18, pool: ADDR.BullPoolTSOL, dot: 'tsol',  dotChar: '◎',  synthetic: true },
    TUSDC: { symbol: 'TUSDC', address: ADDR.TUSDC,      decimals: 18, pool: ADDR.BullPoolTUSDC, dot: 'tusdc', dotChar: '$',  synthetic: true },
  };
  var POOL_SYMS = ['BULL', 'wETH', 'TSOL', 'TUSDC'];
  function tokenFor(sym) { return TOKENS[sym]; }
  function poolFor(sym) { // pool contract for a non-USDC token
    var t = TOKENS[sym];
    if (!t || !t.pool) return null;
    return new ethers.Contract(t.pool, ABI.BullPool, readProvider);
  }
  function poolForSigner(sym) {
    var t = TOKENS[sym];
    if (!t || !t.pool) return null;
    return new ethers.Contract(t.pool, ABI.BullPool, signer);
  }
  function tokenContract(sym, runner) {
    var t = TOKENS[sym];
    if (!t || !t.address) return null;
    return new ethers.Contract(t.address, ABI.BullToken, runner || readProvider);
  }
  function otherToken() { return paySym === 'USDC' ? recvSym : paySym; }

  // ---------- Rome SPL wrapper one-time grant (wETH only) ----------
  // The real wETH wrapper moves a user's tokens as its SPL delegate. Without
  // this grant every transfer/transferFrom reverts with SPL error 0x4
  // (OwnerMismatch) — see docs.rome.builders/core-concepts/token-interop.
  // The grant is one call to the HelperProgram precompile (0xFF..09):
  // approve_spl(wrapper, 2^64-1, mint). Check with isEnabled(user).
  var HELPER_PRECOMPILE = '0xFF00000000000000000000000000000000000009';
  var HELPER_ABI = ['function approve_spl(address spender, uint64 amount, bytes32 mint) external'];
  var WRAPPER_ABI = [
    'function isEnabled(address user) view returns (bool)',
    'function mint_id() view returns (bytes32)',
  ];
  async function ensureWrapperGrant(sym, logId) {
    if (sym !== 'wETH' || !account) return;
    var wrap = new ethers.Contract(ADDR.WETH, WRAPPER_ABI, readProvider);
    if (await wrap.isEnabled(account)) return;
    var mint = await wrap.mint_id();
    log(logId, 'wETH needs a one-time on-chain grant (Rome SPL wrapper) — approve in your wallet…');
    var helper = new ethers.Contract(HELPER_PRECOMPILE, HELPER_ABI, signer);
    await sendAndWait(
      helper.approve_spl(ADDR.WETH, 18446744073709551615n, mint, { gasLimit: 500000 }),
      logId, 'Enable wETH (one-time grant)');
  }

  function $(id) { return document.getElementById(id); }
  function log(el, msg, cls) {
    var box = typeof el === 'string' ? $(el) : el;
    box.classList.add('show');
    var line = document.createElement('div');
    if (cls) line.className = cls;
    line.textContent = '[' + new Date().toLocaleTimeString() + '] ' + msg;
    box.appendChild(line);
    box.scrollTop = box.scrollHeight;
  }
  function fmt(v, dp, decimals) {
    var n = Number(ethers.formatUnits(v, decimals == null ? 18 : decimals));
    return n.toLocaleString('en-US', { maximumFractionDigits: dp == null ? 6 : dp });
  }
  function fmt6(v) { return (Number(v) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 6 }); }
  function shortAddr(a) { return a ? a.slice(0, 6) + '…' + a.slice(-4) : '—'; }
  function txLink(hash, explorer) { return (explorer || HADRIAN.explorer) + 'tx/' + hash; }
  function hasWallet() {
    if (!window.ethereum) {
      log('connectLog', 'No injected EVM wallet found in this browser. Install MetaMask (or another EVM wallet) to use the DEX.', 'err');
      return false;
    }
    return true;
  }

  // ---------- views / tabs ----------
  function showView(name) {
    document.querySelectorAll('.view').forEach(function (v) { v.classList.remove('active'); });
    var el = $('view-' + name);
    if (el) el.classList.add('active');
    document.querySelectorAll('nav.tabs button').forEach(function (b) {
      b.classList.toggle('active', b.dataset.view === name);
    });
    $('main').classList.toggle('wide', name !== 'swap');
    if (name === 'activity') refreshActivity();
    if (name === 'pools') refreshPublic();
  }
  document.querySelectorAll('nav.tabs button').forEach(function (b) {
    b.addEventListener('click', function () { showView(b.dataset.view); });
  });
  $('bridgeLink').addEventListener('click', function (e) { e.preventDefault(); showView('bridge'); });

  // ---------- contract instances ----------
  function c(name, runner) {
    return new ethers.Contract(ADDR[name], ABI[name], runner || readProvider);
  }
  function sepUsdc(runner) {
    return new ethers.Contract(SEPOLIA_USDC, SEPOLIA_USDC_ABI, runner || sepoliaRead);
  }

  // ---------- read-only refresh (works without a wallet) ----------
  async function refreshPublic() {
    try {
      var tok = tokenFor(lpPoolSym);
      var pool = poolFor(lpPoolSym);
      if (!pool) { $('poolList').innerHTML = '<p class="muted">Pool not deployed yet.</p>'; return; }
      var r = await pool.getReserves();
      $('poolUsdc').textContent = fmt(r[0], 4);
      $('poolBull').textContent = fmt(r[1], 2, tok.decimals);
      $('poolTokenSym').textContent = lpPoolSym;
      $('poolTokenSym2').textContent = lpPoolSym;
      $('lpTokenSym').textContent = lpPoolSym;
      $('lpBullLabel').textContent = lpPoolSym;
      var price = Number(r[1]) > 0
        ? Number(ethers.formatUnits(r[0], 18)) / Number(ethers.formatUnits(r[1], tok.decimals))
        : 0;
      $('poolPrice').textContent = price ? price.toFixed(6) : '—';
      var totalShares = await pool.totalShares();
      $('lpTotal').textContent = fmt(totalShares, 4);
      if (account) {
        var myShares = await pool.shares(account);
        $('lpShares').textContent = fmt(myShares, 4);
        var balTok = await tokenContract(lpPoolSym).balanceOf(account);
        $('swapBullBal').textContent = fmt(balTok, 4, tok.decimals) + ' ' + lpPoolSym;
      }
      renderPoolList();
    } catch (e) {
      console.error('refreshPublic failed', e);
    }
    updateSwapQuote().catch(function () {});
  }

  async function renderPoolList() {
    var box = $('poolList');
    var rows = [];
    for (var i = 0; i < POOL_SYMS.length; i++) {
      var sym = POOL_SYMS[i];
      var tok = tokenFor(sym);
      if (!tok.pool) { rows.push('<div class="pool-row"><b>USDC / ' + sym + '</b><span class="muted">pool not deployed yet</span></div>'); continue; }
      try {
        var p = poolFor(sym);
        var r = await p.getReserves();
        var price = Number(r[1]) > 0
          ? Number(ethers.formatUnits(r[0], 18)) / Number(ethers.formatUnits(r[1], tok.decimals))
          : 0;
        rows.push('<div class="pool-row"><b>USDC / ' + sym + (tok.synthetic ? ' ★' : '') + '</b><span>' +
          fmt(r[0], 4) + ' USDC / ' + fmt(r[1], 2, tok.decimals) + ' ' + sym +
          ' · <span class="muted">1 ' + sym + ' ≈ ' + (price ? price.toFixed(6) : '—') + ' USDC</span></span></div>');
      } catch (e) {
        rows.push('<div class="pool-row"><b>USDC / ' + sym + '</b><span class="muted">could not load reserves</span></div>');
      }
    }
    box.innerHTML = rows.join('');
  }

  async function refreshWallet() {
    if (!account) return;
    try {
      var balH = await readProvider.getBalance(account);
      walletBalances.USDC = balH;
      $('balHadrian').textContent = fmt(balH, 4) + ' USDC';
      for (var i = 0; i < POOL_SYMS.length; i++) {
        var sym = POOL_SYMS[i];
        try {
          walletBalances[sym] = await tokenContract(sym).balanceOf(account);
        } catch (e) { walletBalances[sym] = null; }
      }
      $('balBull').textContent = walletBalances.BULL != null ? fmt(walletBalances.BULL, 4) + ' BULL' : '—';
      var balS = await sepUsdc().balanceOf(account);
      $('balSepolia').textContent = fmt6(balS) + ' USDC';
      updateDirectionUI();
      refreshPublic();
    } catch (e) {
      console.error('refreshWallet failed', e);
    }
  }

  function refreshAll() { refreshPublic(); refreshWallet(); }

  // ---------- connect ----------
  async function connect() {
    if (!hasWallet()) return;
    try {
      browserProvider = new ethers.BrowserProvider(window.ethereum);
      var accounts = await browserProvider.send('eth_requestAccounts', []);
      account = accounts[0];
      signer = await browserProvider.getSigner();
      $('walletStrip').classList.add('show');
      $('walletAddr').textContent = shortAddr(account);
      $('connectBtn').textContent = shortAddr(account);
      ['bridgeBtn', 'addLpBtn', 'removeLpBtn', 'activityMineBtn']
        .forEach(function (id) { $(id).disabled = false; });
      updateSwapMainBtn();
      log('connectLog', 'Connected: ' + account, 'ok');
      await refreshAll();
    } catch (e) {
      log('connectLog', 'Connect failed: ' + (e && e.message ? e.message : e), 'err');
    }
  }

  async function ensureChain(cfg) {
    if (!hasWallet()) throw new Error('no wallet');
    if (!browserProvider) await connect();
    var net = await browserProvider.getNetwork();
    if (Number(net.chainId) === cfg.chainId) return;
    try {
      await window.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: cfg.chainIdHex }] });
    } catch (e) {
      if (e && e.code === 4902) {
        await window.ethereum.request({
          method: 'wallet_addEthereumChain',
          params: [{
            chainId: cfg.chainIdHex, chainName: cfg.name,
            rpcUrls: [cfg.rpc], nativeCurrency: { name: cfg.symbol, symbol: cfg.symbol, decimals: cfg.decimals },
            blockExplorerUrls: [cfg.explorer],
          }],
        });
      } else { throw e; }
    }
    browserProvider = new ethers.BrowserProvider(window.ethereum);
    signer = await browserProvider.getSigner();
    await refreshWallet();
  }

  // ---------- tx helper ----------
  async function sendAndWait(promise, logId, label) {
    log(logId, label + ' — sending, approve in your wallet…');
    var tx = await promise;
    log(logId, label + ' — tx sent: ' + tx.hash + ' (' + txLink(tx.hash) + ')');
    var rc = await tx.wait();
    if (rc.status !== 1) throw new Error(label + ' failed on-chain: ' + tx.hash);
    log(logId, label + ' — confirmed in block ' + rc.blockNumber + ' (gas ' + rc.gasUsed.toString() + ')', 'ok');
    return rc;
  }

  // ---------- swap card ----------
  function payToken() { return paySym; }
  function receiveToken() { return recvSym; }

  // Every pool is USDC-based: exactly one side of a swap must be USDC.
  function enforcePair(changedSide) {
    if (paySym !== 'USDC' && recvSym !== 'USDC') {
      if (changedSide === 'pay') recvSym = 'USDC';
      else paySym = 'USDC';
    } else if (paySym === 'USDC' && recvSym === 'USDC') {
      if (changedSide === 'pay') recvSym = 'BULL';
      else paySym = 'BULL';
    }
  }

  function updateDirectionUI() {
    $('payTokenSel').value = paySym;
    $('receiveTokenSel').value = recvSym;
    var payTok = tokenFor(paySym), recvTok = tokenFor(recvSym);
    $('payDot').className = 'dot ' + payTok.dot;
    $('payDot').textContent = payTok.dotChar;
    $('receiveDot').className = 'dot ' + recvTok.dot;
    $('receiveDot').textContent = recvTok.dotChar;
    $('payBalance').textContent = account && walletBalances[paySym] != null
      ? fmt(walletBalances[paySym], 4, payTok.decimals) + ' ' + paySym : '—';
    $('receiveBalance').textContent = account && walletBalances[recvSym] != null
      ? fmt(walletBalances[recvSym], 4, recvTok.decimals) + ' ' + recvSym : '—';
    updateSwapQuote();
  }

  function flipDirection() {
    var tmp = paySym; paySym = recvSym; recvSym = tmp;
    updateDirectionUI();
    updateSwapMainBtn();
  }

  function updateSwapMainBtn() {
    var btn = $('swapMainBtn');
    if (!account) { btn.textContent = 'Connect wallet'; btn.disabled = false; return; }
    btn.textContent = 'Swap ' + paySym + ' → ' + recvSym;
    btn.disabled = false;
  }

  function currentQuoteAmount() {
    var amt = $('payAmount').value;
    if (!amt || parseFloat(amt) <= 0) return null;
    return ethers.parseUnits(amt, tokenFor(paySym).decimals);
  }

  async function updateSwapQuote() {
    try {
      var amountIn = currentQuoteAmount();
      var pool = poolFor(otherToken());
      if (!amountIn || !pool) {
        $('receiveAmount').value = '';
        $('priceLine').textContent = '1 ' + paySym + ' = — ' + recvSym;
        $('swapMinOut').textContent = pool ? '—' : 'Pool for ' + otherToken() + ' not deployed yet';
        return;
      }
      var r = await pool.getReserves();
      var payIsUsdc = paySym === 'USDC';
      var reserveIn = payIsUsdc ? r[0] : r[1];
      var reserveOut = payIsUsdc ? r[1] : r[0];
      var out = await pool.getAmountOut(amountIn, reserveIn, reserveOut);
      var slip = parseFloat($('slippage').value) || 1;
      var minOut = (out * BigInt(Math.round((100 - slip) * 100))) / 10000n;
      $('receiveAmount').value = fmt(out, 6, tokenFor(recvSym).decimals);
      $('swapMinOut').textContent = fmt(minOut, 6, tokenFor(recvSym).decimals) + ' ' + recvSym;
      $('swapMinOut').dataset.raw = minOut.toString();
      // price line: 1 pay-token = X receive-token (from reserves)
      var unit = ethers.parseUnits('1', tokenFor(paySym).decimals);
      var unitOut = await pool.getAmountOut(unit, reserveIn, reserveOut);
      $('priceLine').textContent = '1 ' + paySym + ' = ' + fmt(unitOut, 6, tokenFor(recvSym).decimals) + ' ' + recvSym;
    } catch (e) {
      $('receiveAmount').value = '';
      $('priceLine').textContent = '1 ' + paySym + ' = — ' + recvSym;
      $('swapMinOut').textContent = '—';
    }
  }

  async function doSwap() {
    if (!account) { await connect(); return; }
    var amountIn = currentQuoteAmount();
    if (!amountIn) { log('swapLog', 'Enter an amount > 0.', 'err'); return; }
    var minOut = BigInt($('swapMinOut').dataset.raw || '0');
    var other = otherToken();
    var poolAddr = tokenFor(other).pool;
    if (!poolAddr) { log('swapLog', 'Pool for ' + other + ' is not deployed yet.', 'err'); return; }
    try {
      await ensureChain(HADRIAN);
      var pool = poolForSigner(other);
      if (paySym === 'USDC') {
        await sendAndWait(pool.swapExactUSDCForBULL(minOut, { value: amountIn }), 'swapLog', 'Swap USDC → ' + other);
      } else {
        await ensureWrapperGrant(paySym, 'swapLog');
        var tok = tokenContract(paySym, signer);
        var allow = await tok.allowance(account, poolAddr);
        if (allow < amountIn) {
          await sendAndWait(tok.approve(poolAddr, amountIn), 'swapLog', 'Approve ' + paySym);
        }
        await sendAndWait(pool.swapExactBULLForUSDC(amountIn, minOut), 'swapLog', 'Swap ' + paySym + ' → USDC');
      }
      await refreshAll();
    } catch (e) {
      log('swapLog', 'Swap error: ' + (e && e.message ? e.message : e), 'err');
    }
  }

  // ---------- bridge (Sepolia -> Hadrian), port of scripts/bridge.mjs ----------
  function setBridgeStep(name, state) {
    document.querySelectorAll('#bridgeSteps li').forEach(function (li) {
      if (li.dataset.step === name) {
        var label = li.textContent.replace(/^[✅⏳]\s*/, '');
        li.textContent = (state === 'done' ? '✅ ' : state === 'active' ? '⏳ ' : '') + label;
        li.style.color = state === 'done' ? 'var(--green)' : state === 'active' ? 'var(--yellow)' : '';
      }
    });
  }

  async function bridge() {
    if (!hasWallet()) return;
    var amountStr = $('bridgeAmount').value;
    var amount = Math.round(parseFloat(amountStr) * 1e6);
    if (!amount || amount <= 0) { log('bridgeLog', 'Enter an amount > 0.', 'err'); return; }
    $('bridgeSteps').style.display = 'block';
    try {
      await ensureChain(SEPOLIA);
      var net = await browserProvider.getNetwork();
      if (Number(net.chainId) !== 11155111) throw new Error('switch to Sepolia first');

      setBridgeStep('quote', 'active');
      log('bridgeLog', 'Requesting quote for ' + amountStr + ' test USDC…');
      var qres = await fetch(BRIDGE_API + '/v1/quote', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          asset: 'USDC', direction: 'to-rome', sourceChain: 'eip155:11155111',
          romeChainId: '200010', amount: String(amount),
          sender: { ethereum: account }, recipient: account,
        }),
      });
      var quote = await qres.json();
      if (!quote.quoteId) throw new Error('quote failed: ' + JSON.stringify(quote).slice(0, 400));
      if (quote.amountIn !== String(amount) || quote.recipient.toLowerCase() !== account.toLowerCase()) {
        throw new Error('quote mismatch — refusing to continue');
      }
      log('bridgeLog', 'Quote ' + quote.quoteId + ': in ' + quote.amountIn + ' out ' + quote.amountOut + ', ETA ~' + quote.etaSeconds + 's', 'ok');
      setBridgeStep('quote', 'done');

      var bal = await sepUsdc().balanceOf(account);
      if (bal < BigInt(amount)) throw new Error('insufficient Sepolia USDC (have ' + fmt6(bal) + ', need ' + amountStr + '). Get more from the Circle faucet.');
      log('bridgeLog', 'Sepolia USDC balance: ' + fmt6(bal));

      setBridgeStep('approve', 'active');
      var burnTx = null;
      for (var i = 0; i < quote.steps[0].unsignedTxs.length; i++) {
        var utx = quote.steps[0].unsignedTxs[i];
        var isBurn = (utx.description || '').indexOf('Burn') !== -1;
        if (isBurn) setBridgeStep('burn', 'active');
        var tx = await signer.sendTransaction({ to: utx.to, data: utx.data, value: BigInt(utx.value || '0') });
        log('bridgeLog', utx.description + ' — tx: ' + tx.hash + ' (' + SEPOLIA.explorer + 'tx/' + tx.hash + ')');
        var rc = await tx.wait();
        if (rc.status !== 1) throw new Error('tx failed: ' + tx.hash);
        log('bridgeLog', utx.description + ' — confirmed block ' + rc.blockNumber, 'ok');
        if (isBurn) { burnTx = tx.hash; setBridgeStep('burn', 'done'); }
      }
      setBridgeStep('approve', 'done');
      if (!burnTx) throw new Error('burn tx not found in quote steps');

      setBridgeStep('sign', 'active');
      var sig = null;
      var authReq = (quote.signatureRequests || [])[0];
      if (authReq) {
        var td = JSON.parse(JSON.stringify(authReq.typedData));
        td.message[authReq.fillFromBurn] = burnTx;
        var domain = { name: td.domain.name, version: td.domain.version, chainId: BigInt(td.domain.chainId), salt: td.domain.salt };
        var types = { SettleAuthorization: td.types.SettleAuthorization };
        var msg = {
          destinationChainId: BigInt(td.message.destinationChainId),
          mint: td.message.mint,
          amount: BigInt(td.message.amount),
          sourceChain: BigInt(td.message.sourceChain),
          sourceTxHash: td.message.sourceTxHash,
          deadline: BigInt(td.message.deadline),
        };
        sig = await signer.signTypedData(domain, types, msg);
        log('bridgeLog', 'SettleAuthorization signed', 'ok');
      }
      setBridgeStep('sign', 'done');

      setBridgeStep('register', 'active');
      var body = { quoteId: quote.quoteId, step1TxHash: burnTx };
      if (sig) body.userSettleSig = sig;
      var tres = await fetch(BRIDGE_API + '/v1/transfers', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      var rec = await tres.json();
      if (!rec.id) throw new Error('transfer register failed: ' + JSON.stringify(rec).slice(0, 400));
      log('bridgeLog', 'Transfer registered: ' + rec.id, 'ok');
      setBridgeStep('register', 'done');

      setBridgeStep('poll', 'active');
      log('bridgeLog', 'Waiting for settlement on Hadrian (~15–20 min). You can keep using the page; this keeps polling.');
      var started = Date.now();
      var poll = async function () {
        try {
          var s = await (await fetch(BRIDGE_API + '/v1/transfers/' + rec.id)).json();
          var st = s.outcome || s.status || s.claimState || 'pending';
          log('bridgeLog', '[' + Math.round((Date.now() - started) / 60000) + 'm] status: ' + st);
          if (st === 'complete' || st === 'completed') {
            setBridgeStep('poll', 'done');
            log('bridgeLog', 'BRIDGE COMPLETE — ' + amountStr + ' test USDC should now be on Hadrian.', 'ok');
            await refreshAll();
            return;
          }
          if (st === 'failed') { setBridgeStep('poll', 'done'); log('bridgeLog', 'BRIDGE FAILED — check transfer ' + rec.id, 'err'); return; }
        } catch (e) { log('bridgeLog', 'poll error (retrying): ' + e.message, 'warn'); }
        if (Date.now() - started > 30 * 60 * 1000) {
          log('bridgeLog', 'Poll timed out after 30m — transfer ' + rec.id + ' may still complete; check the explorer.', 'warn');
          return;
        }
        bridgePollTimer = setTimeout(poll, 60000);
      };
      poll();
    } catch (e) {
      log('bridgeLog', 'Bridge error: ' + (e && e.message ? e.message : e), 'err');
    }
  }

  // ---------- liquidity ----------
  async function addLiquidity() {
    if (!hasWallet()) return;
    var usdc = $('lpUsdc').value, tokAmt = $('lpBull').value;
    if (!usdc || !tokAmt || parseFloat(usdc) <= 0 || parseFloat(tokAmt) <= 0) {
      log('lpLog', 'Enter USDC and ' + lpPoolSym + ' amounts > 0.', 'err'); return;
    }
    var tok = tokenFor(lpPoolSym);
    if (!tok.pool) { log('lpLog', 'Pool for ' + lpPoolSym + ' is not deployed yet.', 'err'); return; }
    try {
      await ensureChain(HADRIAN);
      await ensureWrapperGrant(lpPoolSym, 'lpLog');
      var token = tokenContract(lpPoolSym, signer);
      var pool = poolForSigner(lpPoolSym);
      var tokWei = ethers.parseUnits(tokAmt, tok.decimals);
      var usdcWei = ethers.parseUnits(usdc, 18);
      var allow = await token.allowance(account, tok.pool);
      if (allow < tokWei) {
        await sendAndWait(token.approve(tok.pool, tokWei), 'lpLog', 'Approve ' + lpPoolSym);
      }
      await sendAndWait(pool.addLiquidity(tokWei, { value: usdcWei }), 'lpLog', 'Add liquidity (USDC/' + lpPoolSym + ')');
      await refreshAll();
    } catch (e) {
      log('lpLog', 'Add liquidity error: ' + (e && e.message ? e.message : e), 'err');
    }
  }

  async function removeLiquidity() {
    if (!hasWallet()) return;
    var sh = $('lpRemove').value;
    if (!sh || parseFloat(sh) <= 0) { log('lpLog', 'Enter LP shares > 0.', 'err'); return; }
    if (!tokenFor(lpPoolSym).pool) { log('lpLog', 'Pool for ' + lpPoolSym + ' is not deployed yet.', 'err'); return; }
    try {
      await ensureChain(HADRIAN);
      var pool = poolForSigner(lpPoolSym);
      await sendAndWait(pool.removeLiquidity(ethers.parseUnits(sh, 18)), 'lpLog', 'Remove liquidity (USDC/' + lpPoolSym + ')');
      await refreshAll();
    } catch (e) {
      log('lpLog', 'Remove liquidity error: ' + (e && e.message ? e.message : e), 'err');
    }
  }

  // ---------- activity (recent on-chain events) ----------
  // ---------- activity: wallet history (swaps + liquidity, last 20,000 blocks) ----------
  var activityItems = [];
  var activityFilter = null; // null = all wallets, 'mine' = connected wallet, or a lowercase address

  function activityWalletOf(e) {
    var a = (e.args.trader || e.args.provider || '');
    return String(a).toLowerCase();
  }

  function renderActivity() {
    var list = $('activityList');
    var summary = $('activitySummary');
    var walletsBox = $('activityWallets');
    if (!activityItems.length) {
      summary.textContent = '';
      walletsBox.innerHTML = '';
      list.innerHTML = '<p class="muted">No Bull Rome activity in the last 20,000 blocks. Be the first — make a swap or add liquidity.</p>';
      return;
    }
    // wallet summary: address -> tx count, most active first
    var counts = {};
    activityItems.forEach(function (it) { counts[it.wallet] = (counts[it.wallet] || 0) + 1; });
    var wallets = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; });
    summary.textContent = wallets.length + ' wallet' + (wallets.length === 1 ? '' : 's') + ' · ' + activityItems.length + ' transactions (last 20,000 blocks)';
    walletsBox.innerHTML = wallets.slice(0, 20).map(function (w) {
      var active = activityFilter && activityFilter !== 'mine' && activityFilter === w ? ' active' : '';
      var mine = account && w === account.toLowerCase() ? ' ★' : '';
      return '<button type="button" class="wallet-chip' + active + '" data-wallet="' + w + '">' + shortAddr(w) + mine + ' <span class="count">' + counts[w] + '</span></button>';
    }).join('');
    walletsBox.querySelectorAll('.wallet-chip').forEach(function (chip) {
      chip.addEventListener('click', function () {
        activityFilter = activityFilter === chip.dataset.wallet ? null : chip.dataset.wallet;
        $('activitySearch').value = '';
        renderActivity();
      });
    });
    // apply filter: search text wins, then chip / mine selection
    var search = $('activitySearch').value.trim().toLowerCase();
    var shown = activityItems;
    if (search) {
      shown = activityItems.filter(function (it) { return it.wallet.indexOf(search) !== -1; });
    } else if (activityFilter === 'mine') {
      if (!account) { list.innerHTML = '<p class="muted">Connect a wallet to see your own activity.</p>'; return; }
      shown = activityItems.filter(function (it) { return it.wallet === account.toLowerCase(); });
    } else if (activityFilter) {
      shown = activityItems.filter(function (it) { return it.wallet === activityFilter; });
    }
    if (!shown.length) {
      list.innerHTML = '<p class="muted">No transactions from this wallet in the last 20,000 blocks.</p>';
      return;
    }
    list.innerHTML = shown.slice(0, 30).map(function (it) {
      return '<div class="activity-item"><div>' + it.text + '</div><div class="t">Block ' + it.block + ' · <a href="' + HADRIAN.explorer + 'tx/' + it.hash + '" target="_blank" rel="noopener">' + shortAddr(it.hash) + '</a></div></div>';
    }).join('');
  }

  async function refreshActivity() {
    var list = $('activityList');
    list.innerHTML = '<p class="muted">Loading recent events…</p>';
    try {
      var latest = await readProvider.getBlockNumber();
      var from = Math.max(0, latest - 20000);
      var items = [];
      for (var i = 0; i < POOL_SYMS.length; i++) {
        var sym = POOL_SYMS[i];
        var tok = tokenFor(sym);
        if (!tok.pool) continue;
        var pool = poolFor(sym);
        var results = await Promise.all([
          pool.queryFilter(pool.filters.Swapped, from, 'latest'),
          pool.queryFilter(pool.filters.LiquidityAdded, from, 'latest'),
          pool.queryFilter(pool.filters.LiquidityRemoved, from, 'latest'),
        ]);
        results[0].forEach(function (e) {
          items.push({ block: e.blockNumber, wallet: activityWalletOf(e), text: 'Swap: ' + (e.args.usdcIn ? fmt(e.args.amountIn, 4) + ' USDC → ' + fmt(e.args.amountOut, 2, tok.decimals) + ' ' + sym : fmt(e.args.amountIn, 2, tok.decimals) + ' ' + sym + ' → ' + fmt(e.args.amountOut, 4) + ' USDC') + ' by ' + shortAddr(e.args.trader), hash: e.transactionHash });
        });
        results[1].forEach(function (e) {
          items.push({ block: e.blockNumber, wallet: activityWalletOf(e), text: 'Liquidity added: ' + fmt(e.args.usdc, 4) + ' USDC + ' + fmt(e.args.bull, 2, tok.decimals) + ' ' + sym + ' by ' + shortAddr(e.args.provider), hash: e.transactionHash });
        });
        results[2].forEach(function (e) {
          items.push({ block: e.blockNumber, wallet: activityWalletOf(e), text: 'Liquidity removed: ' + fmt(e.args.usdc, 4) + ' USDC + ' + fmt(e.args.bull, 2, tok.decimals) + ' ' + sym + ' by ' + shortAddr(e.args.provider), hash: e.transactionHash });
        });
      }
      items.sort(function (a, b) { return b.block - a.block; });
      activityItems = items;
      renderActivity();
    } catch (e) {
      list.innerHTML = '<p class="muted">Could not load recent events (' + (e.message || e) + '). Try again.</p>';
      log('activityLog', 'Activity load error: ' + (e && e.message ? e.message : e), 'err');
    }
  }

  // ---------- contract list ----------
  function renderContracts() {
    var entries = [
      ['BullToken (BULL)', ADDR.BullToken],
      ['BullPool (USDC/BULL)', ADDR.BullPool],
      ['wETH (Rome ETH, bridged)', ADDR.WETH],
      ['BullPool (USDC/wETH)', ADDR.BullPoolWETH],
      ['TSOL (Test SOL ★ synthetic)', ADDR.TSOL],
      ['BullPool (USDC/TSOL)', ADDR.BullPoolTSOL],
      ['TUSDC (Test USDC ★ synthetic)', ADDR.TUSDC],
      ['BullPool (USDC/TUSDC)', ADDR.BullPoolTUSDC],
    ];
    var html = '';
    entries.forEach(function (en) {
      if (!en[1]) return;
      html += '<div class="stat"><span>' + en[0] + '</span><b class="mono"><a href="' + HADRIAN.explorer + 'address/' + en[1] + '" target="_blank" rel="noopener">' + en[1] + '</a></b></div>';
    });
    $('contractList').innerHTML = html;
  }

  // ---------- wire up ----------
  $('connectBtn').addEventListener('click', connect);
  $('swapMainBtn').addEventListener('click', doSwap);
  $('flipBtn').addEventListener('click', function () { flipDirection(); });
  $('payTokenSel').addEventListener('change', function () {
    paySym = $('payTokenSel').value;
    enforcePair('pay');
    updateDirectionUI();
    updateSwapMainBtn();
  });
  $('receiveTokenSel').addEventListener('change', function () {
    recvSym = $('receiveTokenSel').value;
    enforcePair('receive');
    updateDirectionUI();
    updateSwapMainBtn();
  });
  $('lpPoolSel').addEventListener('change', function () {
    lpPoolSym = $('lpPoolSel').value;
    refreshPublic();
  });
  $('payAmount').addEventListener('input', updateSwapQuote);
  $('slippage').addEventListener('input', updateSwapQuote);
  $('maxBtn').addEventListener('click', function () {
    if (!account) return;
    var bal = walletBalances[paySym];
    if (bal != null) { $('payAmount').value = ethers.formatUnits(bal, tokenFor(paySym).decimals); updateSwapQuote(); }
  });
  // If a pool address is ever null (pool not deployed), disable its options
  // so nobody can quote against a missing pool.
  if (!ADDR.BullPoolWETH) {
    ['payTokenSel', 'receiveTokenSel', 'lpPoolSel'].forEach(function (id) {
      var sel = $(id);
      for (var i = 0; i < sel.options.length; i++) {
        if (sel.options[i].value === 'wETH') {
          sel.options[i].disabled = true;
          sel.options[i].textContent = 'wETH (soon)';
        }
      }
    });
  }
  $('bridgeBtn').addEventListener('click', bridge);
  $('addLpBtn').addEventListener('click', addLiquidity);
  $('removeLpBtn').addEventListener('click', removeLiquidity);
  $('activityRefresh').addEventListener('click', refreshActivity);
  $('activityAllBtn').addEventListener('click', function () {
    activityFilter = null;
    $('activitySearch').value = '';
    renderActivity();
  });
  $('activityMineBtn').addEventListener('click', function () {
    if (!account) { log('activityLog', 'Connect a wallet first to see your own activity.', 'err'); return; }
    activityFilter = 'mine';
    $('activitySearch').value = '';
    renderActivity();
  });
  $('activitySearch').addEventListener('input', function () {
    activityFilter = null;
    renderActivity();
  });

  if (window.ethereum) {
    window.ethereum.on('accountsChanged', function (accs) {
      account = accs[0] || null;
      if (account) { connect(); } else {
        $('walletStrip').classList.remove('show');
        $('connectBtn').textContent = 'Connect wallet';
        updateSwapMainBtn();
      }
    });
    window.ethereum.on('chainChanged', function () { if (account) connect(); });
  }

  renderContracts();
  updateDirectionUI();
  updateSwapMainBtn();
  refreshPublic();
  setInterval(refreshPublic, 30000);
})();
