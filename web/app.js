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
  var swapDir = 'usdc-bull'; // or 'bull-usdc'
  var bridgePollTimer = null;
  var walletBalances = { usdc: null, bull: null };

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
  function fmt(v, dp) {
    var n = Number(ethers.formatUnits(v, 18));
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
      var pool = c('BullPool');
      var r = await pool.getReserves();
      $('poolUsdc').textContent = fmt(r[0], 4);
      $('poolBull').textContent = fmt(r[1], 2);
      var price = Number(r[1]) > 0 ? Number(ethers.formatUnits(r[0], 18)) / Number(ethers.formatUnits(r[1], 18)) : 0;
      $('poolPrice').textContent = price ? price.toFixed(6) : '—';
      var totalShares = await pool.totalShares();
      $('lpTotal').textContent = fmt(totalShares, 4);

      var vault = c('BullVault');
      $('vaultTotal').textContent = fmt(await vault.totalDeposited(), 4) + ' USDC';

      var board = c('BullBoard');
      var q = await board.getQuote('ROME/USDC');
      $('boardPrice').textContent = q[0] > 0n
        ? (Number(q[0]) / 1e6).toFixed(6) + ' USDC (by ' + shortAddr(q[2]) + ')'
        : 'no quote yet';
      $('boardCount').textContent = (await board.quoteCount()).toString();
    } catch (e) {
      console.error('refreshPublic failed', e);
    }
    updateSwapQuote().catch(function () {});
  }

  async function refreshWallet() {
    if (!account) return;
    try {
      var balH = await readProvider.getBalance(account);
      var bull = c('BullToken');
      var balB = await bull.balanceOf(account);
      walletBalances.usdc = balH;
      walletBalances.bull = balB;
      $('balHadrian').textContent = fmt(balH, 4) + ' USDC';
      $('balBull').textContent = fmt(balB, 4) + ' BULL';
      $('swapBullBal').textContent = fmt(balB, 4) + ' BULL';
      var balS = await sepUsdc().balanceOf(account);
      $('balSepolia').textContent = fmt6(balS) + ' USDC';
      var pool = c('BullPool');
      var myShares = await pool.shares(account);
      $('lpShares').textContent = fmt(myShares, 4);
      var vault = c('BullVault');
      $('vaultMine').textContent = fmt(await vault.balanceOf(account), 4) + ' USDC';
      updateDirectionUI();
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
      ['bridgeBtn', 'vaultDepositBtn', 'vaultWithdrawBtn', 'boardPostBtn', 'addLpBtn', 'removeLpBtn']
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
  function payToken() { return swapDir === 'usdc-bull' ? 'USDC' : 'BULL'; }
  function receiveToken() { return swapDir === 'usdc-bull' ? 'BULL' : 'USDC'; }

  function updateDirectionUI() {
    $('payTokenSym').textContent = payToken();
    $('receiveTokenSym').textContent = receiveToken();
    document.querySelector('#payTokenBtn .dot').className = 'dot ' + payToken().toLowerCase();
    document.querySelector('#receiveTokenBtn .dot').className = 'dot ' + receiveToken().toLowerCase();
    document.querySelector('#payTokenBtn .dot').textContent = payToken() === 'USDC' ? '$' : '🐂';
    document.querySelector('#receiveTokenBtn .dot').textContent = receiveToken() === 'USDC' ? '$' : '🐂';
    $('payBalance').textContent = account
      ? (swapDir === 'usdc-bull' ? fmt(walletBalances.usdc || 0n, 4) + ' USDC' : fmt(walletBalances.bull || 0n, 4) + ' BULL')
      : '—';
    $('receiveBalance').textContent = account
      ? (swapDir === 'usdc-bull' ? fmt(walletBalances.bull || 0n, 4) + ' BULL' : fmt(walletBalances.usdc || 0n, 4) + ' USDC')
      : '—';
    updateSwapQuote();
  }

  function flipDirection() {
    swapDir = swapDir === 'usdc-bull' ? 'bull-usdc' : 'usdc-bull';
    updateDirectionUI();
  }

  function updateSwapMainBtn() {
    var btn = $('swapMainBtn');
    if (!account) { btn.textContent = 'Connect wallet'; btn.disabled = false; return; }
    btn.textContent = 'Swap ' + payToken() + ' → ' + receiveToken();
    btn.disabled = false;
  }

  function currentQuoteAmount() {
    var amt = $('payAmount').value;
    if (!amt || parseFloat(amt) <= 0) return null;
    return ethers.parseUnits(amt, 18);
  }

  async function updateSwapQuote() {
    try {
      var amountIn = currentQuoteAmount();
      if (!amountIn) {
        $('receiveAmount').value = '';
        $('priceLine').textContent = '1 ' + payToken() + ' = — ' + receiveToken();
        $('swapMinOut').textContent = '—';
        return;
      }
      var pool = c('BullPool');
      var r = await pool.getReserves();
      var reserveIn = swapDir === 'usdc-bull' ? r[0] : r[1];
      var reserveOut = swapDir === 'usdc-bull' ? r[1] : r[0];
      var out = await pool.getAmountOut(amountIn, reserveIn, reserveOut);
      var slip = parseFloat($('slippage').value) || 1;
      var minOut = (out * BigInt(Math.round((100 - slip) * 100))) / 10000n;
      $('receiveAmount').value = fmt(out, 6);
      $('swapMinOut').textContent = fmt(minOut, 6) + ' ' + receiveToken();
      $('swapMinOut').dataset.raw = minOut.toString();
      // price line: 1 pay-token = X receive-token (from reserves)
      var unit = ethers.parseUnits('1', 18);
      var unitOut = await pool.getAmountOut(unit, reserveIn, reserveOut);
      $('priceLine').textContent = '1 ' + payToken() + ' = ' + fmt(unitOut, 6) + ' ' + receiveToken();
    } catch (e) {
      $('receiveAmount').value = '';
      $('priceLine').textContent = '1 ' + payToken() + ' = — ' + receiveToken();
      $('swapMinOut').textContent = '—';
    }
  }

  async function doSwap() {
    if (!account) { await connect(); return; }
    var amountIn = currentQuoteAmount();
    if (!amountIn) { log('swapLog', 'Enter an amount > 0.', 'err'); return; }
    var minOut = BigInt($('swapMinOut').dataset.raw || '0');
    try {
      await ensureChain(HADRIAN);
      var pool = c('BullPool', signer);
      if (swapDir === 'usdc-bull') {
        await sendAndWait(pool.swapExactUSDCForBULL(minOut, { value: amountIn }), 'swapLog', 'Swap USDC → BULL');
      } else {
        var bull = c('BullToken', signer);
        var allow = await bull.allowance(account, ADDR.BullPool);
        if (allow < amountIn) {
          await sendAndWait(bull.approve(ADDR.BullPool, amountIn), 'swapLog', 'Approve BULL');
        }
        await sendAndWait(pool.swapExactBULLForUSDC(amountIn, minOut), 'swapLog', 'Swap BULL → USDC');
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
    var usdc = $('lpUsdc').value, bullAmt = $('lpBull').value;
    if (!usdc || !bullAmt || parseFloat(usdc) <= 0 || parseFloat(bullAmt) <= 0) {
      log('lpLog', 'Enter USDC and BULL amounts > 0.', 'err'); return;
    }
    try {
      await ensureChain(HADRIAN);
      var bull = c('BullToken', signer);
      var pool = c('BullPool', signer);
      var bullWei = ethers.parseUnits(bullAmt, 18);
      var usdcWei = ethers.parseUnits(usdc, 18);
      var allow = await bull.allowance(account, ADDR.BullPool);
      if (allow < bullWei) {
        await sendAndWait(bull.approve(ADDR.BullPool, bullWei), 'lpLog', 'Approve BULL');
      }
      await sendAndWait(pool.addLiquidity(bullWei, { value: usdcWei }), 'lpLog', 'Add liquidity');
      await refreshAll();
    } catch (e) {
      log('lpLog', 'Add liquidity error: ' + (e && e.message ? e.message : e), 'err');
    }
  }

  async function removeLiquidity() {
    if (!hasWallet()) return;
    var sh = $('lpRemove').value;
    if (!sh || parseFloat(sh) <= 0) { log('lpLog', 'Enter LP shares > 0.', 'err'); return; }
    try {
      await ensureChain(HADRIAN);
      var pool = c('BullPool', signer);
      await sendAndWait(pool.removeLiquidity(ethers.parseUnits(sh, 18)), 'lpLog', 'Remove liquidity');
      await refreshAll();
    } catch (e) {
      log('lpLog', 'Remove liquidity error: ' + (e && e.message ? e.message : e), 'err');
    }
  }

  // ---------- vault ----------
  async function vaultDeposit() {
    if (!hasWallet()) return;
    var amt = $('vaultAmount').value;
    if (!amt || parseFloat(amt) <= 0) { log('vaultLog', 'Enter an amount > 0.', 'err'); return; }
    try {
      await ensureChain(HADRIAN);
      var vault = c('BullVault', signer);
      await sendAndWait(vault.deposit({ value: ethers.parseUnits(amt, 18) }), 'vaultLog', 'Vault deposit');
      await refreshAll();
    } catch (e) {
      log('vaultLog', 'Deposit error: ' + (e && e.message ? e.message : e), 'err');
    }
  }

  async function vaultWithdraw() {
    if (!hasWallet()) return;
    var amt = $('vaultAmount').value;
    if (!amt || parseFloat(amt) <= 0) { log('vaultLog', 'Enter an amount > 0.', 'err'); return; }
    try {
      await ensureChain(HADRIAN);
      var vault = c('BullVault', signer);
      await sendAndWait(vault.withdraw(ethers.parseUnits(amt, 18)), 'vaultLog', 'Vault withdraw');
      await refreshAll();
    } catch (e) {
      log('vaultLog', 'Withdraw error: ' + (e && e.message ? e.message : e), 'err');
    }
  }

  // ---------- board ----------
  async function postQuote() {
    if (!hasWallet()) return;
    var symbol = $('boardSymbol').value.trim();
    var price = $('boardPriceInput').value;
    if (!symbol || !price || parseFloat(price) <= 0) { log('boardLog', 'Enter a symbol and a price > 0.', 'err'); return; }
    try {
      await ensureChain(HADRIAN);
      var board = c('BullBoard', signer);
      var price6 = BigInt(Math.round(parseFloat(price) * 1e6));
      await sendAndWait(board.postQuote(symbol, price6), 'boardLog', 'Post quote ' + symbol + ' = ' + price);
      await refreshAll();
    } catch (e) {
      log('boardLog', 'Post quote error: ' + (e && e.message ? e.message : e), 'err');
    }
  }

  // ---------- activity (recent on-chain events) ----------
  async function refreshActivity() {
    var list = $('activityList');
    list.innerHTML = '<p class="muted">Loading recent events…</p>';
    try {
      var latest = await readProvider.getBlockNumber();
      var from = Math.max(0, latest - 20000);
      var pool = c('BullPool');
      var vault = c('BullVault');
      var board = c('BullBoard');
      var results = await Promise.all([
        pool.queryFilter(pool.filters.Swapped, from, 'latest'),
        pool.queryFilter(pool.filters.LiquidityAdded, from, 'latest'),
        pool.queryFilter(pool.filters.LiquidityRemoved, from, 'latest'),
        vault.queryFilter(vault.filters.Deposited, from, 'latest'),
        vault.queryFilter(vault.filters.Withdrawn, from, 'latest'),
        board.queryFilter(board.filters.Quoted, from, 'latest'),
      ]);
      var items = [];
      results[0].forEach(function (e) {
        items.push({ block: e.blockNumber, text: 'Swap: ' + (e.args.usdcIn ? fmt(e.args.amountIn, 4) + ' USDC → ' + fmt(e.args.amountOut, 2) + ' BULL' : fmt(e.args.amountIn, 2) + ' BULL → ' + fmt(e.args.amountOut, 4) + ' USDC') + ' by ' + shortAddr(e.args.trader), hash: e.transactionHash });
      });
      results[1].forEach(function (e) {
        items.push({ block: e.blockNumber, text: 'Liquidity added: ' + fmt(e.args.usdc, 4) + ' USDC + ' + fmt(e.args.bull, 2) + ' BULL by ' + shortAddr(e.args.provider), hash: e.transactionHash });
      });
      results[2].forEach(function (e) {
        items.push({ block: e.blockNumber, text: 'Liquidity removed: ' + fmt(e.args.usdc, 4) + ' USDC + ' + fmt(e.args.bull, 2) + ' BULL by ' + shortAddr(e.args.provider), hash: e.transactionHash });
      });
      results[3].forEach(function (e) {
        items.push({ block: e.blockNumber, text: 'Vault deposit: ' + fmt(e.args.amount, 4) + ' USDC by ' + shortAddr(e.args.user), hash: e.transactionHash });
      });
      results[4].forEach(function (e) {
        items.push({ block: e.blockNumber, text: 'Vault withdraw: ' + fmt(e.args.amount, 4) + ' USDC by ' + shortAddr(e.args.user), hash: e.transactionHash });
      });
      results[5].forEach(function (e) {
        items.push({ block: e.blockNumber, text: 'Quote: ' + e.args.symbol + ' = ' + (Number(e.args.price) / 1e6) + ' by ' + shortAddr(e.args.poster), hash: e.transactionHash });
      });
      items.sort(function (a, b) { return b.block - a.block; });
      if (!items.length) {
        list.innerHTML = '<p class="muted">No Bull Rome activity in the last 20,000 blocks. Be the first — make a swap, add liquidity, or post a quote.</p>';
        return;
      }
      list.innerHTML = items.slice(0, 30).map(function (it) {
        return '<div class="activity-item"><div>' + it.text + '</div><div class="t">Block ' + it.block + ' · <a href="' + HADRIAN.explorer + 'tx/' + it.hash + '" target="_blank" rel="noopener">' + shortAddr(it.hash) + '</a></div></div>';
      }).join('');
    } catch (e) {
      list.innerHTML = '<p class="muted">Could not load recent events (' + (e.message || e) + '). Try again.</p>';
      log('activityLog', 'Activity load error: ' + (e && e.message ? e.message : e), 'err');
    }
  }

  // ---------- contract list ----------
  function renderContracts() {
    var names = ['HelloRome', 'BullVault', 'BullBoard', 'BullToken', 'BullPool'];
    var html = '';
    names.forEach(function (n) {
      var a = ADDR[n];
      html += '<div class="stat"><span>' + n + '</span><b class="mono"><a href="' + HADRIAN.explorer + 'address/' + a + '" target="_blank" rel="noopener">' + a + '</a></b></div>';
    });
    $('contractList').innerHTML = html;
  }

  // ---------- wire up ----------
  $('connectBtn').addEventListener('click', connect);
  $('swapMainBtn').addEventListener('click', doSwap);
  $('flipBtn').addEventListener('click', flipDirection);
  $('payTokenBtn').addEventListener('click', flipDirection);
  $('receiveTokenBtn').addEventListener('click', flipDirection);
  $('payAmount').addEventListener('input', updateSwapQuote);
  $('slippage').addEventListener('input', updateSwapQuote);
  $('maxBtn').addEventListener('click', function () {
    if (!account) return;
    var bal = swapDir === 'usdc-bull' ? walletBalances.usdc : walletBalances.bull;
    if (bal != null) { $('payAmount').value = ethers.formatUnits(bal, 18); updateSwapQuote(); }
  });
  $('bridgeBtn').addEventListener('click', bridge);
  $('addLpBtn').addEventListener('click', addLiquidity);
  $('removeLpBtn').addEventListener('click', removeLiquidity);
  $('vaultDepositBtn').addEventListener('click', vaultDeposit);
  $('vaultWithdrawBtn').addEventListener('click', vaultWithdraw);
  $('boardPostBtn').addEventListener('click', postQuote);
  $('activityRefresh').addEventListener('click', refreshActivity);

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
