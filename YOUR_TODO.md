# What's left, and who does it

Build, tests, toolchain and deployment run in a Vercel cloud sandbox, so no laptop is needed.
Everything below marked **You** works from a phone browser.

## Done
- [x] Program builds for Solana (Anchor, platform-tools 1.48)
- [x] 9/9 tests pass on a local validator with the compiled program; 3/3 native tests; 7/7 AI-check tests
- [x] Program ID fixed: `3FtDNgwtU5EktEUDVgFx9wx1vmse2tLuCXRM3bvcX5Vo`
- [x] Vercel project `milestone-escrow` created (root directory `app`)
- [x] Deployed to devnet (thanks for the SOL) and ran a full job on-chain: contractor paid 2 USDC, 3 USDC still locked for milestone 2

## Blocked on you
- [ ] **You (recommended):** free Helius account (helius.dev) → devnet RPC URL. The public devnet RPC
      rate-limited and dropped transactions during testing; a judge clicking through the demo shouldn't hit that.
- [ ] **You:** Supabase: new free project → SQL Editor → paste `supabase/schema.sql` → Run.
      Then send me the Project URL, the anon key and the service_role key (or add them in Vercel yourself).
- [ ] **You:** Gemini API key from aistudio.google.com.
- [ ] **You:** create an empty public GitHub repo `0xBaqi/milestone-escrow` and tell me. I'll ask for push access and push the code.
- [ ] **You:** devnet USDC (faucet.circle.com) to whichever wallet plays the client in the demo.

## Then I do
- [ ] Push the code to GitHub
- [ ] Connect the repo to the Vercel project, set the environment variables, deploy
- [ ] Run one full job end to end on the live site with test wallets
- [ ] Write the demo video script and the submission text

## Last
- [ ] **You:** record the demo (phone screen recording is fine, under 3 minutes) and submit on Dev3pack

## Keep safe
`milestone-escrow-keys.zip` holds the deploy wallet (the program's upgrade authority) and the program keypair.
They're devnet-only, but without them the program can't be upgraded. Never commit them.
