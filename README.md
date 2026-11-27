# Plumbline

**Pay for construction work only when it checks true.**

A plumb line is the weighted string a mason holds against a wall to check it's true before work moves on. Plumbline does the same for money.

A three-party USDC escrow on Solana for building projects. The client locks funds per milestone (foundation, blockwork, roofing…). The contractor submits evidence. An independent inspector, usually a registered engineer, attests the work before any money moves.

## The problem

In informal construction, including much of Nigeria's, clients pay contractors in advance stages and have no reliable way to confirm work before paying. Contractors in turn wait on clients who delay payment for finished work. Both sides rely on trust, and disputes end in abandoned sites.

Plumbline replaces that trust with a rule enforced on-chain: **no payout without an independent attestation, and no indefinite withholding once the work is attested.**

## How it works

| Step | Who | What happens on-chain |
|---|---|---|
| 1 | Client | `create_job`: sets contractor, inspector, up to 6 milestone amounts, a review window and a deadline |
| 2 | Client | `fund_job`: the total is locked in a vault owned by the program |
| 3 | Contractor | `submit_milestone`: posts a SHA-256 hash of the evidence bundle plus a link |
| 4 | Inspector | `attest_milestone`: approves, or rejects so the contractor can resubmit |
| 5 | Client | `approve_milestone` (optional): signs off to pay immediately |
| 6 | Anyone | `release_milestone`: pays the contractor once the inspector approved **and** either the client signed off or the review window passed |
| 7 | Client | `reclaim_remaining`: after the deadline, refunds milestones the inspector never approved |

### Rules the program enforces
- Funds sit in a PDA token vault. Only the program can move them.
- The inspector is the gate. The client's sign-off speeds payment up but can never release unverified work.
- A silent client can't hold attested work hostage: release opens automatically after the review window.
- Milestones are paid in order.
- Client, contractor and inspector must be three different wallets.
- Payouts go only to the contractor's token account recorded on the job, so a caller can't redirect them.
- Work approved before the deadline stays payable to the contractor after it. Only unverified milestones are refundable.
- Checked arithmetic and a strict state machine. Each milestone can be paid at most once.

## Deployment

| Network | Program ID |
|---|---|
| Devnet | `3FtDNgwtU5EktEUDVgFx9wx1vmse2tLuCXRM3bvcX5Vo` |

Live app: **https://plumbline.baronal.xyz** (mirror: https://plumbline-0x-baqi.vercel.app)

