<div align="center">

<img src="app/public/blink.png" width="96" alt="Plumbline logo" />

# Plumbline

**Pay for construction work only when it checks true.**

Milestone escrow for building projects on Solana. The client locks USDC per stage, the contractor submits site evidence,
and an independent inspector verifies the work before the program releases a single dollar.

[**Live app → plumbline.baronal.xyz**](https://plumbline.baronal.xyz) ·
[Program on Explorer](https://explorer.solana.com/address/3FtDNgwtU5EktEUDVgFx9wx1vmse2tLuCXRM3bvcX5Vo?cluster=devnet) ·
[Live job](https://plumbline.baronal.xyz/#/job/5VcJLHdjtgZwPFTr23eXbuUEr6H7dRGwjsk57hNPRn8D) ·
[Pay a milestone via Blink](#blink-pay-the-contractor-from-anywhere)

`Solana devnet` · `Anchor 0.31` · `USDC (SPL Token)` · `Solana Actions` · `React + Vite` · `Supabase` · `Vercel`

</div>

![Plumbline home page: the hero shows a live job read from Solana, with milestones, amounts, the site photo and its AI verdict](docs/screenshots/home.png)

---

## Contents

- [Why this exists](#why-this-exists)
- [How it works](#how-it-works)
- [Screenshots](#screenshots)
- [Architecture](#architecture)
- [The Solana program](#the-solana-program)
- [AI evidence check](#ai-evidence-check)
- [Blink: pay the contractor from anywhere](#blink-pay-the-contractor-from-anywhere)
- [Security model](#security-model)
- [Deployment and live proof](#deployment-and-live-proof)
- [Run it yourself](#run-it-yourself)
- [Tests](#tests)
- [Repository layout](#repository-layout)
- [Construction glossary](#construction-glossary)
- [Limitations and roadmap](#limitations-and-roadmap)
- [Author](#author)

---

## Why this exists

A **plumb line** is the weighted string a mason holds against a wall to check it is true before the work moves on.
Plumbline does the same for money.

Most buildings in Nigeria, and across much of the world, are paid for in stages, on trust:

| Who | The problem today |
|---|---|
| **Client** | Pays ahead for foundation, blockwork or roofing they can't see or verify. Diaspora clients often fund houses they never visit. |
| **Contractor** | Finishes a stage, then chases payment from a client who keeps finding reasons not to pay. |
| **Engineer / inspector** | Inspects the site, but their sign-off has no direct link to the money. |
| **Evidence** | WhatsApp photos can be old, reused, or from someone else's site. |

When trust breaks, sites are abandoned half-built and the money is gone. Plumbline replaces that trust with two rules
the Solana program enforces:

> **No payout without an independent inspector's approval.**
> **No indefinite withholding once the work is approved.**

---

## How it works

```mermaid
sequenceDiagram
    autonumber
    actor C as Client
    actor K as Contractor
    actor I as Inspector
    participant P as Plumbline program
    participant V as Vault (PDA)
    participant AI as AI check

    C->>P: create_job (contractor, inspector, milestone amounts, review window, deadline)
    C->>V: fund_job: total USDC locked in a program-owned vault
    K->>P: submit_milestone (SHA-256 of site photo + link)
    I->>AI: run evidence check (advisory)
    AI-->>I: supported / unclear / mismatch, with reasons
    I->>P: attest_milestone (approve or reject)
    Note over K,I: rejected → contractor fixes the work and resubmits
    C->>P: approve_milestone (optional: pay now)
    Note over C,P: or the review window passes with no client action
    K->>P: release_milestone (anyone may call it, e.g. via the Blink)
    V-->>K: USDC paid to the contractor on record
    C->>P: reclaim_remaining after the deadline (unverified stages only)
    C->>P: close_job when settled: rent returned
```

| # | Instruction | Signer | What it does |
|---|---|---|---|
| 1 | `create_job` | Client | Names the contractor and inspector, sets up to 6 milestone amounts, a review window (≤ 30 days) and a deadline |
| 2 | `fund_job` | Client | Moves the full total into the vault PDA |
| 3 | `submit_milestone` | Contractor | Commits the SHA-256 of the evidence and its storage path. Must be the next unpaid milestone. |
| 4 | `attest_milestone` | Inspector | Approves (starts the review window) or rejects (contractor may resubmit) |
| 5 | `approve_milestone` | Client | Optional sign-off so payment goes out immediately |
| 6 | `release_milestone` | **Anyone** | Pays the contractor once the inspector approved **and** the client signed off or the review window passed |
| 7 | `reclaim_remaining` | Client | After the deadline, refunds milestones the inspector never approved. Approved work stays payable. |
| 8 | `close_job` | Client | Closes a never-funded or fully settled job and returns the rent of both accounts |

---

## Screenshots

**A paid milestone.** The site photo's fingerprint is on-chain. The AI read the photo against the milestone's scope (BOQ)
before the inspector approved, and the server re-hashed the stored file to prove it wasn't swapped.

![Paid milestone with photo evidence and an AI check that supports the claim](docs/screenshots/job_paid.png)

**A false claim caught.** The same rebar photo submitted as "Roofing": the AI flags a mismatch at 98% confidence and
says why.

![AI check flagging a roofing claim made with a photo of reinforcement work](docs/screenshots/ai_mismatch.png)

**Approved and ready to pay.** Once the inspector approves, the milestone offers a payout link (Blink) that anyone can
use to release the money to the contractor.

![Approved milestone with an Open as Blink payout link](docs/screenshots/blink_share.png)

<table>
<tr>
<td width="50%"><b>Job overview.</b> Who the three parties are, what's paid, refunded and still in escrow, and what's left to do.<br/><br/><img src="docs/screenshots/job_head.png" alt="Job overview with paid and escrow totals and the three parties"/></td>
<td width="50%"><b>Built for phones.</b> Most clients and contractors will open this on a phone, inside a wallet's browser.<br/><br/><img src="docs/screenshots/mobile.png" alt="Home page and job page on a phone"/></td>
</tr>
</table>

---

## Architecture

```mermaid
flowchart LR
    subgraph Users
        C[Client]
        K[Contractor]
        I[Inspector]
        A[Anyone with the<br/>payout link]
    end

    subgraph Web["Vercel · plumbline.baronal.xyz"]
        UI[React app<br/>Wallet Adapter + Anchor client]
        CHK["/api/check-evidence<br/>AI evidence check"]
        ACT["/api/actions/release<br/>Solana Action (Blink)"]
    end

    subgraph Solana["Solana devnet"]
        PRG[Plumbline program<br/>3FtD…X5Vo]
        JOB[(Job PDA)]
        VLT[(Vault PDA<br/>USDC token account)]
        TOK[SPL Token program]
    end

    subgraph Supa["Supabase"]
        BKT[(evidence bucket<br/>site photos)]
        META[(job_meta<br/>titles, site, BOQ)]
        AIC[(ai_checks<br/>reports)]
    end

    LLM[Vision model<br/>Groq · Qwen]

    C & K & I --> UI
    UI -- signed transactions --> PRG
    PRG --> JOB
    PRG -- CPI transfer / close --> TOK --> VLT
    UI -- upload photo --> BKT
    UI -- descriptions --> META
    UI -- run check --> CHK
    CHK -- read job via RPC --> JOB
    CHK -- download + re-hash --> BKT
    CHK --> LLM
    CHK -- service role --> AIC
    A -- dial.to / wallets --> ACT
    ACT -- read job via RPC --> JOB
    ACT -- unsigned tx --> A
```

**What lives where.** Anything that moves or guards money is on Solana. Anything too large or too wordy for the chain
lives in Supabase, and is either checked against the chain or advisory.

| On Solana: enforced, public, permanent | Off-chain: stored, verifiable |
|---|---|
| Who the client, contractor and inspector are | Project title, site location, milestone names and BOQ scope (`job_meta`, insert-once, must match the on-chain client) |
| Milestone amounts, locked in a program-owned vault | The evidence photos (public bucket; path contains the hash) |
| SHA-256 of each submission and when it was made | AI check reports (`ai_checks`, written only by the server) |
| Every approval, rejection, sign-off, release, refund and closure (as events) | Contact messages |

**Tech stack**

| Layer | Choice | Why |
|---|---|---|
| Program | Rust, Anchor 0.31, SPL Token | PDAs for job and vault, typed accounts, `has_one` checks, events |
| Frontend | React 18, Vite, Solana Wallet Adapter, `@coral-xyz/anchor` | Works in Phantom/Solflare in-app browsers; read-only view without a wallet |
| Serverless | Vercel Functions (Node 22) | AI check and Blink endpoints next to the app |
| Storage | Supabase (Postgres + Storage, row-level security) | Evidence files, descriptions, AI reports |
| AI | Groq (Qwen vision), with OpenAI-compatible, Gemini and Anthropic fallbacks | Fast, cheap image reasoning; provider chosen by env |
| RPC | Helius devnet | Reliable devnet RPC for the app and server |

---

## The Solana program

Source: [`programs/milestone_escrow/src`](programs/milestone_escrow/src) · Program ID `3FtDNgwtU5EktEUDVgFx9wx1vmse2tLuCXRM3bvcX5Vo`

### Accounts

| Account | Seeds | Owner | Holds |
|---|---|---|---|
| `Job` | `["job", client, job_id (u64 LE)]` | Plumbline | Parties, mint, amounts, review window, deadline, status, 6 milestone slots (1,136 bytes) |
| Vault | `["vault", job]` | SPL Token (authority: the Job PDA) | The escrowed USDC. Only the program, signing as the Job PDA, can move it. |

```text
Job (8-byte discriminator + 1,128 bytes)
├── client, contractor, inspector, mint      4 × Pubkey
├── job_id, total, released, refunded         u64
├── review_window, deadline                   i64
├── milestone_count, status, bump, vault_bump u8
└── milestones[6]
    ├── amount            u64
    ├── status            Pending | Submitted | Approved | Rejected | Released | Cancelled
    ├── client_approved   bool
    ├── evidence_hash     [u8; 32]   SHA-256 of the file
    ├── evidence_uri      String ≤ 96 bytes
    └── submitted_at, attested_at   i64
```

Everything lives in one fixed-size account, so the app can list all of a wallet's jobs with a single
`getProgramAccounts` filter per role (byte offsets 8, 40 and 72).

### State machines

```mermaid
stateDiagram-v2
    direction LR
    [*] --> Pending
    Pending --> Submitted: contractor submits evidence
    Submitted --> Approved: inspector approves
    Submitted --> Rejected: inspector rejects
    Rejected --> Submitted: contractor resubmits
    Approved --> Released: client signs off, or review window passes
    Pending --> Cancelled: deadline passes, client reclaims
    Submitted --> Cancelled: deadline passes, client reclaims
    Rejected --> Cancelled: deadline passes, client reclaims
    Released --> [*]
    Cancelled --> [*]
```

```mermaid
stateDiagram-v2
    direction LR
    [*] --> Created: create_job
    Created --> Active: fund_job
    Created --> Closed: close_job (cancel)
    Active --> Completed: every milestone Released or Cancelled
    Completed --> Closed: close_job (rent back to client)
    Closed --> [*]
```

### Events

`JobCreated` · `JobFunded` · `MilestoneSubmitted` · `MilestoneAttested` · `MilestoneClientApproved` ·
`MilestoneReleased` · `RemainingReclaimed` · `JobClosed`. These are emitted with `emit!`, so the full history of a job
can be rebuilt from its transactions even after the account is closed.

### Errors

| Code | Name | Meaning |
|---|---|---|
| 6000 | `InvalidMilestoneCount` | Milestone count must be between 1 and 6 |
| 6001 | `InvalidAmount` | Milestone amounts must be greater than zero |
| 6002 | `InvalidReviewWindow` | Review window is out of range |
| 6003 | `InvalidDeadline` | Deadline must be in the future |
| 6004 | `RolesMustBeDistinct` | Client, contractor and inspector must be three different wallets |
| 6005 | `MathOverflow` | Arithmetic overflow |
| 6006 | `Unauthorized` | Signer is not authorized for this action |
| 6007 | `InvalidJobStatus` | Job is not in the right state for this action |
| 6008 | `InvalidMilestoneIndex` | Milestone index out of range |
| 6009 | `InvalidMilestoneStatus` | Milestone is not in the right state for this action |
| 6010 | `OutOfOrder` | Previous milestone must be released first |
| 6011 | `EmptyEvidenceHash` | Evidence hash cannot be empty |
| 6012 | `EvidenceUriTooLong` | Evidence URI is too long |
| 6013 | `NotInspectorApproved` | Inspector has not approved this milestone |
| 6014 | `ReviewWindowOpen` | Review window is still open and the client has not approved |
| 6015 | `DeadlineNotReached` | Job deadline has not passed yet |
| 6016 | `NothingToReclaim` | Nothing to reclaim |
| 6017 | `VaultNotEmpty` | Vault still holds tokens |

---

## AI evidence check

`POST /api/check-evidence { "job": "<address>", "index": 0 }`. It's advisory: it never signs a transaction or
moves funds. The inspector decides.

```mermaid
flowchart TD
    R[Request: job + milestone index] --> L[Read the Job account from Solana]
    L --> S{Milestone submitted?}
    S -- no --> X1[Refuse]
    S -- yes --> Ca{Report cached for this hash?}
    Ca -- yes --> Out[Return the report]
    Ca -- no --> P{Evidence path belongs to this job and milestone?}
    P -- no --> X2[Refuse]
    P -- yes --> D[Download the file and recompute SHA-256]
    D --> H{Matches the hash committed on-chain?}
    H -- no --> IF[Verdict: integrity_failed]
    H -- yes --> V[Vision model: photo vs claimed stage,<br/>BOQ scope and Nigerian stage sequence]
    V --> N[Normalise: supported · unclear · mismatch,<br/>confidence, observed stage, reasons]
    IF --> W[(Save to ai_checks)]
    N --> W --> Out
```

- **The server trusts nothing from the browser** except the job address and milestone index. Everything else is read
  from the chain.
- **The prompt knows building.** It includes the milestone's BOQ scope and a reference sequence of Nigerian building
  stages (setting out → foundation → DPC → oversite → blockwork → lintel → wall plate → roofing), so "roofing" claimed
  with a photo of rebar work is caught.
- **Same answer for everyone.** Reports are stored, so the client, contractor and inspector all see the same verdict.
- **Can't be spammed.** A forced re-run waits 10 minutes after the last check of the same file, and each milestone
  gets at most 5 model calls per 24 hours. Limits are counted from stored reports, so they hold across every server
  instance.

---

## Blink: pay the contractor from anywhere

Releasing is **permissionless** in the program: once the inspector approved a milestone and the client signed off (or
the review window passed), anyone may trigger the payout, and the money can only go to the contractor recorded on the
job. That makes the payout safe to share as a [Solana Action](https://solana.com/docs/advanced/actions) (Blink): a
link that renders as a "Release payment" button in Blink-aware wallets and sites.

```text
GET  /api/actions/release?job=<job>          → card with one button per payable milestone (disabled, with the reason, when nothing is due)
POST /api/actions/release?job=<job>&index=N  → unsigned transaction: create the contractor's USDC account if missing + release_milestone
```

- `actions.json` at the domain root maps `/api/actions/**`. The responses carry the CORS, `X-Action-Version` and
  `X-Blockchain-Ids` (devnet) headers that Blink clients require.
- The transaction is built without web3.js, which doesn't load cleanly on Vercel's ESM runtime: a ~190-line builder
  ([`app/server/solana.ts`](app/server/solana.ts)) plus `@noble/curves` for program-derived addresses. Its addresses
  and instructions were checked against web3.js over randomized runs and match exactly.
- **Proven on devnet:** in [`scripts/blink-e2e.ts`](scripts/blink-e2e.ts) a wallet with no role on the job opened the
  Blink, signed, and the contractor received exactly 1.2.
- **Try it:** milestone 2 of the ["Office block, Yaba" job](https://plumbline.baronal.xyz/#/job/FzAUBkwVM9JfNsfCkf7NnsYpRFMKkS46BYgfBVXYatSw)
  is approved and waiting. Open it in the app, connect any devnet wallet and press **Release**: the button appears for
  every wallet, not just the parties. Blink-aware clients can render the same payout from the Action URL
  `https://plumbline.baronal.xyz/api/actions/release?job=FzAUBkwVM9JfNsfCkf7NnsYpRFMKkS46BYgfBVXYatSw`.
  (As of 28 Nov 2026, dial.to, which the app's "Open as Blink" button points to, returns "deployment paused", so the
  Blink card can't be opened there right now. The Action endpoint itself is unaffected.)

---

## Security model

| Threat | What stops it |
|---|---|
| Client pays out unverified work, or contractor gets paid without inspection | `release_milestone` requires the milestone to be `Approved` by the inspector |
| Client sits on approved work forever | Release opens automatically when the review window ends |
| Caller redirects the payout | The destination must be a token account owned by `job.contractor` for `job.mint` |
| Contractor claims stages out of order | `submit_milestone` requires every earlier milestone to be `Released` |
| Double payment | A milestone moves to `Released` once. Totals use checked arithmetic. |
| One person plays two roles | Client, contractor and inspector must be three distinct keys |
| Funds stuck if the work stops | After the deadline the client reclaims unverified milestones. Approved work stays payable. |
| Closing a job to escape the escrow | `close_job` only works on `Created` or `Completed` jobs with an empty vault |
| Evidence swapped after submission | Its SHA-256 is on-chain. The AI check re-hashes the stored file and refuses on mismatch. |
| Descriptions forged by someone else | `job_meta` is insert-once, and the app only shows rows whose `client` matches the on-chain job |
| AI decides who gets paid | It can't. It never signs or moves funds. |

**Upgradeability.** On devnet the program is upgradeable by its deployer so bugs can be fixed during testing. For
mainnet, upgrade authority moves to a multisig or is revoked, so the rules can't change under a live job.

---

## Deployment and live proof

| | |
|---|---|
| Network | Solana **devnet** |
| Program ID | [`3FtDNgwtU5EktEUDVgFx9wx1vmse2tLuCXRM3bvcX5Vo`](https://explorer.solana.com/address/3FtDNgwtU5EktEUDVgFx9wx1vmse2tLuCXRM3bvcX5Vo?cluster=devnet) |
| Live app | https://plumbline.baronal.xyz (mirror: https://plumbline-0x-baqi.vercel.app) |
| Blink endpoint | `https://plumbline.baronal.xyz/api/actions/release?job=<job>` |
| Payment token | Circle devnet USDC `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` (any 6-decimal SPL mint works) |

Real jobs on devnet, all readable without a wallet:

| Job | What it shows | Script |
|---|---|---|
| [`5VcJ…Rn8D` · Duplex, Lekki](https://plumbline.baronal.xyz/#/job/5VcJLHdjtgZwPFTr23eXbuUEr6H7dRGwjsk57hNPRn8D) | Rebar photo hashed on-chain → AI **supported (85%)** → inspector approved → client signed off → 1.5 paid | `live-e2e.ts` |
| [`BNA8…vunp` · Bungalow, Ikorodu](https://plumbline.baronal.xyz/#/job/BNA8cKx58nErzP9vGyp7QyxfXRpQxA9uE6GqZ1rGvunp) | "Roofing" claimed with a rebar photo → AI **mismatch (98%)** | `live-e2e.ts` |
| [`FzAU…atSw` · Office block, Yaba](https://plumbline.baronal.xyz/#/job/FzAUBkwVM9JfNsfCkf7NnsYpRFMKkS46BYgfBVXYatSw) | Milestone 1 paid **through the Blink** by an unrelated wallet. Milestone 2 waiting for anyone to release. | `blink-e2e.ts` |
| [`5KY5…WaaW`](https://plumbline.baronal.xyz/#/job/5KY5cZgZ4atX2tY4yuipp2cQmQaHpSX287GWuCmsWaaW) | Submit → inspector **rejects** → resubmit → approve → sign-off → release | `devnet-smoke.ts` |

The automated runs use a 6-decimal test token instead of devnet USDC, and the app labels them "test USDC".

---

## Run it yourself

**Requirements:** Rust, Solana CLI 2.3.x, Anchor 0.31.x, Node 20+, Yarn.

```bash
git clone https://github.com/0xBaqi/plumbline && cd plumbline

# 1. Program
yarn install
anchor build
anchor test --skip-build              # 11 tests on a local validator
(cd tests-native && cargo test)       # 4 native tests (solana-program-test)

# 2. Deploy (devnet)
solana config set --url devnet
anchor deploy --provider.cluster devnet
./sync-idl.sh                         # copy the IDL into the frontend

# 3. Backend: create a Supabase project, then run supabase/schema.sql in its SQL editor

# 4. Frontend + API
cd app
npm install
npm run dev                           # http://localhost:5173
```

The program pins `rust-version = 1.84` (Solana platform-tools' Rust), and `.cargo/config.toml` makes cargo choose
dependency versions that compile with it. The native tests are a separate workspace because `solana-program-test`
needs newer Rust.

**Environment variables** (Vercel project or `app/.env`):

| Variable | Where | Purpose |
|---|---|---|
| `VITE_RPC_URL` | browser | Devnet RPC for the app (e.g. Helius) |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | browser | Supabase project URL and publishable key |
| `SOLANA_RPC_URL` | server | RPC for the AI check and Blink |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | server | Download evidence, write AI reports |
| `GROQ_API_KEY` (or `OPENAI_COMPAT_*`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`) | server | Vision model for the AI check. The first key present is used. |

**Try the whole flow with three wallets:** switch Phantom to devnet (Settings → Developer settings → Testnet mode),
create Client, Contractor and Inspector accounts, get devnet SOL from [faucet.solana.com](https://faucet.solana.com)
and devnet USDC from [faucet.circle.com](https://faucet.circle.com), then follow the "Try it" steps on
[the How it works page](https://plumbline.baronal.xyz/#/how/try).

---

## Tests

| Suite | Count | Runs |
|---|---|---|
| `tests/milestone_escrow.ts` | 11 | `anchor test` on a local validator with the compiled program |
| `tests-native/tests/flow.rs` | 4 | Native, in-process with `solana-program-test` and the real SPL Token program |
| `app/server/evidenceCheck.test.ts` | 12 | `npx tsx --test server/evidenceCheck.test.ts` (AI check logic, providers mocked) |
| `scripts/live-e2e.ts`, `scripts/blink-e2e.ts` | end-to-end | Against devnet, Supabase and the deployed API |

Covered scenarios:

- one wallet holding two roles is rejected
- create and fund; double funding rejected
- unauthorized submit or attest rejected; out-of-order submit rejected
- no release before inspector approval, even with client sign-off
- inspector rejection → contractor resubmission → approval
- release held during the review window, paid on client sign-off, no double payment
- payout to a stranger's token account rejected
- auto-release after the review window with no client action
- reclaim blocked before the deadline; approved work still payable after it
- reclaim of unverified milestones after the deadline marks the job completed
- `close_job`: blocked while money is held, client-only, rent returned, unfunded jobs cancellable
- AI check: refuses unsubmitted milestones, foreign evidence paths and tampered files; caches by hash; re-run cooldown (10 min) and daily cap (5 model calls per milestone)

---

## Repository layout

```text
programs/milestone_escrow/src/
  lib.rs                 instruction entry points
  instructions.rs        all instruction logic and account validation
  state.rs               Job and Milestone accounts, status enums
  errors.rs, events.rs
tests/                   TypeScript tests (anchor test)
tests-native/            native Rust tests, separate workspace
scripts/
  devnet-smoke.ts        full flow incl. rejection on devnet
  live-e2e.ts            live stack: chain + Supabase + AI check
  blink-e2e.ts           pays a milestone through the Blink as a stranger wallet
app/
  src/                   React app: App.tsx (routes, job and milestone views), Landing.tsx, escrow.ts (Anchor client), backend.ts (Supabase)
  api/check-evidence.ts  AI evidence check endpoint
  api/actions/release.ts Blink endpoint
  server/                check logic, chain reader, tx builder, AI providers, tests
  public/                favicon, Blink icon, actions.json
supabase/schema.sql      storage bucket, tables and row-level security
docs/screenshots/        images used in this README
```

---

## Construction glossary

| Term | Meaning |
|---|---|
| **BOQ** (Bill of Quantities) | The itemised list of work and materials for a stage. Each Plumbline milestone carries its BOQ scope, which the inspector and the AI judge against. |
| **Setting out** | Marking the building's position and levels on site before excavation |
| **Foundation / footing** | The concrete base that carries the building's load into the ground |
| **DPC** (Damp-Proof Course) | A waterproof layer in the wall just above ground level; "foundation to DPC" is a common first payment stage |
| **Oversite concrete** | The ground-floor slab cast over the hardcore fill |
| **Blockwork** | Sandcrete block walls (6" or 9") laid in courses |
| **Lintel** | The reinforced concrete beam over door and window openings; "blockwork to lintel" is a common stage |
| **Wall plate** | The top course where the roof structure sits |
| **Reinforcement (rebar)** | Steel bars fixed and tied to a bending schedule before concrete is poured into columns, beams and slabs |
| **Roofing** | Timber trusses and roofing sheets (e.g. longspan aluminium), with fascia boards |
| **Inspector** | An independent engineer or site inspector who verifies each stage before it's paid |

---

## Limitations and roadmap

**Known limitations (v1)**

- **The inspector is trusted.** The client chooses them, so a client and inspector could collude. The contractor sees
  the inspector on-chain before starting work.
- **No on-chain dispute flow yet.** A contractor who disagrees with a rejection has no appeal in the program.
- **A photo isn't proof of quality.** It shows a stage exists, not that the concrete mix or steel grade was right.
  That's what the inspector's site visit is for.
- **Evidence lives off-chain.** The on-chain hash proves it wasn't swapped, not that it's genuine. The AI can't confirm
  where or when a photo was taken.
- **Descriptions live in Supabase,** guarded by insert-once rules and a match against the on-chain client, but not
  hashed into the job account yet.

**Roadmap**

| When | What |
|---|---|
| Next | Dispute and appeal to a second inspector; several photos per milestone; EXIF, geotag and timestamp checks |
| Then | Inspector registry with staked deposits and a public attestation record; descriptions hashed into the job account |
| Later | Naira on/off-ramp partners; mainnet pilot with a developer; BOQ import from quantity surveyors' spreadsheets |

---

## Author

Built by **Abdulbakky Agboola ([@0xBaqi](https://github.com/0xBaqi))**, a civil engineering student at the University of
Lagos, under **Baronal Labs**. Built for the Dev3pack Global Hackathon 2026.

[X @0xBaqi](https://x.com/0xBaqi) · [Telegram](https://t.me/baronal999) ·
[LinkedIn](https://www.linkedin.com/in/abdulbakky-agboola-8bbb2a220)

## License

[MIT](LICENSE)
