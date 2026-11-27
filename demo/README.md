# Demo video recorder

Drives the live app with Playwright and three scripted devnet wallets (client, contractor, inspector),
injected through Wallet Standard the same way Phantom registers itself. No app code path changes for
the recording: every transaction is a real devnet transaction signed by a test keypair.

```
npm i playwright @solana/web3.js
node setup.mjs                # creates keys/contractor.json and keys/inspector.json, funds them with devnet SOL
# put evidence photos in evidence/ (see record.mjs) and blink.png
node record.mjs --rehearsal   # tiny amounts, 3-minute deadline
node record.mjs && node assemble.mjs out
```

The client is your Solana CLI wallet (`CLIENT_KEY` to override); it needs devnet SOL and devnet USDC.
