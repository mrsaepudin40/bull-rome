#!/usr/bin/env python3
"""Check Bull Rome 'Used on testnet' (Arena Step 4) progress.

Counts, per BullPool contract on Hadrian, via the Rome Via explorer API:
  GET /api/v1/addresses/{address}/txs  (paginated with ?cursor=)
Metrics vs the milestone: 10,000 tx + 100 distinct wallets + 7 distinct days.
Only successful txs count. Our own wallets (deployer + the two Solana
synthetics) are broken out separately so the "real tester" count is honest.

Usage: python3 check_used_progress.py
"""
import json
import urllib.request
from collections import Counter, defaultdict

BASE = "https://explorer.hadrian.testnet.romeprotocol.xyz/api/v1"

POOLS = {
    "BULL":  "0x6965E94A071eA1AF1e973a2AcCd7F73644677733",
    "wETH":  "0xA2F48d419A78751D56F8198A5aD8F8a48d85EEEa",
    "TSOL":  "0x1d5ce4bf9d235E8eCf50102A2E8BFBEAb989b5b3",
    "TUSDC": "0x4eF9C8265a34def866CCd445d59C9f8D26ece319",
    "USDT":  "0x5099A70b9Af487B7569256374b5A6bF4cC7fe225",
    "tROME": "0x52E30fB5F9b00423B5487F3987FE383f8604a583",
    "wBTC":  "0x568b25EaC76d7A7Ae90E9d7451d57B5EBE5d013F",
    "wUSDC": "0x76DA50feb9Dd4c39Dd683b90493C49e744e0647a",
    "wSOL":  "0xA1f467f18928a59e9dF4c4D2374fD53C9b51231b",
}

# Wallets we control (deployer + Solana synthetics) — their txs are setup/tests,
# not tester usage.
OURS = {
    "0xb8dce4df4d857286dcf04a80c86b1a5e20c51219",  # deployer (Wallet Testnet)
    "0xecacb6f80d96810be4ff6d51860b60fb9eb63628",  # sol7777 synthetic
    "0xbab3663b08b83b07f3d59f2c985736df0cb77578",  # 4sNyLW synthetic
}


def fetch_txs(address):
    """All txs touching `address`, following nextCursor pages."""
    txs, seen, cursor = [], set(), None
    while True:
        url = f"{BASE}/addresses/{address}/txs"
        if cursor:
            url += f"?cursor={cursor}"
        with urllib.request.urlopen(url, timeout=30) as r:
            data = json.load(r)
        for it in data.get("items", []):
            h = it.get("hash")
            if h and h not in seen:
                seen.add(h)
                txs.append(it)
        if not data.get("hasMore") or not data.get("nextCursor"):
            break
        cursor = data["nextCursor"]
    return txs


def main():
    all_txs, per_pool = [], {}
    for sym, addr in POOLS.items():
        txs = fetch_txs(addr)
        ok = [t for t in txs if t.get("status") == "success"]
        per_pool[sym] = ok
        all_txs.extend(ok)
        print(f"{sym:6} pool {addr[:10]}…: {len(ok)} sukses ({len(txs) - len(ok)} gagal)")

    total = len(all_txs)
    wallets = Counter(t["from"].lower() for t in all_txs)
    days = sorted({t["timestamp"][:10] for t in all_txs if t.get("timestamp")})
    methods = Counter(t.get("method", "?").split("(")[0] for t in all_txs)
    ours_n = sum(n for w, n in wallets.items() if w in OURS)
    tester_wallets = {w: n for w, n in wallets.items() if w not in OURS}

    print(f"\n=== Used on testnet — progres vs target 10.000 tx / 100 wallet / 7 hari ===")
    print(f"Total tx sukses ke 9 pool : {total}  ({total / 10000 * 100:.2f}% dari target)")
    print(f"Wallet berbeda            : {len(wallets)}  ({len(wallets) / 100 * 100:.1f}%)")
    print(f"  - wallet kita (setup)   : {len([w for w in wallets if w in OURS])} wallet, {ours_n} tx")
    print(f"  - wallet tester (orang) : {len(tester_wallets)} wallet, {sum(tester_wallets.values())} tx")
    print(f"Hari berbeda (UTC)        : {len(days)}  ({len(days) / 7 * 100:.0f}%) — {', '.join(days) if days else '-'}")
    print(f"Metode                    : {dict(methods)}")
    if tester_wallets:
        print("Wallet tester:")
        for w, n in sorted(tester_wallets.items(), key=lambda kv: -kv[1]):
            print(f"  {w}: {n} tx")


if __name__ == "__main__":
    main()
