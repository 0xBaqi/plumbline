# What's left, and who does it

Live site: https://plumbline-0x-baqi.vercel.app
Program (devnet): 3FtDNgwtU5EktEUDVgFx9wx1vmse2tLuCXRM3bvcX5Vo

## Done
- [x] Program built, 9/9 validator tests, deployed to devnet, full job settled on-chain
- [x] Supabase project `plumbline` (London): storage, tables, access rules; security advisor clean
- [x] Code on GitHub `0xBaqi/plumbline`; Vercel project `plumbline` deploys from it
- [x] Site live and public; AI-check API live (waiting on keys below)

## You: three keys, added straight into Vercel (don't paste secrets in chat)
Vercel → project **plumbline** → Settings → Environment Variables → Add (tick Production, Preview, Development):

| Name | Where to get it |
|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | supabase.com → project **plumbline** → Project Settings → API Keys → Secret keys → copy (create one if empty) |
| `GEMINI_API_KEY` | aistudio.google.com → sign in with Google → Get API key → Create API key |
| `VITE_RPC_URL` and `SOLANA_RPC_URL` (edit the existing ones) | helius.dev → Sign up (Google/GitHub) → dashboard → copy the **Devnet** RPC URL (`https://devnet.helius-rpc.com/?api-key=...`) |

Then tell me "keys in" and I'll redeploy (Vercel only picks up new values on a fresh deploy) and run a full job on the live site.

## Then
- [ ] **Me:** full end-to-end run on the live site, demo script, submission text
- [ ] **You:** devnet USDC from faucet.circle.com for the client wallet, record the demo (< 3 min), submit

## Keep safe
`milestone-escrow-keys.zip` = deploy wallet (program upgrade authority) + program keypair. Devnet only, but never commit them.
