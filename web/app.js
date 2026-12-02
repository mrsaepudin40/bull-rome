/* Bull Rome — Testnet DEX (Hadrian, Chain ID 200010).
 * Plain JS + ethers v6 (UMD from CDN). No build step. All actions are real
 * on-chain calls; every transaction shows its hash and waits for confirmation.
 * Testnet only — no real value.
 */
(function () {
  'use strict';

  var APP_VERSION = '20261202-wsol-seeded'; // bump on every deploy; logged on each swap so the log proves which code ran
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
  // Same-origin proxy: the Worker at /api/bridge/* forwards to the Rome
  // Bridge API. The bridge API sends no CORS headers, so a browser fetch to
  // it directly always fails ("Failed to fetch"); the proxy fixes that.
  var BRIDGE_API = '/api/bridge';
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
  var sepoliaUsdcBal = null; // BigInt, 6dp Sepolia USDC balance of the EVM wallet
  var solLamportsBal = null; // number, lamports in the connected Solana wallet
  var solUsdc6Bal = null; // BigInt, devnet USDC (6dp) in the connected Solana wallet's ATA
  var walletBalances = { USDC: null, BULL: null, wETH: null, TSOL: null, TUSDC: null, USDT: null, tROME: null, wBTC: null, wUSDC: null, wSOL: null };

  // ---------- token registry (all pools are USDC-based) ----------
  // wETH is the real Rome wrapper (bridged via Wormhole); TSOL/TUSDC are
  // synthetic test tokens, clearly labeled, until real wSOL/wUSDC are bridged.
  // USDT, tROME, wBTC, wUSDC, wSOL are real bridged wrappers (2 Dec 2026) — their
  // pools are deployed but NOT seeded yet, so they show as "(no liquidity)".
  var TOKENS = {
    USDC:  { symbol: 'USDC',  address: null,            decimals: 18, pool: null,              dot: 'usdc',  dotChar: '$',  synthetic: false },
    BULL:  { symbol: 'BULL',  address: ADDR.BullToken,  decimals: 18, pool: ADDR.BullPool,     dot: 'bull',  dotChar: '🐂', synthetic: false },
    wETH:  { symbol: 'wETH',  address: ADDR.WETH,       decimals: 8,  pool: ADDR.BullPoolWETH, dot: 'weth',  dotChar: 'Ξ',  synthetic: false },
    TSOL:  { symbol: 'TSOL',  address: ADDR.TSOL,       decimals: 18, pool: ADDR.BullPoolTSOL, dot: 'tsol',  dotChar: '◎',  synthetic: true },
    TUSDC: { symbol: 'TUSDC', address: ADDR.TUSDC,      decimals: 18, pool: ADDR.BullPoolTUSDC, dot: 'tusdc', dotChar: '$',  synthetic: true },
    USDT:  { symbol: 'USDT',  address: ADDR.USDT,       decimals: 6,  pool: ADDR.BullPoolUSDT, dot: 'usdt',  dotChar: '₮',  synthetic: false },
    tROME: { symbol: 'tROME', address: ADDR.TROME,      decimals: 9,  pool: ADDR.BullPoolTROME, dot: 'trome', dotChar: 'R',  synthetic: false },
    wBTC:  { symbol: 'wBTC',  address: ADDR.WBTC,       decimals: 9,  pool: ADDR.BullPoolWBTC, dot: 'wbtc',  dotChar: '₿',  synthetic: false },
    wUSDC: { symbol: 'wUSDC', address: ADDR.WUSDC,      decimals: 6,  pool: ADDR.BullPoolWUSDC, dot: 'wusdc', dotChar: '◈',  synthetic: false },
    wSOL:  { symbol: 'wSOL',  address: ADDR.WSOL,       decimals: 9,  pool: ADDR.BullPoolWSOL, dot: 'wsol',  dotChar: '◎',  synthetic: false },
  };
  var POOL_SYMS = ['BULL', 'wETH', 'TSOL', 'TUSDC', 'USDT', 'tROME', 'wBTC', 'wUSDC', 'wSOL'];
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

  // ---------- Rome SPL wrapper one-time grant (real wrappers only) ----------
  // The real wrappers move a user's tokens as their SPL delegate. Without
  // this grant every transfer/transferFrom reverts with SPL error 0x4
  // (OwnerMismatch) — see docs.rome.builders/core-concepts/token-interop.
  // The grant is one call to the HelperProgram precompile (0xFF..09):
  // approve_spl(wrapper, 2^64-1, mint). Check with isEnabled(user).
  // BULL/TSOL/TUSDC are plain Hadrian ERC-20s, NOT SPL wrappers — no grant.
  var HELPER_PRECOMPILE = '0xFF00000000000000000000000000000000000009';
  var HELPER_ABI = ['function approve_spl(address spender, uint64 amount, bytes32 mint) external'];
  var WRAPPER_ABI = [
    'function isEnabled(address user) view returns (bool)',
    'function mint_id() view returns (bytes32)',
  ];
  var SPL_WRAPPER_SYMS = ['wETH', 'USDT', 'tROME', 'wBTC', 'wUSDC', 'wSOL'];
  var SPL_WRAPPER_ADDR_KEY = { wETH: 'WETH', USDT: 'USDT', tROME: 'TROME', wBTC: 'WBTC', wUSDC: 'WUSDC', wSOL: 'WSOL' };
  function isSplWrapper(sym) { return SPL_WRAPPER_SYMS.indexOf(sym) !== -1; }
  async function ensureWrapperGrant(sym, logId) {
    if (!isSplWrapper(sym) || !account) return;
    var wrapAddr = ADDR[SPL_WRAPPER_ADDR_KEY[sym]];
    var wrap = new ethers.Contract(wrapAddr, WRAPPER_ABI, readProvider);
    if (await wrap.isEnabled(account)) return;
    var mint = await wrap.mint_id();
    log(logId, sym + ' needs a one-time on-chain grant (Rome SPL wrapper) — approve in your wallet…');
    var helper = new ethers.Contract(HELPER_PRECOMPILE, HELPER_ABI, signer);
    await sendAndWait(
      helper.approve_spl(wrapAddr, 18446744073709551615n, mint, { gasLimit: 500000 }),
      logId, 'Enable ' + sym + ' (one-time grant)');
  }

  // ---------- Solana lane (Phantom/Solflare) — Rome's legacy lane ----------
  // A Solana wallet drives the same BullPool contracts with no EVM key:
  // on-chain msg.sender is the wallet's synthetic address
  // (keccak256(pubkey)[12:]). Value + gas flow through the synthetic's USDC
  // ATA via a fund leg; leftovers are swept back after the swap. Uses the
  // official @rome-protocol/sdk v0.7.0 (vendored, web/rome-sdk.bundle.js).
  // Chain facts from the SDK's own example (examples/solana-lane-v1.mjs):
  // proxy https://hadrian.testnet.romeprotocol.xyz/, program
  // RPTWwELXAY4KC9ZPHhaxp7Sq1hHtU3HNEgLbSegCcWf, chain 200010.
  // Legacy lane (not V1): Phantom does not sign Solana v1 transactions on
  // devnet yet (SDK AGENTS.md rule 6), so the legacy submitRomeTxSolanaLane
  // path is used — it also auto-provisions the synthetic PDA on first use.
  var ROME_SOL = {
    proxyUrl: 'https://hadrian.testnet.romeprotocol.xyz/',
    programId: 'RPTWwELXAY4KC9ZPHhaxp7Sq1hHtU3HNEgLbSegCcWf',
    chainId: 200010,
    solanaRpc: 'https://api.devnet.solana.com',
    usdcMint: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU', // devnet USDC (6dp), per Rome Bridge API /v1/tokens
  };
  // --- Solana-lane gas sizing (the OutOfFund fix, 2 Dec 2026) ---
  // sizeSolanaLaneFee falls back to a 250M gas ceiling whenever
  // eth_estimateGas fails — and it ALWAYS fails for a synthetic sender
  // (the Rome emulator rejects synthetic senders). The program checks the
  // synthetic's balance against value + gasLimit x gasPrice BEFORE it
  // executes, so the 250M ceiling reserves ~18.8 USDC at ~75 gwei and a
  // 0.6 USDC synthetic fails with AtomicTxFailed(OutOfFund) — exactly the
  // error in Phantom's simulation log for the 0.1 USDC swap. A BullPool
  // swap realistically costs ~600k gas (a BULL transfer to a fresh holder
  // alone measures 540,451 on Hadrian), so override the limit: 2M for pool
  // swaps (~3x margin), 1M for single storage writes (approve / grant /
  // sweep). The fund leg is sized from the real fee, not a fixed buffer.
  var LANE_GAS_SWAP = 2000000n;
  var LANE_GAS_SIMPLE = 1000000n;
  var LANE_FEE_MARGIN_6DP = 10000n; // 0.01 USDC extra buffer on the fund leg
  async function laneFee(to, data, value, gasLimit) {
    var fee = await window.RomeSDK.sizeSolanaLaneFee(ROME_SOL.proxyUrl, {
      from: solSynthetic, to: to, data: data,
      value: value !== undefined ? '0x' + value.toString(16) : undefined,
    });
    fee.gasLimit = gasLimit; // override the 250M fallback ceiling
    return fee;
  }
  function laneFeeCost6dp(fee) {
    return (fee.gasLimit * fee.maxFeePerGas) / 1000000000000n; // wei (18dp) -> 6dp
  }
  var solConn = null;      // RomeSDK.Connection
  var solWallet = null;    // window.solana provider (Phantom/Solflare)
  var solPubkey = null;    // RomeSDK.PublicKey (re-wrapped from the wallet's)
  var solSynthetic = null; // 0x... synthetic EVM address on Hadrian
  var activeLane = 'evm';  // 'evm' | 'solana' — whichever wallet connected last

  function solSignTransaction(tx) { return solWallet.signTransaction(tx); }
  function solDeps() {
    return {
      connection: solConn,
      proxyUrl: ROME_SOL.proxyUrl,
      programId: ROME_SOL.programId,
      chainId: ROME_SOL.chainId,
      payer: solPubkey,
      signTransaction: solSignTransaction,
    };
  }
  function solscanLink(sig) { return 'https://solscan.io/tx/' + sig + '?cluster=devnet'; }


  async function connectSolana() {
    if (!window.RomeSDK) { log('connectLog', 'Solana lane SDK failed to load (rome-sdk.bundle.js). Check the file is deployed.', 'err'); return; }
    // Prefer Phantom's own injection: OKX Wallet (when installed) takes over
    // window.solana, and OKX cannot decode/simulate Rome program calls —
    // it shows "Transaksi tidak diketahui" with Confirm disabled. Phantom
    // signs the legacy lane fine.
    var provider = (window.phantom && window.phantom.solana) || window.solana;
    if (!provider) { log('connectLog', 'No Solana wallet found in this browser. Install Phantom or Solflare to use the Solana lane.', 'err'); return; }
    try {
      solWallet = provider;
      var resp = await solWallet.connect();
      var pk = resp.publicKey || resp;
      solPubkey = new window.RomeSDK.PublicKey(pk.toBytes());
      solSynthetic = window.RomeSDK.syntheticAddress(solPubkey.toBase58());
      solConn = new window.RomeSDK.Connection(ROME_SOL.solanaRpc, 'confirmed');
      activeLane = 'solana';
      $('solWalletStrip').classList.add('show');
      $('solWalletAddr').textContent = shortAddr(solPubkey.toBase58());
      $('solSyntheticAddr').textContent = shortAddr(solSynthetic);
      $('connectSolBtn').textContent = shortAddr(solPubkey.toBase58());
      $('connectSolBtn').title = 'Klik untuk disconnect';
      $('bridgeSolDestSynth').textContent = shortAddr(solSynthetic);
      updateSwapMainBtn();
      log('connectLog', 'Solana wallet connected: ' + solPubkey.toBase58() + ' → synthetic ' + solSynthetic + (provider.isPhantom ? ' (Phantom)' : provider.isSolflare ? ' (Solflare)' : ''), 'ok');
      await refreshSolWallet();
    } catch (e) {
      log('connectLog', 'Solana connect failed: ' + (e && e.message ? e.message : e), 'err');
    }
  }

  async function refreshSolWallet() {
    if (!solPubkey || !solConn) return;
    try {
      var lamports = await solConn.getBalance(solPubkey);
      solLamportsBal = lamports;
      $('solBalSol').textContent = (lamports / 1e9).toLocaleString('en-US', { maximumFractionDigits: 4 }) + ' SOL';
      if (lamports < 10000000) log('connectLog', 'Warning: less than 0.01 SOL in the Solana wallet — the lane needs a little SOL for Solana tx fees. Get devnet SOL from the Solana faucet.', 'warn');
      var mint = new window.RomeSDK.PublicKey(ROME_SOL.usdcMint);
      // Direct ATA read (not an owner scan): devnet RPC sometimes returns an
      // empty owner scan, which showed a false 0 USDC balance. The ATA is
      // deterministic for (wallet, mint) and is also where the fund leg
      // spends from, so this is the balance that matters. One retry on RPC error.
      var ata = window.RomeSDK.getAssociatedTokenAddressSync(mint, solPubkey);
      var usdc6 = 0n;
      for (var attempt = 0; attempt < 2 && usdc6 === 0n; attempt++) {
        try {
          var bal = await solConn.getTokenAccountBalance(ata);
          usdc6 = BigInt(bal.value.amount);
        } catch (e) {
          if (attempt === 0) await new Promise(function (r) { setTimeout(r, 800); });
          else console.warn('USDC ATA read failed, showing 0:', e && e.message ? e.message : e);
        }
      }
      $('solBalUsdc').textContent = (Number(usdc6) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 6 }) + ' USDC';
      solUsdc6Bal = usdc6; // devnet USDC balance for the USDC bridge sub-pane (Balance + MAX)
      // Swap-card balances on the Solana lane: USDC = wallet ATA (6dp -> 18dp),
      // tokens = balanceOf(synthetic) on Hadrian.
      walletBalances.USDC = usdc6 * 1000000000000n;
      for (var j = 0; j < POOL_SYMS.length; j++) {
        try { walletBalances[POOL_SYMS[j]] = await tokenContract(POOL_SYMS[j]).balanceOf(solSynthetic); }
        catch (e) { walletBalances[POOL_SYMS[j]] = null; }
      }
      updateDirectionUI();
      refreshBridgeBalances();
    } catch (e) { console.error('refreshSolWallet failed', e); }
  }

  // Fund leg: move `amount6dp` devnet USDC from the wallet's ATA into the
  // synthetic's ATA (ActivateAta, wallet-signed). Covers swap value + gas.
  // The synthetic may already hold USDC from an earlier interrupted attempt
  // (fund leg confirmed, swap never sent) — fund only the shortfall, and
  // skip the funding transaction entirely when it already holds enough.
  async function solFundLeg(amount6dp, logId, label) {
    var R = window.RomeSDK;
    var mint = new R.PublicKey(ROME_SOL.usdcMint);
    var synthPda = R.deriveAuthorityPda(solSynthetic, ROME_SOL.programId);
    var synthAta = R.getAssociatedTokenAddressSync(mint, synthPda, true);
    var synthBal = await solConn.getTokenAccountBalance(synthAta).catch(function () { return null; });
    var synthAmt = synthBal ? BigInt(synthBal.value.amount) : 0n;
    var toFund = amount6dp > synthAmt ? amount6dp - synthAmt : 0n;
    if (toFund === 0n) {
      log(logId, label + ' — synthetic already holds ' + (Number(synthAmt) / 1e6) + ' USDC, no funding needed.', 'ok');
      return null;
    }
    var walletAta = R.getAssociatedTokenAddressSync(mint, solPubkey, false);
    var have = await solConn.getTokenAccountBalance(walletAta).catch(function () { return null; });
    var haveAmt = have ? BigInt(have.value.amount) : 0n;
    if (haveAmt < toFund) {
      throw new Error('insufficient devnet USDC in the Solana wallet (have ' + (Number(haveAmt) / 1e6) + ', need ' + (Number(toFund) / 1e6) + ' more; synthetic already holds ' + (Number(synthAmt) / 1e6) + '). Get devnet USDC from the Circle faucet (Solana devnet) or bridge some in.');
    }
    var ixs = R.buildFundLeg({ programId: ROME_SOL.programId, chainId: ROME_SOL.chainId, mint: mint, amount: toFund, wallet: solPubkey, synthetic: solSynthetic });
    log(logId, label + ' — fund leg: moving ' + (Number(toFund) / 1e6) + ' USDC from your wallet to the synthetic account…');
    var res = await R.submitSolanaInstructions(ixs, { connection: solConn, feePayer: solPubkey, signTransaction: solSignTransaction });
    log(logId, label + ' — fund leg confirmed: ' + res.signature + ' (' + solscanLink(res.signature) + ')', 'ok');
    return res.signature;
  }

  // Sweep leg (best-effort): return any USDC left in the synthetic ATA to the
  // wallet, so the synthetic holds nothing at rest.
  async function solSweepLeftover(logId) {
    try {
      var R = window.RomeSDK;
      var mint = new R.PublicKey(ROME_SOL.usdcMint);
      var synthPda = R.deriveAuthorityPda(solSynthetic, ROME_SOL.programId);
      var synthAta = R.getAssociatedTokenAddressSync(mint, synthPda, true);
      var bal = await solConn.getTokenAccountBalance(synthAta).catch(function () { return null; });
      if (!bal || BigInt(bal.value.amount) === 0n) { log(logId, 'Sweep: synthetic holds no leftover USDC.'); return; }
      var amount = BigInt(bal.value.amount);
      log(logId, 'Sweep: returning ' + (Number(amount) / 1e6) + ' leftover USDC to your wallet…');
      var leg = R.buildSweepLeg({ programId: ROME_SOL.programId, mint: mint, amount: amount, wallet: solPubkey, synthetic: solSynthetic });
      await R.submitSolanaInstructions([leg.ensureWalletAtaIx], { connection: solConn, feePayer: solPubkey, signTransaction: solSignTransaction });
      var sweepFee = await laneFee(leg.helperTo, leg.calldata, undefined, LANE_GAS_SIMPLE);
      var res = await R.submitRomeTxSolanaLane(solDeps(), { to: leg.helperTo, data: leg.calldata, extraAccounts: leg.extraAccounts, fee: sweepFee });
      log(logId, 'Sweep confirmed: ' + res.signature + ' (' + solscanLink(res.signature) + ')', 'ok');
    } catch (e) {
      log(logId, 'Sweep warning (leftover stays in the synthetic account for now): ' + (e && e.message ? e.message : e), 'warn');
    }
  }

  // SPL wrapper grant for the synthetic address, same approve_spl call as
  // the EVM path, submitted through the Solana lane instead. Covers all
  // real wrappers (wETH, USDT, tROME, wBTC, wUSDC, wSOL); BULL/TSOL/TUSDC need
  // no grant.
  async function ensureWrapperGrantSolana(sym, logId) {
    if (!isSplWrapper(sym) || !solSynthetic) return;
    var wrapAddr = ADDR[SPL_WRAPPER_ADDR_KEY[sym]];
    var wrap = new ethers.Contract(wrapAddr, WRAPPER_ABI, readProvider);
    if (await wrap.isEnabled(solSynthetic)) return;
    var mint = await wrap.mint_id();
    log(logId, sym + ' needs a one-time on-chain grant for the synthetic address — approve in your Solana wallet…');
    var data = new ethers.Interface(HELPER_ABI).encodeFunctionData('approve_spl', [wrapAddr, 18446744073709551615n, mint]);
    var grantFee = await laneFee(HELPER_PRECOMPILE, data, undefined, LANE_GAS_SIMPLE);
    var res = await window.RomeSDK.submitRomeTxSolanaLane(solDeps(), { to: HELPER_PRECOMPILE, data: data, fee: grantFee });
    log(logId, sym + ' grant confirmed: ' + res.signature + ' (' + solscanLink(res.signature) + ')', 'ok');
  }

  // Swap through the Solana lane. Buy (USDC -> token) is the primary path:
  // fund value + gas buffer, then one lane call with value. Sell
  // (token -> USDC) funds gas, grants (wETH), approves the pool, then swaps.
  async function doSwapSolana() {
    var amountIn = currentQuoteAmount();
    if (!amountIn) { log('swapLog', 'Enter an amount > 0.', 'err'); return; }
    log('swapLog', 'Solana-lane swap — app version ' + APP_VERSION);
    var minOut = BigInt($('swapMinOut').dataset.raw || '0');
    var other = otherToken();
    var poolAddr = tokenFor(other).pool;
    if (!poolAddr) { log('swapLog', 'Pool for ' + other + ' is not deployed yet.', 'err'); return; }
    try {
      var R = window.RomeSDK;
      var poolIface = new ethers.Interface(ABI.BullPool);
      if (paySym === 'USDC') {
        var value6dp = amountIn / 1000000000000n;
        var data = poolIface.encodeFunctionData('swapExactUSDCForBULL', [minOut]);
        var fee = await laneFee(poolAddr, data, amountIn, LANE_GAS_SWAP);
        await solFundLeg(value6dp + laneFeeCost6dp(fee) + LANE_FEE_MARGIN_6DP, 'swapLog', 'Swap USDC → ' + other + ' (Solana lane)');
        log('swapLog', 'Swap USDC → ' + other + ' (Solana lane) — approve the Solana transaction in your wallet…');
        var res = await R.submitRomeTxSolanaLane(solDeps(), { to: poolAddr, data: data, value: amountIn, fee: fee });
        log('swapLog', 'Swap sent! Solana tx: ' + res.signature + ' (' + solscanLink(res.signature) + ')', 'ok');
        log('swapLog', 'On Hadrian the swap ran as synthetic ' + res.from + ' — it appears in the Activity tab under that address.', 'ok');
      } else {
        var sdata = poolIface.encodeFunctionData('swapExactBULLForUSDC', [amountIn, minOut]);
        var feeSwap = await laneFee(poolAddr, sdata, undefined, LANE_GAS_SWAP);
        var fundNeed = laneFeeCost6dp(feeSwap) + LANE_FEE_MARGIN_6DP;
        var tokAddr = tokenFor(paySym).address;
        var tok = new ethers.Contract(tokAddr, ABI.BullToken, readProvider);
        var allow = await tok.allowance(solSynthetic, poolAddr);
        var feeApprove = null; var approveData = null;
        if (allow < amountIn) {
          approveData = new ethers.Interface(ABI.BullToken).encodeFunctionData('approve', [poolAddr, amountIn]);
          feeApprove = await laneFee(tokAddr, approveData, undefined, LANE_GAS_SIMPLE);
          fundNeed += laneFeeCost6dp(feeApprove);
        }
        if (isSplWrapper(paySym) || paySym === 'wSOL') fundNeed += (LANE_GAS_SIMPLE * feeSwap.maxFeePerGas) / 1000000000000n; // grant reservation
        await solFundLeg(fundNeed, 'swapLog', 'Swap ' + paySym + ' → USDC (Solana lane)');
        await ensureWrapperGrantSolana(paySym, 'swapLog');
        if (feeApprove) {
          log('swapLog', 'Approve ' + paySym + ' (Solana lane) — approve in your wallet…');
          var ares = await R.submitRomeTxSolanaLane(solDeps(), { to: tokAddr, data: approveData, fee: feeApprove });
          log('swapLog', 'Approve confirmed: ' + ares.signature + ' (' + solscanLink(ares.signature) + ')', 'ok');
        }
        log('swapLog', 'Swap ' + paySym + ' → USDC (Solana lane) — approve the Solana transaction in your wallet…');
        var sres = await R.submitRomeTxSolanaLane(solDeps(), { to: poolAddr, data: sdata, fee: feeSwap });
        log('swapLog', 'Swap sent! Solana tx: ' + sres.signature + ' (' + solscanLink(sres.signature) + ')', 'ok');
      }
      await solSweepLeftover('swapLog');
      await refreshSolWallet();
      await refreshPublic();
    } catch (e) {
      log('swapLog', 'Solana-lane swap error: ' + (e && e.message ? e.message : e), 'err');
    }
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
  // Swap + Bridge share one card (#view-swap): the tab picks which pane
  // inside it is visible. Pools / Activity are separate wide views.
  function showView(name) {
    var isTrade = (name === 'swap' || name === 'bridge');
    document.querySelectorAll('.view').forEach(function (v) { v.classList.remove('active'); });
    var el = $(isTrade ? 'view-swap' : 'view-' + name);
    if (el) el.classList.add('active');
    $('pane-swap').hidden = name !== 'swap';
    $('pane-bridge').hidden = name !== 'bridge';
    document.querySelectorAll('nav.tabs button').forEach(function (b) {
      b.classList.toggle('active', b.dataset.view === name);
    });
    $('main').classList.toggle('wide', !isTrade);
    if (name === 'activity') refreshActivity();
    if (name === 'pools') refreshPublic();
  }
  document.querySelectorAll('nav.tabs button').forEach(function (b) {
    b.addEventListener('click', function () { showView(b.dataset.view); });
  });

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
      sepoliaUsdcBal = balS;
      $('balSepolia').textContent = fmt6(balS) + ' USDC';
      updateDirectionUI();
      refreshBridgeBalances();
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
      activeLane = 'evm';
      $('walletStrip').classList.add('show');
      $('walletAddr').textContent = shortAddr(account);
      $('connectBtn').textContent = shortAddr(account);
      $('connectBtn').title = 'Klik untuk disconnect';
      ['bridgeBtn', 'addLpBtn', 'removeLpBtn', 'activityMineBtn']
        .forEach(function (id) { $(id).disabled = false; });
      updateSwapMainBtn();
      log('connectLog', 'Connected: ' + account, 'ok');
      await refreshAll();
    } catch (e) {
      log('connectLog', 'Connect failed: ' + (e && e.message ? e.message : e), 'err');
    }
  }

  // ---------- disconnect ----------
  // Both header buttons toggle: click again while connected to disconnect.
  function clearWalletBalances() {
    walletBalances.USDC = null; walletBalances.BULL = null;
    walletBalances.wETH = null; walletBalances.TSOL = null; walletBalances.TUSDC = null;
    walletBalances.USDT = null; walletBalances.tROME = null; walletBalances.wBTC = null; walletBalances.wUSDC = null; walletBalances.wSOL = null;
    updateDirectionUI();
  }

  // EVM wallets have no universal "disconnect this site" call a dApp can
  // make: the app forgets the account locally, and best-effort asks the
  // wallet to revoke this site's eth_accounts permission (MetaMask supports
  // wallet_revokePermissions; other wallets ignore it). The wallet may still
  // list the site as connected until the user disconnects there too.
  async function disconnectEvm() {
    if (!account) return;
    try { if (browserProvider) await browserProvider.send('wallet_revokePermissions', [{ eth_accounts: {} }]); } catch (e) { /* not supported — local forget below is enough */ }
    account = null; signer = null;
    if (solPubkey) activeLane = 'solana';
    $('walletStrip').classList.remove('show');
    $('connectBtn').textContent = 'Connect Wallet';
    $('connectBtn').title = '';
    ['bridgeBtn', 'addLpBtn', 'removeLpBtn', 'activityMineBtn']
      .forEach(function (id) { $(id).disabled = true; });
    updateSwapMainBtn();
    log('connectLog', 'EVM wallet disconnected.', 'ok');
    if (solPubkey) await refreshSolWallet(); else clearWalletBalances();
  }

  // Solana wallets DO expose a real disconnect: window.solana.disconnect()
  // (Phantom/Solflare) closes the session in the wallet itself.
  async function disconnectSolana() {
    if (!solPubkey) return;
    try { if (solWallet && solWallet.disconnect) await solWallet.disconnect(); } catch (e) { /* local forget below is enough */ }
    solWallet = null; solPubkey = null; solSynthetic = null; solConn = null;
    activeLane = 'evm';
    $('solWalletStrip').classList.remove('show');
    $('connectSolBtn').textContent = 'Connect Solana';
    $('connectSolBtn').title = '';
    $('bridgeSolDestSynth').textContent = 'connect a Solana wallet first';
    updateSwapMainBtn();
    log('connectLog', 'Solana wallet disconnected.', 'ok');
    if (account) await refreshAll(); else clearWalletBalances();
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
    $('payBalance').textContent = (account || solPubkey) && walletBalances[paySym] != null
      ? fmt(walletBalances[paySym], 4, payTok.decimals) + ' ' + paySym : '—';
    $('receiveBalance').textContent = (account || solPubkey) && walletBalances[recvSym] != null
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
    if (activeLane === 'solana') {
      btn.textContent = 'Swap ' + paySym + ' → ' + recvSym + ' · ◎ Solana';
      btn.disabled = false;
      return;
    }
    if (!account) { btn.textContent = 'Connect Wallet'; btn.disabled = false; return; }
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
    if (activeLane === 'solana') { await doSwapSolana(); return; }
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

  // ---------- bridge: SOL (Solana devnet) -> Hadrian, via the Rome Solana rail ----------
  // Quote shape verified live (2 Dec 2026, quote-sol-full.mjs): route
  // 'sol-solana-to-rome', 1:1 (amountIn == amountOut, 0 fee), ETA ~3s,
  // landsAs 'wrapper'. Step 1 is kind 'solana-wsol-transfer' with a single
  // unsignedTx (kind 'solana-instructions') carrying EXACTLY 5 instructions
  // to sign verbatim: (0) ATA create-idempotent (user wSOL ATA), (1) System
  // transfer of the full lamports to that ATA, (2) Token SyncNative (0x11),
  // (3) ATA create-idempotent (bridge ATA), (4) Token TransferChecked of the
  // full lamports (decimals 9) to the bridge ATA. No EIP-712 signature is
  // needed (signatureRequests is empty) — register with the quote verbatim
  // + step1TxHash only.
  var SOLANA_DEVNET_CHAIN = 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1';
  var DEPLOYER_EVM = '0xb8dce4df4d857286dcf04a80c86b1a5e20c51219';
  // The wSOL wrapper the rail mints to is NOT known yet: all 4 candidates
  // below had totalSupply 0 on Hadrian when checked (2 Dec 2026). Do NOT
  // hardcode any of them into the token config — the diagnostic after a
  // successful bridge identifies the real one.
  var WSOL_WRAPPER_CANDIDATES = [
    '0x2522d86592c431758ece4a76e147eb1cb20e9802',
    '0x800b2965aac6efdcfca13f0c719307760b6780dc',
    '0xad72d881e883bf225a193d86550cccf6b529794b',
    '0x39f36444fcb79b3e691544aee2a832ebef54ca9f',
  ];
  // USDC rail (Solana devnet -> Hadrian): the bridge authority that owns the
  // bridge ATA, and the wUSDC wrapper the rail credits on Hadrian.
  // Verified live 2 Dec 2026 (quote qid_a097c4b8...): the USDC quote returns
  // route usdc-solana-to-rome, landsAs "gas", 1:1, 0 fee, ETA 3s, with
  // step 1 = 2 Solana instructions and step 2 = claim-as-gas (see
  // bridgeUsdcSol — the claim is NOT auto-submitted: for pool seeding the
  // wUSDC wrapper balance must be KEPT, not converted to native gas).
  var BRIDGE_SOL_OWNER = '5N3TkQN4jdXECVpH9mP6rbvp3za44VJc1fg3czwgzVJZ';
  var WUSDC_WRAPPER = '0xbce339ba4c3a8de3bb8af1c5539e6ac11da3112d';

  // ---------- bridge (Sepolia -> Hadrian), port of scripts/bridge.mjs ----------
  function setBridgeStep(name, state, listId) {
    document.querySelectorAll('#' + (listId || 'bridgeSteps') + ' li').forEach(function (li) {
      if (li.dataset.step === name) {
        var label = li.textContent.replace(/^[✅⏳]\s*/, '');
        li.textContent = (state === 'done' ? '✅ ' : state === 'active' ? '⏳ ' : '') + label;
        li.style.color = state === 'done' ? 'var(--green)' : state === 'active' ? 'var(--yellow)' : '';
      }
    });
  }

  // ---------- bridge pane balances + estimates (same pay/receive box look as Swap) ----------
  function refreshBridgeBalances() {
    $('bridgeUsdcBalance').textContent = sepoliaUsdcBal != null ? fmt6(sepoliaUsdcBal) + ' USDC' : '—';
    $('bridgeUsdcHadrianBalance').textContent = walletBalances.USDC != null ? fmt(walletBalances.USDC, 4) + ' USDC' : '—';
    $('bridgeSolBalance').textContent = solLamportsBal != null ? (solLamportsBal / 1e9).toLocaleString('en-US', { maximumFractionDigits: 4 }) + ' SOL' : '—';
    $('bridgeUsdcSolBalance').textContent = solUsdc6Bal != null ? (Number(solUsdc6Bal) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 6 }) + ' USDC' : '—';
    // wUSDC receive balance stays '—' until a bridge credits it (the
    // diagnostic after a USDC bridge fills it in), like the wSOL balance.
    // wSOL receive balance stays '—' until the bridge identifies which wrapper it lands on (Phase 2).
  }
  function updateBridgeEstimates() {
    var u = parseFloat($('bridgeAmount').value);
    $('bridgeUsdcReceive').value = (!isNaN(u) && u > 0) ? String(u) : '';
    var s = parseFloat($('bridgeSolAmount').value);
    $('bridgeSolReceive').value = (!isNaN(s) && s > 0) ? String(s) : '';
    var u2 = parseFloat($('bridgeUsdcSolAmount').value);
    $('bridgeUsdcSolReceive').value = (!isNaN(u2) && u2 > 0) ? String(u2) : '';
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
      var qres = await fetch(BRIDGE_API + '/quote', {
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
      var tres = await fetch(BRIDGE_API + '/transfers', {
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
          var s = await (await fetch(BRIDGE_API + '/transfers/' + rec.id)).json();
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

  // ---------- bridge direction toggle (USDC Sepolia / SOL Solana devnet) ----------
  function setBridgeDir(dir) {
    $('bridgeDirUsdc').classList.toggle('active', dir === 'usdc');
    $('bridgeDirSol').classList.toggle('active', dir === 'sol');
    $('bridgeFormUsdc').hidden = dir !== 'usdc';
    $('bridgeFormSol').hidden = dir !== 'sol';
    refreshBridgeBalances();
  }

  // SOL/USDC sub-toggle inside the Solana-rail pane: same destination
  // radios, steps area and log; only the asset boxes + action button swap.
  function setBridgeSolAsset(asset) {
    $('bridgeSolAssetSol').classList.toggle('active', asset === 'sol');
    $('bridgeSolAssetUsdc').classList.toggle('active', asset === 'usdc');
    $('bridgeSolAssetFormSol').hidden = asset !== 'sol';
    $('bridgeSolAssetFormUsdc').hidden = asset !== 'usdc';
    $('bridgeSolBtn').hidden = asset !== 'sol';
    $('bridgeUsdcSolBtn').hidden = asset !== 'usdc';
    if (asset === 'sol') $('bridgeUsdcSolSteps').style.display = 'none';
    else $('bridgeSolSteps').style.display = 'none';
    refreshBridgeBalances();
  }

  // Base64 -> byte array (browser-native atob; avoids the Buffer global).
  function b64ToBytes(b64) {
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function leU64(bytes, off) {
    var v = 0n;
    for (var i = 0; i < 8; i++) v |= BigInt(bytes[off + i]) << BigInt(8 * i);
    return v;
  }

  // ── Solana deposit lane: SIMD-0385 v1 wire via the bridge server ──
  // (verified 2 Dec 2026 against the official bridge page's JS + live API
  // probes — the quote's step 1 is a v1 wire, NOT a legacy transaction.
  // The old flow built a legacy tx with Phantom's default priority fee
  // (375,000 microLamports, no loaded-accounts-size) and registered via
  // POST /v1/transfers — the server rejected it twice: first "client-
  // supplied quote is disabled" (transfers wants a quoteId, not a quote
  // object), then "source tx not found on Ethereum" (transfers only
  // registers EVM burns). The USDC deposit then sat unregistered in the
  // synthetic's ATA while the SOL deposit only landed because the
  // orchestrator watches the SOL bridge ATA. The correct flow: build the
  // v1 wire EXACTLY as the quote specifies, sign it (Wallet Standard,
  // no broadcast), and let the bridge server send + register it via
  // POST /v1/solana/send {quoteId, tx}.)
  var solStdWallets = [];
  function registerStdWallets() {
    for (var i = 0; i < arguments.length; i++) {
      if (arguments[i] && solStdWallets.indexOf(arguments[i]) < 0) solStdWallets.push(arguments[i]);
    }
  }
  var solStdApi = { register: registerStdWallets };
  window.addEventListener('wallet-standard:register-wallet', function (ev) {
    try { if (ev && typeof ev.detail === 'function') ev.detail(solStdApi); } catch (e) { /* ignore */ }
  });
  function discoverSolWallets() {
    try { window.dispatchEvent(new CustomEvent('wallet-standard:app-ready', { detail: solStdApi })); } catch (e) { /* ignore */ }
  }
  discoverSolWallets();
  function solWalletName() {
    if (!solWallet) return 'Solana wallet';
    if (solWallet.isPhantom || (window.phantom && window.phantom.solana === solWallet)) return 'Phantom';
    if (solWallet.isSolflare || window.solflare === solWallet) return 'Solflare';
    if (solWallet.isBackpack || (window.backpack && (window.backpack.solana === solWallet || window.backpack === solWallet))) return 'Backpack';
    return 'Solana wallet';
  }
  // The connected provider's Wallet Standard twin, found by name; returns
  // {account, signTransaction} for the v1 wire. (The injected provider's
  // own signTransaction only takes web3.js Transactions, which cannot
  // express a SIMD-0385 v1 wire.)
  async function solStandardSigner() {
    var name = solWalletName();
    var w = solStdWallets.find(function (x) { return x.name === name; });
    if (!w) {
      discoverSolWallets();
      w = solStdWallets.find(function (x) { return x.name === name; });
    }
    var signTx = w && w.features && w.features['solana:signTransaction'];
    if (!signTx || !signTx.signTransaction) throw new Error(name + ' cannot sign a Solana transaction over Wallet Standard (solana:signTransaction), which this deposit needs. Update the wallet extension.');
    var connect = w.features['standard:connect'];
    var ready = (w.accounts && w.accounts.length) || !connect || !connect.connect ? Promise.resolve() : connect.connect();
    await ready;
    var account = (w.accounts || []).find(function (a) { return a.address === solPubkey.toBase58(); });
    if (!account) throw new Error(name + ' has no account for the connected address. Switch accounts in the wallet and try again.');
    return { account: account, signTransaction: signTx.signTransaction };
  }
  // The deposit as a SIMD-0385 v1 wire (message + one empty 64-byte
  // signature slot). Ported verbatim from the official bridge page's
  // solEncodeV1 (itself ported from the Aave app's encodeV1Message):
  // addresses signers first, writable before read-only, the payer first;
  // the compute-unit limit, loaded-accounts limit and priority fee come
  // from the quote (u.v1). `u` is step.unsignedTx from the quote.
  function solEncodeV1(u, blockhash) {
    var R = window.RomeSDK;
    var metas = {};
    var list = [];
    var touch = function (key, signer, writable) {
      var k = key.toBase58();
      var m = metas[k];
      if (m) { m.signer = m.signer || signer; m.writable = m.writable || writable; }
      else { m = { key: key, signer: signer, writable: writable, n: list.length }; metas[k] = m; list.push(m); }
    };
    var payer = new R.PublicKey(u.feePayer);
    touch(payer, true, true);
    var ixs = u.instructions.map(function (ix) {
      return {
        program: new R.PublicKey(ix.programId),
        keys: ix.keys.map(function (k) { return { pubkey: new R.PublicKey(k.pubkey), isSigner: k.isSigner, isWritable: k.isWritable }; }),
        data: b64ToBytes(ix.data),
      };
    });
    ixs.forEach(function (ix) {
      touch(ix.program, false, false);
      ix.keys.forEach(function (k) { touch(k.pubkey, k.isSigner, k.isWritable); });
    });
    var rank = function (m) { return m.signer ? (m.writable ? 0 : 1) : (m.writable ? 2 : 3); };
    var payerKey = payer.toBase58();
    list.sort(function (a, b) { return rank(a) - rank(b) || (a.key.toBase58() === payerKey ? -1 : b.key.toBase58() === payerKey ? 1 : 0) || a.n - b.n; });
    var index = {};
    list.forEach(function (m, i) { index[m.key.toBase58()] = i; });
    var signers = list.filter(function (m) { return m.signer; }).length;
    if (signers !== 1) throw new Error('This deposit needs more than one signer, so it cannot be signed here.');
    var out = [0x81, signers, list.filter(function (m) { return m.signer && !m.writable; }).length, list.filter(function (m) { return !m.signer && !m.writable; }).length, u.v1.priorityFeeLamports !== undefined ? 15 : 12, 0, 0, 0];
    var bh = new R.PublicKey(blockhash).toBytes();
    for (var i = 0; i < 32; i++) out.push(bh[i]);
    out.push(ixs.length, list.length);
    list.forEach(function (m) { var b = m.key.toBytes(); for (var j = 0; j < 32; j++) out.push(b[j]); });
    var u32 = function (n) { out.push(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255); };
    if (u.v1.priorityFeeLamports !== undefined) {
      var fee = u.v1.priorityFeeLamports;
      if (!(fee >= 0 && fee <= 9007199254740991 && Math.floor(fee) === fee)) throw new Error('This quote carries an invalid priority fee - refresh the quote.');
      for (var fb = 0; fb < 8; fb++) { out.push(fee % 256); fee = Math.floor(fee / 256); }
    }
    u32(u.v1.computeUnitLimit);
    u32(u.v1.loadedAccountsDataSize);
    ixs.forEach(function (ix) { out.push(index[ix.program.toBase58()], ix.keys.length, ix.data.length & 255, ix.data.length >> 8); });
    ixs.forEach(function (ix) {
      ix.keys.forEach(function (k) { out.push(index[k.pubkey.toBase58()]); });
      for (var j = 0; j < ix.data.length; j++) out.push(ix.data[j]);
    });
    for (var s = 0; s < 64; s++) out.push(0);
    return Uint8Array.from(out);
  }
  // Base58 of bytes (the Solana transaction signature of a v1 wire is its
  // single 64-byte signature slot, which follows the message).
  function solB58(bytes) {
    var alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
    var digits = [];
    for (var i = 0; i < bytes.length; i++) {
      var carry = bytes[i];
      for (var j = 0; j < digits.length; j++) { carry += digits[j] * 256; digits[j] = carry % 58; carry = Math.floor(carry / 58); }
      while (carry > 0) { digits.push(carry % 58); carry = Math.floor(carry / 58); }
    }
    var out = '';
    for (var k = 0; k < bytes.length && bytes[k] === 0; k++) out += '1';
    for (var q = digits.length - 1; q >= 0; q--) out += alphabet.charAt(digits[q]);
    return out;
  }
  function bytesToB64(bytes) { return Buffer.from(bytes).toString('base64'); }
  // A 4xx the server itself made before forwarding is a definite no;
  // anything else (timeout, 5xx, upstream-unavailable, solana-send-failed,
  // blockhash-expired, 408/425) means the wire may already be on Solana.
  function solSendDefiniteNo(e) {
    var m = String(e && e.message || e);
    if (m.indexOf('rome.bridge.upstream-unavailable') === 0 || m.indexOf('rome.bridge.solana-send-failed') === 0 || m.indexOf('rome.bridge.blockhash-expired') === 0) return false;
    if (m.indexOf('rome.bridge.') === 0) return true;
    return /^4[0-9][0-9]: /.test(m) && !/^4(08|25): /.test(m);
  }
  // Sign the quote's step 1 as a v1 wire and let the bridge server send +
  // register it. Returns the deposit signature. On an unclear send result,
  // polls /v1/solana/tx for the SAME signature (recovery) instead of
  // blindly retrying — a retry would double-send the deposit.
  async function solSendDeposit(quote, step, logId) {
    var u = step.unsignedTx;
    if (!u.v1) throw new Error('quote step 1 has no v1 compute budget — refresh the quote and try again.');
    var bhRes = await fetch(BRIDGE_API + '/solana/latest-blockhash');
    var bh = await bhRes.json();
    if (!bh.blockhash) throw new Error('latest-blockhash failed: ' + JSON.stringify(bh).slice(0, 200));
    var lastValid = bh.lastValidBlockHeight || 0;
    log(logId, 'Building the v1 deposit wire (SIMD-0385, exactly as the quote specifies) — approve in your Solana wallet…');
    var wire = solEncodeV1(u, bh.blockhash);
    var signer = await solStandardSigner();
    var answer = await signer.signTransaction({ account: signer.account, transaction: wire, chain: quote.solanaChain || SOLANA_DEVNET_CHAIN });
    var signedWire = answer && answer[0] && answer[0].signedTransaction;
    var sigBytes = signedWire && signedWire.length > 65 && signedWire[0] === 0x81 && signedWire[1] === 1 ? Array.prototype.slice.call(signedWire, signedWire.length - 64) : null;
    if (!sigBytes || !sigBytes.some(function (b) { return b !== 0; })) throw new Error('Your wallet returned the transaction in an unexpected form, so nothing was sent. Update the wallet extension.');
    var sig = solB58(sigBytes);
    log(logId, 'Signed deposit ' + sig + ' — sending via the bridge server…');
    var sent = false;
    var sendErr = null;
    try {
      var sres = await Promise.race([
        fetch(BRIDGE_API + '/solana/send', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ quoteId: quote.quoteId, tx: bytesToB64(signedWire) }),
        }),
        new Promise(function (_, rej) { setTimeout(function () { rej(new Error('The send did not answer in time.')); }, 30000); }),
      ]);
      var sjson = await sres.json().catch(function () { return null; });
      if (sres.ok && sjson && sjson.signature === sig) { sent = true; }
      else {
        var detail = sjson && (sjson.detail || sjson.code || sjson.title) ? (sjson.code ? sjson.code + ': ' : '') + (sjson.detail || sjson.title || '') : ('HTTP ' + sres.status);
        sendErr = new Error(detail);
      }
    } catch (e) { sendErr = e; }
    if (!sent) {
      if (sendErr && solSendDefiniteNo(sendErr)) throw sendErr;
      // Unclear: the wire may already be on Solana — poll for THIS
      // signature (same-signature recovery) instead of retrying.
      log(logId, 'Send result unclear (' + (sendErr && sendErr.message ? sendErr.message : sendErr) + ') — checking whether the deposit landed before trying anything again…', 'warn');
      var deadline = Date.now() + 240000;
      var checks = 0;
      var seen = false;
      while (Date.now() < deadline && !seen) {
        checks++;
        try {
          var fresh = await (await fetch(BRIDGE_API + '/solana/latest-blockhash')).json();
          var expired = !!lastValid && fresh.lastValidBlockHeight - lastValid >= 160;
          var st = await (await fetch(BRIDGE_API + '/solana/tx?signature=' + encodeURIComponent(sig))).json();
          if (st.err || st.status !== 'unknown') { seen = true; break; }
          if (expired) break;
        } catch (e) { /* keep polling until the deadline */ }
        await new Promise(function (r) { setTimeout(r, checks < 8 ? 2500 : 10000); });
      }
      if (!seen) throw new Error('We could not confirm whether your deposit was sent, and nothing more was asked of your wallet. Check your wallet activity / the Solana explorer before trying again — if it is there, do not try again.');
      sent = true;
    }
    log(logId, 'Solana deposit sent: ' + sig + ' (' + solscanLink(sig) + ')', 'ok');
    return sig;
  }
  // Best-effort: find the server-side transfer record for a deposit
  // signature (the /solana/send flow registers it; the id is needed for
  // status polling). Returns the record or null.
  async function solFindTransfer(sig, recipient) {
    var addrs = [];
    if (recipient) addrs.push(recipient);
    if (solPubkey) addrs.push(solPubkey.toBase58());
    for (var a = 0; a < addrs.length; a++) {
      try {
        var h = await (await fetch(BRIDGE_API + '/transfers?address=' + encodeURIComponent(addrs[a]))).json();
        var list = (h && h.transfers) || [];
        for (var i = 0; i < list.length; i++) {
          var t = list[i];
          if (t.step1TxHash === sig || t.step1Tx === sig || t.signature === sig || (t.steps && t.steps[0] && t.steps[0].txHash === sig)) return t;
        }
      } catch (e) { /* try the next address */ }
    }
    return null;
  }

  // Bridge SOL (Solana devnet) -> Hadrian via the Rome Solana rail.
  // The wallet signs the quote's step 1 as a SIMD-0385 v1 wire and the
  // bridge server sends + registers it (solSendDeposit); the bridge then
  // mints wSOL to the recipient's Hadrian address (~3s). After
  // settlement, the wrapper diagnostic reads balanceOf(recipient) on all
  // 4 candidate wrappers to identify which contract was actually credited
  // — that is the input Phase 2 needs.
  async function bridgeSol() {
    if (!solPubkey || !solConn || !solWallet) {
      log('bridgeLog', 'Connect a Solana wallet first (header "Connect Solana" button, Phantom/Solflare on devnet).', 'err');
      return;
    }
    var amountSol = parseFloat($('bridgeSolAmount').value);
    if (!amountSol || amountSol <= 0) { log('bridgeLog', 'Enter an amount > 0.', 'err'); return; }
    var lamports = Math.round(amountSol * 1e9);
    if (lamports < 1) { log('bridgeLog', 'Amount too small.', 'err'); return; }
    var destEl = document.querySelector('input[name="bridgeSolDest"]:checked');
    var dest = destEl ? destEl.value : 'synthetic';
    var recipient = dest === 'deployer' ? DEPLOYER_EVM : solSynthetic;
    if (!recipient) { log('bridgeLog', 'No destination address — connect a Solana wallet first.', 'err'); return; }
    $('bridgeSolSteps').style.display = 'block';
    try {
      setBridgeStep('quote', 'active', 'bridgeSolSteps');
      log('bridgeLog', 'Requesting SOL quote: ' + amountSol + ' SOL → Hadrian, recipient ' + recipient + '…');
      var qres = await fetch(BRIDGE_API + '/quote', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          asset: 'SOL', direction: 'to-rome', sourceChain: SOLANA_DEVNET_CHAIN,
          romeChainId: '200010', amount: String(lamports),
          sender: { solana: solPubkey.toBase58() }, recipient: recipient,
        }),
      });
      var quote = await qres.json();
      if (!quote.quoteId) throw new Error('quote failed: ' + JSON.stringify(quote).slice(0, 400));
      if (quote.amountIn !== String(lamports)
        || !quote.sender || quote.sender.solana !== solPubkey.toBase58()
        || !quote.recipient || quote.recipient.toLowerCase() !== recipient.toLowerCase()) {
        throw new Error('quote mismatch (amount/sender/recipient) — refusing to continue');
      }
      log('bridgeLog', 'Quote ' + quote.quoteId + ': route ' + quote.route + ', in ' + quote.amountIn + ' lamports, out ' + quote.amountOut + ' (lands as ' + quote.landsAs + '), ETA ~' + quote.etaSeconds + 's', 'ok');
      setBridgeStep('quote', 'done', 'bridgeSolSteps');

      // Validate the step shape against the verified quote before signing
      // anything: exactly 5 instructions, known programs, and the two
      // value-carrying instructions must move the full quoted amount.
      var step = (quote.steps || [])[0];
      if (!step || step.kind !== 'solana-wsol-transfer' || !step.unsignedTx || step.unsignedTx.kind !== 'solana-instructions') {
        throw new Error('unexpected quote step shape: ' + JSON.stringify(quote.steps).slice(0, 300));
      }
      var ixs = step.unsignedTx.instructions;
      if (!Array.isArray(ixs) || ixs.length !== 5) throw new Error('expected 5 Solana instructions, got ' + (ixs ? ixs.length : 0) + ' — refusing to sign');
      if (step.unsignedTx.feePayer !== solPubkey.toBase58()) throw new Error('quote feePayer is not your wallet — refusing to sign');
      var EXPECTED_PROGRAMS = [
        'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
        '11111111111111111111111111111111',
        'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
        'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
        'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
      ];
      for (var v = 0; v < 5; v++) {
        if (ixs[v].programId !== EXPECTED_PROGRAMS[v]) throw new Error('quote instruction ' + v + ' has unexpected program ' + ixs[v].programId + ' — refusing to sign');
      }
      var sysData = b64ToBytes(ixs[1].data);
      if (sysData.length !== 12 || sysData[0] !== 2 || leU64(sysData, 4) !== BigInt(lamports)) {
        throw new Error('quote instruction 1 (System transfer) does not carry the quoted amount — refusing to sign');
      }
      var tcData = b64ToBytes(ixs[4].data);
      if (tcData.length !== 10 || tcData[0] !== 12 || leU64(tcData, 1) !== BigInt(lamports) || tcData[9] !== 9) {
        throw new Error('quote instruction 4 (TransferChecked) does not carry the quoted amount/decimals — refusing to sign');
      }

      setBridgeStep('sign', 'active', 'bridgeSolSteps');
      var sig = await solSendDeposit(quote, step, 'bridgeLog');
      setBridgeStep('sign', 'done', 'bridgeSolSteps');

      setBridgeStep('register', 'active', 'bridgeSolSteps');
      var rec = await solFindTransfer(sig, recipient);
      if (rec) log('bridgeLog', 'Transfer registered: ' + rec.id, 'ok');
      else log('bridgeLog', 'No transfer record found yet in history — the deposit was sent and registered server-side; the wrapper check below is the confirmation.', 'warn');
      setBridgeStep('register', 'done', 'bridgeSolSteps');

      setBridgeStep('poll', 'active', 'bridgeSolSteps');
      var started = Date.now();
      var done = false;
      if (!rec) {
        log('bridgeLog', 'Skipping transfer-status poll (no record id) — the wrapper check below will tell whether it landed.', 'warn');
      } else {
        while (!done && Date.now() - started < 60000) {
          await new Promise(function (r) { setTimeout(r, 5000); });
          try {
            var s = await (await fetch(BRIDGE_API + '/transfers/' + rec.id)).json();
            var st = s.outcome || s.status || s.claimState || 'pending';
            log('bridgeLog', 'status: ' + st);
            if (st === 'complete' || st === 'completed') { done = true; }
            else if (st === 'failed') throw new Error('bridge failed on the orchestrator side — transfer ' + rec.id);
          } catch (e) {
            if (e.message && e.message.indexOf('bridge failed') === 0) throw e;
            log('bridgeLog', 'poll error (retrying): ' + e.message, 'warn');
          }
        }
      }
      setBridgeStep('poll', 'done', 'bridgeSolSteps');
      if (done) log('bridgeLog', 'BRIDGE COMPLETE — ' + amountSol + ' SOL landed as wSOL on Hadrian.', 'ok');
      // (no rec: the poll was skipped, not timed out — the skip was already
      // logged above; the wrapper check below decides.)
      else if (rec) log('bridgeLog', 'Poll timed out after 60s — the transfer may still complete; the wrapper check below will tell whether it landed.', 'warn');

      // Wrapper diagnostic (the key Phase 2 input): which candidate
      // wrapper was actually credited with the bridged wSOL?
      setBridgeStep('wrapper', 'active', 'bridgeSolSteps');
      await diagnoseWsolWrapper(recipient, 'bridgeLog');
      setBridgeStep('wrapper', 'done', 'bridgeSolSteps');
      await refreshSolWallet();
      await refreshPublic();
    } catch (e) {
      log('bridgeLog', 'SOL bridge error: ' + (e && e.message ? e.message : e), 'err');
    }
  }

  async function diagnoseWsolWrapper(recipient, logId) {
    log(logId, 'Wrapper diagnostic — checking balanceOf(' + recipient + ') on the 4 candidate wSOL wrappers…');
    var found = [];
    var wabi = [
      'function balanceOf(address) view returns (uint256)',
      'function decimals() view returns (uint8)',
      'function symbol() view returns (string)',
    ];
    for (var i = 0; i < WSOL_WRAPPER_CANDIDATES.length; i++) {
      var addr = WSOL_WRAPPER_CANDIDATES[i];
      try {
        var w = new ethers.Contract(addr, wabi, readProvider);
        var bal = await w.balanceOf(recipient);
        var dec = 9, sym = 'wSOL?';
        try { dec = await w.decimals(); } catch (e) { /* keep default */ }
        try { sym = await w.symbol(); } catch (e) { /* keep default */ }
        log(logId, '  ' + addr + ' (' + sym + ', ' + dec + 'dp): ' + ethers.formatUnits(bal, dec) + (bal > 0n ? '  <-- CREDITED' : ''), bal > 0n ? 'ok' : undefined);
        if (bal > 0n) found.push({ address: addr, symbol: sym, decimals: dec, balance: bal });
      } catch (e) {
        log(logId, '  ' + addr + ': read failed (' + (e && e.message ? e.message.slice(0, 120) : e) + ')', 'warn');
      }
    }
    if (found.length === 1) {
      log(logId, 'WRAPPER IDENTIFIED: ' + found[0].address + ' (' + found[0].symbol + ') holds ' + ethers.formatUnits(found[0].balance, found[0].decimals) + ' wSOL for ' + recipient + '. Phase 2 can now deploy the USDC↔wSOL pool against this wrapper.', 'ok');
    } else if (found.length === 0) {
      log(logId, 'No wrapper shows a balance yet — the bridge may still be settling, or the wSOL landed on a different wrapper. Re-check in a minute (balances refresh on the swap card).', 'warn');
    } else {
      // All 4 candidates wrap the same mint and share ONE underlying
      // balance (verified 2 Dec 2026: after a 1 SOL bridge, balanceOf read
      // 1.0 on all four) — identical balances are the expected case, not
      // 4 separate credits. Only differing balances are unexpected.
      var allSame = found.every(function (f) { return f.balance === found[0].balance; });
      if (allSame) {
        var poolW = found.find(function (f) { return f.address.toLowerCase() === '0x39f36444fcb79b3e691544aee2a832ebef54ca9f'; }) || found[0];
        log(logId, 'All ' + found.length + ' wrappers show the same balance (' + ethers.formatUnits(found[0].balance, found[0].decimals) + ') — they share one underlying balance (known Rome behavior, not ' + found.length + ' separate credits). Pool uses ' + poolW.address + ' (' + poolW.symbol + ').', 'ok');
        return [poolW];
      }
      log(logId, 'Multiple wrappers credited with DIFFERENT balances — unexpected; see the lines above.', 'warn');
    }
    return found;
  }

  // Bridge USDC (Solana devnet) -> Hadrian via the Rome Solana rail.
  // Mirrors bridgeSol(), but the USDC quote is a different shape (verified
  // live 2 Dec 2026, quote qid_a097c4b8... + dry-run
  // tmp/test-usdc-bridge-dryrun.mjs): route usdc-solana-to-rome, landsAs
  // "gas", 1:1, 0 fee, ETA 3s, step 1 = solana-spl-transfer with EXACTLY
  // 2 instructions (ATA create-idempotent for the bridge ATA, then
  // TransferChecked of the full amount, 6dp, to that ATA). The quote also
  // carries step 2 (claim-as-gas: an EVM tx to Helper 0xFF...09 that
  // converts the landed wUSDC into native gas) — that step is NEVER
  // submitted by this flow: for pool seeding the wUSDC wrapper balance
  // must be KEPT, so the log only notes it and warns not to claim. The
  // deposit is sent as a SIMD-0385 v1 wire via solSendDeposit (the bridge
  // server broadcasts + registers it) — the legacy-tx + POST /transfers
  // flow was rejected by the server 2 Dec 2026 (see solSendDeposit).
  async function bridgeUsdcSol() {
    if (!solPubkey || !solConn || !solWallet) {
      log('bridgeLog', 'Connect a Solana wallet first (header "Connect Solana" button, Phantom/Solflare on devnet).', 'err');
      return;
    }
    var amountUsdc = parseFloat($('bridgeUsdcSolAmount').value);
    if (!amountUsdc || amountUsdc <= 0) { log('bridgeLog', 'Enter an amount > 0.', 'err'); return; }
    var amount6 = Math.round(amountUsdc * 1e6);
    if (amount6 < 1) { log('bridgeLog', 'Amount too small.', 'err'); return; }
    if (solUsdc6Bal != null && BigInt(solUsdc6Bal) < BigInt(amount6)) {
      log('bridgeLog', 'Insufficient devnet USDC in the Solana wallet (have ' + (Number(solUsdc6Bal) / 1e6) + ', need ' + amountUsdc + '). Get devnet USDC from the Circle faucet (Solana devnet).', 'err');
      return;
    }
    var destEl = document.querySelector('input[name="bridgeSolDest"]:checked');
    var dest = destEl ? destEl.value : 'synthetic';
    var recipient = dest === 'deployer' ? DEPLOYER_EVM : solSynthetic;
    if (!recipient) { log('bridgeLog', 'No destination address — connect a Solana wallet first.', 'err'); return; }
    $('bridgeUsdcSolSteps').style.display = 'block';
    try {
      setBridgeStep('quote', 'active', 'bridgeUsdcSolSteps');
      log('bridgeLog', 'Requesting USDC quote: ' + amountUsdc + ' USDC → Hadrian, recipient ' + recipient + '…');
      var qres = await fetch(BRIDGE_API + '/quote', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          asset: 'USDC', direction: 'to-rome', sourceChain: SOLANA_DEVNET_CHAIN,
          romeChainId: '200010', amount: String(amount6),
          sender: { solana: solPubkey.toBase58() }, recipient: recipient,
        }),
      });
      var quote = await qres.json();
      if (!quote.quoteId) throw new Error('quote failed: ' + JSON.stringify(quote).slice(0, 400));
      if (quote.amountIn !== String(amount6)
        || !quote.sender || quote.sender.solana !== solPubkey.toBase58()
        || !quote.recipient || quote.recipient.toLowerCase() !== recipient.toLowerCase()) {
        throw new Error('quote mismatch (amount/sender/recipient) — refusing to continue');
      }
      if (quote.route !== 'usdc-solana-to-rome' || quote.landsAs !== 'gas') {
        throw new Error('unexpected quote route/landsAs (' + quote.route + ' / ' + quote.landsAs + ') — refusing to continue');
      }
      log('bridgeLog', 'Quote ' + quote.quoteId + ': route ' + quote.route + ', in ' + quote.amountIn + ' (6dp), out ' + quote.amountOut + ' (lands as ' + quote.landsAs + ' after the optional claim step — the wrapper is what we keep for seeding), ETA ~' + quote.etaSeconds + 's', 'ok');
      setBridgeStep('quote', 'done', 'bridgeUsdcSolSteps');

      // Validate the step shape against the verified quote before signing
      // anything: exactly 2 instructions, known programs, the ATA created
      // in ix0 must be the TransferChecked destination in ix1, and ix1
      // must move the full quoted amount (6dp).
      var step = (quote.steps || [])[0];
      if (!step || step.kind !== 'solana-spl-transfer' || !step.unsignedTx || step.unsignedTx.kind !== 'solana-instructions') {
        throw new Error('unexpected quote step shape: ' + JSON.stringify(quote.steps).slice(0, 300));
      }
      var ixs = step.unsignedTx.instructions;
      if (!Array.isArray(ixs) || ixs.length !== 2) throw new Error('expected 2 Solana instructions, got ' + (ixs ? ixs.length : 0) + ' — refusing to sign');
      if (step.unsignedTx.feePayer !== solPubkey.toBase58()) throw new Error('quote feePayer is not your wallet — refusing to sign');
      var R = window.RomeSDK;
      var mintPk = new R.PublicKey(ROME_SOL.usdcMint);
      var walletAta = R.getAssociatedTokenAddressSync(mintPk, solPubkey).toBase58();
      // The ATA owner depends on the destination (verified live 2 Dec 2026
      // against real quotes for BOTH destinations — the earlier code
      // hardcoded the bridge authority 5N3TkQN4... and wrongly refused
      // the synthetic quote):
      // - Trading wallet (synthetic): the USDC lands in the synthetic's own
      //   USDC ATA, owned by its authority PDA (deriveAuthorityPda, the
      //   same derivation the swap fund/sweep legs use) — e.g. HoSSmt7n...
      //   / CcGqM1Px... for sol7777.
      // - Deployer: the USDC lands in an ATA owned by the Rome bridge
      //   authority 5N3TkQN4... (ATA ASThSitD...), and the orchestrator
      //   credits the deployer. The ATA derivation needs
      //   allowOwnerOffCurve=true in both cases (off-curve PDA owners).
      var bridgeOwner;
      if (dest === 'deployer') {
        bridgeOwner = BRIDGE_SOL_OWNER;
      } else {
        bridgeOwner = R.deriveAuthorityPda(solSynthetic, ROME_SOL.programId).toBase58();
      }
      var bridgeAta = R.getAssociatedTokenAddressSync(mintPk, new R.PublicKey(bridgeOwner), true).toBase58();
      var ATA_PROG = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
      var TOKEN_PROG = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
      var SYS_PROG = '11111111111111111111111111111111';
      if (ixs[0].programId !== ATA_PROG) throw new Error('quote instruction 0 has unexpected program ' + ixs[0].programId + ' — refusing to sign');
      var ix0data = b64ToBytes(ixs[0].data);
      if (ix0data.length !== 1 || ix0data[0] !== 1) throw new Error('quote instruction 0 is not ATA create-idempotent — refusing to sign');
      if (ixs[0].keys[0].pubkey !== solPubkey.toBase58() || ixs[0].keys[1].pubkey !== bridgeAta
        || ixs[0].keys[2].pubkey !== bridgeOwner || ixs[0].keys[3].pubkey !== ROME_SOL.usdcMint
        || ixs[0].keys[4].pubkey !== SYS_PROG || ixs[0].keys[5].pubkey !== TOKEN_PROG) {
        throw new Error('quote instruction 0 keys do not match the expected ATA creation (wallet / bridge ATA / bridge owner / USDC mint) — refusing to sign');
      }
      if (ixs[1].programId !== TOKEN_PROG) throw new Error('quote instruction 1 has unexpected program ' + ixs[1].programId + ' — refusing to sign');
      var tcData = b64ToBytes(ixs[1].data);
      if (tcData.length !== 10 || tcData[0] !== 12 || leU64(tcData, 1) !== BigInt(amount6) || tcData[9] !== 6) {
        throw new Error('quote instruction 1 (TransferChecked) does not carry the quoted amount/decimals — refusing to sign');
      }
      if (ixs[1].keys[0].pubkey !== walletAta || ixs[1].keys[1].pubkey !== ROME_SOL.usdcMint
        || ixs[1].keys[2].pubkey !== bridgeAta || ixs[1].keys[3].pubkey !== solPubkey.toBase58() || !ixs[1].keys[3].isSigner) {
        throw new Error('quote instruction 1 keys do not match the expected transfer (wallet ATA / USDC mint / bridge ATA / wallet signer) — refusing to sign');
      }

      setBridgeStep('sign', 'active', 'bridgeUsdcSolSteps');
      var sig = await solSendDeposit(quote, step, 'bridgeLog');
      setBridgeStep('sign', 'done', 'bridgeUsdcSolSteps');

      setBridgeStep('register', 'active', 'bridgeUsdcSolSteps');
      var rec = await solFindTransfer(sig, recipient);
      if (rec) log('bridgeLog', 'Transfer registered: ' + rec.id, 'ok');
      else log('bridgeLog', 'No transfer record found yet in history — the deposit was sent and registered server-side; the wUSDC check below is the confirmation.', 'warn');
      setBridgeStep('register', 'done', 'bridgeUsdcSolSteps');

      setBridgeStep('poll', 'active', 'bridgeUsdcSolSteps');
      var started = Date.now();
      var done = false;
      if (!rec) {
        log('bridgeLog', 'Skipping transfer-status poll (no record id) — the wUSDC check below will tell whether it landed.', 'warn');
      } else {
        while (!done && Date.now() - started < 60000) {
          await new Promise(function (r) { setTimeout(r, 5000); });
          try {
            var s = await (await fetch(BRIDGE_API + '/transfers/' + rec.id)).json();
            var st = s.outcome || s.status || s.claimState || 'pending';
            log('bridgeLog', 'status: ' + st);
            if (st === 'complete' || st === 'completed') { done = true; }
            else if (st === 'failed') throw new Error('bridge failed on the orchestrator side — transfer ' + rec.id);
          } catch (e) {
            if (e.message && e.message.indexOf('bridge failed') === 0) throw e;
            log('bridgeLog', 'poll error (retrying): ' + e.message, 'warn');
          }
        }
      }
      setBridgeStep('poll', 'done', 'bridgeUsdcSolSteps');
      if (done) log('bridgeLog', 'BRIDGE COMPLETE — ' + amountUsdc + ' USDC landed as wUSDC on Hadrian.', 'ok');
      // (no rec: the poll was skipped, not timed out — the skip was already
      // logged above; the wUSDC check below decides.)
      else if (rec) log('bridgeLog', 'Poll timed out after 60s — the transfer may still complete; the wUSDC check below will tell whether it landed.', 'warn');

      // wUSDC diagnostic: the single wrapper (0xbce3...) — unlike wSOL
      // there is exactly one candidate, so this both confirms the landing
      // and gives the balance the pool seeding needs.
      setBridgeStep('wrapper', 'active', 'bridgeUsdcSolSteps');
      await diagnoseWusdcWrapper(recipient, 'bridgeLog');
      setBridgeStep('wrapper', 'done', 'bridgeUsdcSolSteps');

      // Claim-as-gas step: the quote carries it, but it is NEVER submitted
      // here. It would convert the landed wUSDC into native gas USDC —
      // the opposite of what pool seeding needs. Log it for reference only.
      var claimStep = (quote.steps || [])[1];
      if (claimStep && claimStep.kind === 'claim-as-gas' && claimStep.unsignedTxs && claimStep.unsignedTxs[0]) {
        var ct = claimStep.unsignedTxs[0];
        log('bridgeLog', 'NOTE — quote step 2 (claim-as-gas) NOT submitted: ' + (ct.description || '') + ' — to ' + ct.to + ', value ' + ct.value + ', est. gas ' + ct.estimatedGas + '. This converts the landed wUSDC into native gas USDC. For pool seeding, KEEP the wUSDC above and do NOT claim; only claim if you want native gas instead.', 'warn');
      }
      await refreshSolWallet();
      await refreshPublic();
    } catch (e) {
      log('bridgeLog', 'USDC bridge error: ' + (e && e.message ? e.message : e), 'err');
    }
  }

  async function diagnoseWusdcWrapper(recipient, logId) {
    log(logId, 'wUSDC diagnostic — checking balanceOf(' + recipient + ') on the wUSDC wrapper ' + WUSDC_WRAPPER + '…');
    var wabi = [
      'function balanceOf(address) view returns (uint256)',
      'function decimals() view returns (uint8)',
      'function symbol() view returns (string)',
    ];
    try {
      var w = new ethers.Contract(WUSDC_WRAPPER, wabi, readProvider);
      var bal = await w.balanceOf(recipient);
      var dec = 6, sym = 'wUSDC';
      try { dec = await w.decimals(); } catch (e) { /* keep default */ }
      try { sym = await w.symbol(); } catch (e) { /* keep default */ }
      log(logId, '  ' + WUSDC_WRAPPER + ' (' + sym + ', ' + dec + 'dp): ' + ethers.formatUnits(bal, dec) + (bal > 0n ? '  <-- CREDITED' : ''), bal > 0n ? 'ok' : undefined);
      if (bal > 0n) {
        log(logId, 'WUSDC CREDITED: ' + ethers.formatUnits(bal, dec) + ' wUSDC for ' + recipient + ' — ready to seed the USDC↔wUSDC pool. Do NOT run the claim-as-gas step if you want to keep it as wUSDC.', 'ok');
        $('bridgeUsdcSolHadrianBalance').textContent = ethers.formatUnits(bal, dec) + ' wUSDC';
        return { address: WUSDC_WRAPPER, symbol: sym, decimals: dec, balance: bal };
      }
      log(logId, 'No wUSDC balance yet — the bridge may still be settling. Re-check in a minute (balances refresh on the swap card).', 'warn');
      return null;
    } catch (e) {
      log(logId, '  ' + WUSDC_WRAPPER + ': read failed (' + (e && e.message ? e.message.slice(0, 120) : e) + ')', 'warn');
      return null;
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
      ['USDT (Rome USDT)', ADDR.USDT],
      ['BullPool (USDC/USDT) — no liquidity yet', ADDR.BullPoolUSDT],
      ['tROME (Rome tROME, bridged Ostia coin)', ADDR.TROME],
      ['BullPool (USDC/tROME) — no liquidity yet', ADDR.BullPoolTROME],
      ['wBTC (Rome wBTC)', ADDR.WBTC],
      ['BullPool (USDC/wBTC) — no liquidity yet', ADDR.BullPoolWBTC],
      ['wUSDC (Rome wUSDC — NOT native USDC)', ADDR.WUSDC],
      ['BullPool (USDC/wUSDC) — no liquidity yet', ADDR.BullPoolWUSDC],
      ['wSOL (Rome wSOL, bridged Solana devnet)', ADDR.WSOL],
      ['BullPool (USDC/wSOL) — no liquidity yet', ADDR.BullPoolWSOL],
    ];
    var html = '';
    entries.forEach(function (en) {
      if (!en[1]) return;
      html += '<div class="stat"><span>' + en[0] + '</span><b class="mono"><a href="' + HADRIAN.explorer + 'address/' + en[1] + '" target="_blank" rel="noopener">' + en[1] + '</a></b></div>';
    });
    $('contractList').innerHTML = html;
  }

  // ---------- wire up ----------
  $('connectBtn').addEventListener('click', function () { if (account) disconnectEvm(); else connect(); });
  $('connectSolBtn').addEventListener('click', function () { if (solPubkey) disconnectSolana(); else connectSolana(); });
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
    if (!account && !solPubkey) return;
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
  // Pools deployed but with NO liquidity yet (USDT, tROME, wBTC) —
  // disable their options too, so nobody can quote/swap against an empty
  // pool. Remove a symbol from this list once its pool is seeded.
  // wUSDC seeded 2 Dec 2026 (5 USDC + 5 wUSDC) and wSOL seeded 2 Dec 2026
  // (2 USDC + 0.02 wSOL) — both removed from this list.
  ['USDT', 'tROME', 'wBTC'].forEach(function (sym) {
    ['payTokenSel', 'receiveTokenSel', 'lpPoolSel'].forEach(function (id) {
      var sel = $(id);
      for (var i = 0; i < sel.options.length; i++) {
        if (sel.options[i].value === sym) {
          sel.options[i].disabled = true;
          sel.options[i].textContent = sel.options[i].textContent + ' (no liquidity)';
        }
      }
    });
  });
  $('bridgeBtn').addEventListener('click', bridge);
  $('bridgeDirUsdc').addEventListener('click', function () { setBridgeDir('usdc'); });
  $('bridgeDirSol').addEventListener('click', function () { setBridgeDir('sol'); });
  $('bridgeSolBtn').addEventListener('click', bridgeSol);
  $('bridgeSolAssetSol').addEventListener('click', function () { setBridgeSolAsset('sol'); });
  $('bridgeSolAssetUsdc').addEventListener('click', function () { setBridgeSolAsset('usdc'); });
  $('bridgeUsdcSolBtn').addEventListener('click', bridgeUsdcSol);
  $('bridgeAmount').addEventListener('input', updateBridgeEstimates);
  $('bridgeSolAmount').addEventListener('input', updateBridgeEstimates);
  $('bridgeUsdcSolAmount').addEventListener('input', updateBridgeEstimates);
  $('bridgeUsdcSolMaxBtn').addEventListener('click', function () {
    if (solUsdc6Bal == null) { log('bridgeLog', 'Connect your Solana wallet first to see the devnet USDC balance.', 'warn'); return; }
    $('bridgeUsdcSolAmount').value = (Number(solUsdc6Bal) / 1e6).toFixed(6);
    updateBridgeEstimates();
  });
  $('bridgeUsdcMaxBtn').addEventListener('click', function () {
    if (sepoliaUsdcBal == null) { log('bridgeLog', 'Connect your EVM wallet first to see the Sepolia USDC balance.', 'warn'); return; }
    $('bridgeAmount').value = fmt6(sepoliaUsdcBal);
    updateBridgeEstimates();
  });
  $('bridgeSolMaxBtn').addEventListener('click', function () {
    if (solLamportsBal == null) { log('bridgeLog', 'Connect your Solana wallet first to see the SOL balance.', 'warn'); return; }
    var maxSol = Math.max(0, (solLamportsBal - 1000000) / 1e9); // leave 0.001 SOL for the Solana tx fee
    $('bridgeSolAmount').value = maxSol.toFixed(3);
    updateBridgeEstimates();
  });
  updateBridgeEstimates();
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
        $('connectBtn').textContent = 'Connect Wallet';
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
