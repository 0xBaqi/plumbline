# Milestone Escrow

**Pay for construction work only when it's verified.**

A three-party USDC escrow on Solana for building projects. The client locks funds per milestone (foundation, blockwork, roofing…). The contractor submits evidence. An independent inspector, usually a registered engineer, attests the work before any money moves.

## The problem

In informal construction, including much of Nigeria's, clients pay contractors in advance stages and have no reliable way to confirm work before paying. Contractors in turn wait on clients who delay payment for finished work. Both sides rely on trust, and disputes end in abandoned sites.

Milestone Escrow replaces that trust with a rule enforced on-chain: **no payout without an independent attestation, and no indefinite withholding once the work is attested.**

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
| Devnet | `TODO — paste after anchor deploy` |

## Repo layout

```
programs/milestone_escrow/   Anchor program (Rust)
  src/instructions.rs        all instruction logic
  src/state.rs               Job + Milestone accounts
  tests/flow.rs              native integration tests (solana-program-test)
tests/milestone_escrow.ts    TypeScript tests for anchor test
app/                         React + Vite frontend (wallet adapter, Anchor client)
```

## Run it

Requirements: Rust, Solana CLI 2.x, Anchor 0.31.1, Node 20+, Yarn.

```bash
# Program
yarn install
anchor build
anchor keys sync            # writes your program ID into lib.rs and Anchor.toml
anchor build                # rebuild with the new ID
cargo test -p milestone_escrow --test flow   # fast native tests
anchor test                 # full tests on a local validator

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

`cargo test -p milestone_escrow --test flow` covers:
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

## Known limitations (v1)

- **The inspector is trusted.** The client chooses them, so a client and inspector could collude. v2: inspector staking and slashing, and a reputation record of past attestations.
- **No dispute flow yet.** If the inspector rejects work the contractor believes is complete, there is no appeal on-chain.
- **Evidence lives off-chain.** Only its hash is on-chain, which proves the evidence wasn't swapped after submission but not that it's genuine.
- Milestone labels are stored in the browser for now, not on-chain.

## Roadmap

- AI evidence check: compare site photos and the BOQ line against the claimed milestone and flag mismatches for the inspector. Advisory only; it never moves funds.
- Dispute and appeal with a second inspector.
- Evidence storage in Supabase or IPFS.
- Inspector registry with stake and track record.

## License

MIT
