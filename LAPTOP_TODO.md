# What Baqi has to do himself

Everything else is built and tested. Items marked 📱 work from a phone browser. Items marked 💻 need the laptop.

## Accounts and keys (do these first, about 20 min)

- [ ] 📱 **Supabase**: create a free project at supabase.com.
  - SQL Editor → paste all of `supabase/schema.sql` → Run.
  - Project Settings → API: copy the **Project URL**, the **anon public** key and the **service_role** key. Keep the service_role key secret.
- [ ] 📱 **Gemini API key** (free tier): aistudio.google.com → Get API key. This powers the AI evidence check.
- [ ] 📱 **GitHub**: create a **public** repo named `milestone-escrow` under @0xBaqi. Leave it empty (no README).
- [ ] 📱 **Wallets**: in Phantom, create 3 accounts named Client, Contractor and Inspector. Switch Phantom to Devnet (Settings → Developer settings → Testnet mode).
- [ ] 📱 **Devnet USDC** for the Client account: faucet.circle.com → Solana Devnet.
- [ ] 📱 **Devnet SOL** for all 3 Phantom accounts: faucet.solana.com (or the Dev3pack Telegram faucet).
- [ ] 📱 Claim the Noah AI perk (optional now; the program is already written).

## On the laptop (about 30–40 min, mostly waiting on builds)

### 1. Check tools
```bash
solana --version   # want 2.x
anchor --version   # want 0.31.1   (if not: avm install 0.31.1 && avm use 0.31.1)
node --version     # want 20+
yarn --version     # if missing: npm i -g yarn
```
Send me the output if anything is missing or different.

### 2. Get the code onto GitHub
```bash
unzip milestone-escrow.zip && cd milestone-escrow
git remote add origin https://github.com/0xBaqi/milestone-escrow.git
git branch -M main
git push -u origin main
```

### 3. Deployer wallet with devnet SOL
```bash
solana-keygen new            # skip if ~/.config/solana/id.json already exists
solana config set --url devnet
solana airdrop 2             # repeat, or use the faucet; deploying needs ~3 SOL
solana balance
```

### 4. Build, test, deploy
```bash
yarn install
anchor build
anchor keys sync             # puts YOUR program ID into the code
anchor build                 # rebuild with the new ID
cargo test -p milestone_escrow --test flow     # should print 3 passed
anchor deploy --provider.cluster devnet
./sync-idl.sh                # copies the new IDL into the frontend
```
- [ ] Copy the **Program Id** that `anchor deploy` prints into the Deployment table in `README.md`.
- [ ] Commit and push:
```bash
git add -A && git commit -m "Deploy to devnet" && git push
```
If any command fails, paste me the full error.

### 5. Run the frontend locally (sanity check)
```bash
cd app
cp .env.example .env         # fill in the Supabase URL/keys and GEMINI_API_KEY
npm install
npm run dev
```
Note: `npm run dev` serves the UI only. The AI check runs as a Vercel function, so test it after step 6 (or with `npx vercel dev`).

## Deploy the site (📱 once the code is on GitHub)

- [ ] vercel.com → Add New Project → import `milestone-escrow`.
  - **Root Directory: `app`**. Framework: Vite.
  - Environment variables: everything in `app/.env.example` with real values.
- [ ] Open the live URL and run the full flow once:
  1. Client: create a job (Contractor and Inspector wallet addresses), then Fund.
  2. Contractor: upload a site photo for milestone 1.
  3. Inspector: run the AI check, then Approve.
  4. Client: Sign off → Release. Check the USDC arrived in the Contractor account.
- [ ] Put the live URL in `README.md`.

## Submission (Dev3pack form)

- [ ] Project name + short description
- [ ] Public GitHub link
- [ ] Program ID in README ✓ (step 4)
- [ ] Live demo link (Vercel)
- [ ] Demo video under 3 minutes (I'll write the script)