[Program on Solana Explorer](https://explorer.solana.com/address/3FtDNgwtU5EktEUDVgFx9wx1vmse2tLuCXRM3bvcX5Vo?cluster=devnet) ·
[a real job settled on devnet](https://explorer.solana.com/address/5KY5cZgZ4atX2tY4yuipp2cQmQaHpSX287GWuCmsWaaW?cluster=devnet)
(create → fund → submit → inspector rejects → resubmit → inspector approves → client signs off → release; reproduce with `scripts/devnet-smoke.ts`).

Live jobs with real evidence and AI checks (reproduce with `scripts/live-e2e.ts`):

| Job | What it shows |
|---|---|
| [`5VcJ…Rn8D`](https://plumbline.baronal.xyz/#/job/5VcJLHdjtgZwPFTr23eXbuUEr6H7dRGwjsk57hNPRn8D) | Rebar photo hashed on-chain, AI check **supported (85%)**, inspector approved, client signed off, 1.5 paid |
| [`BNA8…vunp`](https://plumbline.baronal.xyz/#/job/BNA8cKx58nErzP9vGyp7QyxfXRpQxA9uE6GqZ1rGvunp) | "Roofing" claimed with the same rebar photo: AI check **mismatch (98%)** |

These automated runs use a 6-decimal test token in place of devnet USDC, and the app labels them "test USDC".

## Blink: pay the contractor from anywhere

Releasing a milestone is permissionless: once the inspector approved it and the client signed off (or the review
window passed), anyone may trigger the payout, and the program only ever pays the contractor recorded on the job.
That makes it safe to share as a [Solana Action](https://solana.com/docs/advanced/actions) (Blink):

```
GET  https://plumbline.baronal.xyz/api/actions/release?job=<job>          → card with a button per payable milestone
POST https://plumbline.baronal.xyz/api/actions/release?job=<job>&index=N  → unsigned transaction for the visitor's wallet
```

Try it on a live job with a milestone ready to pay:
[dial.to → Office block, Yaba](https://dial.to/?action=solana-action:https%3A%2F%2Fplumbline.baronal.xyz%2Fapi%2Factions%2Frelease%3Fjob%3DFzAUBkwVM9JfNsfCkf7NnsYpRFMKkS46BYgfBVXYatSw&cluster=devnet).
Milestone 1 of that job was paid through the Blink by a wallet unrelated to the job (`scripts/blink-e2e.ts`).
Approved milestones in the app show an "Open as Blink" button.

## Closing jobs

`close_job` closes a job that holds no money (never funded, or every milestone paid/refunded) and returns the
rent of the job account and its vault to the client. A funded, unfinished job can never be closed.

## Repo layout

```
programs/milestone_escrow/   Anchor program (Rust)
  src/instructions.rs        all instruction logic
  src/state.rs               Job + Milestone accounts
tests/milestone_escrow.ts    TypeScript tests, run by `anchor test` on a local validator
tests-native/                fast native Rust tests (solana-program-test), separate workspace
app/                         React + Vite frontend (wallet adapter, Anchor client)
  api/check-evidence.ts      Vercel function: AI evidence check
  server/                    check logic, providers, unit tests
supabase/schema.sql          evidence bucket, job descriptions, AI check reports
```

## Run it

Requirements: Rust, Solana CLI 2.3.x, Anchor 0.31.x, Node 20+, Yarn.

The program pins `rust-version = 1.84` (Solana platform-tools' Rust) and `.cargo/config.toml` makes cargo pick dependency versions that compile with it. The native tests live in their own workspace because `solana-program-test` pulls crates that need newer Rust.

```bash
# Program
yarn install
anchor build
anchor test --skip-build    # 11 tests on a local validator with the compiled program
(cd tests-native && cargo test)   # 4 fast native tests

# Deploy
solana config set --url devnet
anchor deploy --provider.cluster devnet
./sync-idl.sh               # copy the new IDL into the frontend

# Frontend
cd app
npm install
npm run dev
```

## Tests

`anchor test` runs 9 TypeScript tests against the compiled program on a local validator (all passing). `tests-native` runs the same scenarios natively. Together they cover:
- rejecting a job where one wallet holds two roles
- create, fund, double-fund rejected
- unauthorized submit and attest rejected, out-of-order submit rejected
- no release before inspector approval, even with client sign-off
- inspector rejection, contractor resubmission, approval
- release held during the review window, paid on client sign-off, no double payment
- payout redirected to a stranger's token account rejected
- auto-release after the review window with no client action
- reclaim blocked before the deadline, attested work still payable after it
- reclaim of unverified milestones after the deadline, job marked completed

## AI evidence check

The inspector can run an AI check on any submitted evidence. The server:
1. reads the milestone from the chain (it trusts nothing the browser sends except the job address and index),
2. downloads the evidence file from storage and recomputes its SHA-256,
3. stops with **integrity failed** if the file doesn't match the hash the contractor committed on-chain,
4. otherwise asks a vision model whether the photo or document shows the claimed construction stage, using the milestone's BOQ scope and a reference sequence of Nigerian building stages (foundation → DPC → oversite → lintel → wall plate → roofing),
5. stores the report so every party sees the same result.

The verdict is **supported**, **unclear** or **mismatch**, with the stage the evidence actually shows and specific observations. It is advisory: it never signs a transaction or moves funds.

Run its tests with `cd app && npx tsx --test server/evidenceCheck.test.ts`.

## Known limitations (v1)

- **The inspector is trusted.** The client chooses them, so a client and inspector could collude. v2: inspector staking and slashing, and a reputation record of past attestations.
- **No dispute flow yet.** If the inspector rejects work the contractor believes is complete, there is no appeal on-chain.
- **Evidence lives off-chain.** Only its hash is on-chain, which proves the evidence wasn't swapped after submission but not that it's genuine.
- Milestone descriptions live in Supabase, not on-chain. The app only shows a description if it was registered by the job's on-chain client.
- The AI can't confirm where or when a photo was taken. That's the inspector's job on site.

## Roadmap

- Dispute and appeal with a second inspector.
- Hash the milestone descriptions into the job account so they're tamper-evident.
- EXIF and geotag checks on site photos.
- Inspector registry with stake and track record.

## License

MIT
