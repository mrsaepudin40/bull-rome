const fs = require('fs'); const vm = require('vm');
globalThis.window = globalThis; globalThis.self = globalThis;
delete globalThis.Buffer; // simulate a browser: no Buffer before the bundle loads
vm.runInThisContext(fs.readFileSync('./web/rome-sdk.bundle.js', 'utf8'), { filename: 'rome-sdk.bundle.js' });
console.log('Buffer defined after bundle load:', typeof globalThis.Buffer);
const R = globalThis.RomeSDK;
const pk = new R.PublicKey('4sNyLWKo5vuHwppKdS6PNtjLNdwvnZLsVTQW5XzuyVwS');
const synthHex = R.syntheticAddress(pk.toBase58());
console.log('syntheticAddress:', synthHex);
const mint = new R.PublicKey('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU');
const legs = R.buildFundLeg({ programId: 'RPTWwELXAY4KC9ZPHhaxp7Sq1hHtU3HNEgLbSegCcWf', chainId: 200010, mint, amount: 600000n, wallet: pk, synthetic: synthHex });
console.log('buildFundLeg instructions:', legs.length, '(no signing, no sending)');
console.log('exports OK:', ['submitRomeTxSolanaLane','syntheticAddress','buildFundLeg','buildSweepLeg','Connection','PublicKey'].every(k => typeof R[k] === 'function'));
