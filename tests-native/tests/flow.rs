//! Native integration tests. Runs the program in-process with solana-program-test
//! against the real SPL Token program. Run with: cargo test -p milestone_escrow

use anchor_lang::{InstructionData, ToAccountMetas};
use milestone_escrow::errors::EscrowError;
use sha2::{Digest, Sha256};
use solana_program_test::{processor, BanksClientError, ProgramTest, ProgramTestContext};
use solana_sdk::{
    account_info::AccountInfo,
    clock::Clock,
    entrypoint::ProgramResult,
    instruction::{Instruction, InstructionError},
    program_pack::Pack,
    pubkey::Pubkey,
    signature::{Keypair, Signer},
    system_instruction, system_program,
    transaction::{Transaction, TransactionError},
};

const REVIEW_WINDOW: i64 = 3600;

fn entry(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    // Anchor's entry wants matching lifetimes; leaking is fine inside a test process.
    let accounts: &[AccountInfo] = Box::leak(accounts.to_vec().into_boxed_slice());
    let accounts: &[AccountInfo] = unsafe { std::mem::transmute(accounts) };
    milestone_escrow::entry(program_id, accounts, data)
}

fn code(e: EscrowError) -> u32 {
    anchor_lang::error::ERROR_CODE_OFFSET + e as u32
}

fn hash(s: &str) -> [u8; 32] {
    Sha256::digest(s.as_bytes()).into()
}

struct Env {
    ctx: ProgramTestContext,
    client: Keypair,
    contractor: Keypair,
    inspector: Keypair,
    stranger: Keypair,
    mint: Pubkey,
    client_token: Pubkey,
    contractor_token: Pubkey,
    stranger_token: Pubkey,
}

impl Env {
    async fn new() -> Self {
        let mut pt = ProgramTest::new("milestone_escrow", milestone_escrow::ID, processor!(entry));
        pt.prefer_bpf(false);
        let mut ctx = pt.start_with_context().await;

        let client = Keypair::new();
        let contractor = Keypair::new();
        let inspector = Keypair::new();
        let contractor = env.contractor.insecure_clone();
        for kp in [&client, &contractor, &inspector, &stranger] {
            let ix = system_instruction::transfer(&ctx.payer.pubkey(), &kp.pubkey(), 5_000_000_000);
            let payer = ctx.payer.insecure_clone();
            send(&mut ctx, &[ix], &[&payer]).await.unwrap();
        }

        let mint = Keypair::new();
        let rent = ctx.banks_client.get_rent().await.unwrap();
        let payer = ctx.payer.insecure_clone();
        let ixs = vec![
            system_instruction::create_account(
                &payer.pubkey(),
                &mint.pubkey(),
                rent.minimum_balance(spl_token::state::Mint::LEN),
                spl_token::state::Mint::LEN as u64,
                &spl_token::id(),
            ),
            spl_token::instruction::initialize_mint2(&spl_token::id(), &mint.pubkey(), &payer.pubkey(), None, 6)
                .unwrap(),
        ];
        send(&mut ctx, &ixs, &[&payer, &mint]).await.unwrap();

        let mut env = Env {
            ctx,
            client,
            contractor,
            inspector,
            stranger,
            mint: mint.pubkey(),
            client_token: Pubkey::default(),
            contractor_token: Pubkey::default(),
            stranger_token: Pubkey::default(),
        };
        env.client_token = env.token_account(env.client.pubkey()).await;
        env.contractor_token = env.token_account(env.contractor.pubkey()).await;
        env.stranger_token = env.token_account(env.stranger.pubkey()).await;

        let ix = spl_token::instruction::mint_to(
            &spl_token::id(),
            &env.mint,
            &env.client_token,
            &payer.pubkey(),
            &[],
            100_000_000,
        )
        .unwrap();
        send(&mut env.ctx, &[ix], &[&payer]).await.unwrap();
        env
    }

    async fn token_account(&mut self, owner: Pubkey) -> Pubkey {
        let acc = Keypair::new();
        let payer = self.ctx.payer.insecure_clone();
        let rent = self.ctx.banks_client.get_rent().await.unwrap();
        let ixs = vec![
            system_instruction::create_account(
                &payer.pubkey(),
                &acc.pubkey(),
                rent.minimum_balance(spl_token::state::Account::LEN),
                spl_token::state::Account::LEN as u64,
                &spl_token::id(),
            ),
            spl_token::instruction::initialize_account3(&spl_token::id(), &acc.pubkey(), &self.mint, &owner)
                .unwrap(),
        ];
        send(&mut self.ctx, &ixs, &[&payer, &acc]).await.unwrap();
        acc.pubkey()
    }

    async fn balance(&mut self, acc: Pubkey) -> u64 {
        let a = self.ctx.banks_client.get_account(acc).await.unwrap().unwrap();
        spl_token::state::Account::unpack(&a.data).unwrap().amount
    }

    async fn now(&mut self) -> i64 {
        self.ctx.banks_client.get_sysvar::<Clock>().await.unwrap().unix_timestamp
    }

    async fn warp(&mut self, secs: i64) {
        let mut clock: Clock = self.ctx.banks_client.get_sysvar().await.unwrap();
        clock.unix_timestamp += secs;
        self.ctx.set_sysvar(&clock);
    }

    fn pdas(&self, job_id: u64) -> (Pubkey, Pubkey) {
        let (job, _) = Pubkey::find_program_address(
            &[b"job", self.client.pubkey().as_ref(), &job_id.to_le_bytes()],
            &milestone_escrow::ID,
        );
        let (vault, _) = Pubkey::find_program_address(&[b"vault", job.as_ref()], &milestone_escrow::ID);
        (job, vault)
    }

    async fn create_job(
        &mut self,
        job_id: u64,
        amounts: Vec<u64>,
        inspector: Pubkey,
        deadline_in: i64,
    ) -> Result<(Pubkey, Pubkey), BanksClientError> {
        let (job, vault) = self.pdas(job_id);
        let deadline = self.now().await + deadline_in;
        let ix = Instruction {
            program_id: milestone_escrow::ID,
            accounts: milestone_escrow::accounts::CreateJob {
                client: self.client.pubkey(),
                mint: self.mint,
                job,
                vault,
                token_program: spl_token::id(),
                system_program: system_program::ID,
            }
            .to_account_metas(None),
            data: milestone_escrow::instruction::CreateJob {
                job_id,
                contractor: self.contractor.pubkey(),
                inspector,
                amounts,
                review_window: REVIEW_WINDOW,
                deadline,
            }
            .data(),
        };
        let c = self.client.insecure_clone();
        send(&mut self.ctx, &[ix], &[&c]).await?;
        Ok((job, vault))
    }

    async fn fund(&mut self, job: Pubkey, vault: Pubkey) -> Result<(), BanksClientError> {
        let ix = Instruction {
            program_id: milestone_escrow::ID,
            accounts: milestone_escrow::accounts::FundJob {
                client: self.client.pubkey(),
                job,
                vault,
                client_token: self.client_token,
                token_program: spl_token::id(),
            }
            .to_account_metas(None),
            data: milestone_escrow::instruction::FundJob {}.data(),
        };
        let c = self.client.insecure_clone();
        send(&mut self.ctx, &[ix], &[&c]).await
    }

    async fn submit(&mut self, job: Pubkey, index: u8, tag: &str, signer: &Keypair) -> Result<(), BanksClientError> {
        let ix = Instruction {
            program_id: milestone_escrow::ID,
            accounts: milestone_escrow::accounts::SubmitMilestone { contractor: signer.pubkey(), job }
                .to_account_metas(None),
            data: milestone_escrow::instruction::SubmitMilestone {
                index,
                evidence_hash: hash(tag),
                evidence_uri: format!("ipfs://evidence/{tag}"),
            }
            .data(),
        };
        send(&mut self.ctx, &[ix], &[signer]).await
    }

    async fn attest(&mut self, job: Pubkey, index: u8, approve: bool, signer: &Keypair) -> Result<(), BanksClientError> {
        let ix = Instruction {
            program_id: milestone_escrow::ID,
            accounts: milestone_escrow::accounts::AttestMilestone { inspector: signer.pubkey(), job }
                .to_account_metas(None),
            data: milestone_escrow::instruction::AttestMilestone { index, approve }.data(),
        };
        send(&mut self.ctx, &[ix], &[signer]).await
    }

    async fn approve(&mut self, job: Pubkey, index: u8, signer: &Keypair) -> Result<(), BanksClientError> {
        let ix = Instruction {
            program_id: milestone_escrow::ID,
            accounts: milestone_escrow::accounts::ApproveMilestone { client: signer.pubkey(), job }
                .to_account_metas(None),
            data: milestone_escrow::instruction::ApproveMilestone { index }.data(),
        };
        send(&mut self.ctx, &[ix], &[signer]).await
    }

    async fn release(&mut self, job: Pubkey, vault: Pubkey, index: u8, dest: Pubkey) -> Result<(), BanksClientError> {
        let caller = self.stranger.insecure_clone(); // permissionless: anyone can trigger
        let ix = Instruction {
            program_id: milestone_escrow::ID,
            accounts: milestone_escrow::accounts::ReleaseMilestone {
                caller: caller.pubkey(),
                job,
                vault,
                contractor_token: dest,
                token_program: spl_token::id(),
            }
            .to_account_metas(None),
            data: milestone_escrow::instruction::ReleaseMilestone { index }.data(),
        };
        send(&mut self.ctx, &[ix], &[&caller]).await
    }

    async fn reclaim(&mut self, job: Pubkey, vault: Pubkey) -> Result<(), BanksClientError> {
        let ix = Instruction {
            program_id: milestone_escrow::ID,
            accounts: milestone_escrow::accounts::ReclaimRemaining {
                client: self.client.pubkey(),
                job,
                vault,
                client_token: self.client_token,
                token_program: spl_token::id(),
            }
            .to_account_metas(None),
            data: milestone_escrow::instruction::ReclaimRemaining {}.data(),
        };
        let c = self.client.insecure_clone();
        send(&mut self.ctx, &[ix], &[&c]).await
    }

    async fn close(&mut self, job: Pubkey, vault: Pubkey, signer: &Keypair) -> Result<(), BanksClientError> {
        let ix = Instruction {
            program_id: milestone_escrow::ID,
            accounts: milestone_escrow::accounts::CloseJob {
                client: signer.pubkey(),
                job,
                vault,
                token_program: spl_token::id(),
            }
            .to_account_metas(None),
            data: milestone_escrow::instruction::CloseJob {}.data(),
        };
        send(&mut self.ctx, &[ix], &[signer]).await
    }

    async fn lamports(&mut self, key: Pubkey) -> u64 {
        self.ctx.banks_client.get_balance(key).await.unwrap()
    }
}

async fn send(ctx: &mut ProgramTestContext, ixs: &[Instruction], signers: &[&Keypair]) -> Result<(), BanksClientError> {
    let blockhash = ctx.get_new_latest_blockhash().await.unwrap();
    let tx = Transaction::new_signed_with_payer(ixs, Some(&signers[0].pubkey()), signers, blockhash);
    ctx.banks_client.process_transaction(tx).await
}

fn custom_code(r: Result<(), BanksClientError>) -> u32 {
    match r {
        Err(BanksClientError::TransactionError(TransactionError::InstructionError(_, InstructionError::Custom(c))))
        | Err(BanksClientError::SimulationError {
            err: TransactionError::InstructionError(_, InstructionError::Custom(c)),
            ..
        }) => c,
        other => panic!("expected custom program error, got {other:?}"),
    }
}

fn assert_err(r: Result<(), BanksClientError>, e: EscrowError) {
    assert_eq!(custom_code(r), code(e));
}

#[tokio::test]
async fn rejects_duplicate_roles() {
    let mut env = Env::new().await;
    let r = env.create_job(1, vec![100], env.client.pubkey(), 3600).await.map(|_| ());
    assert_err(r, EscrowError::RolesMustBeDistinct);
}

#[tokio::test]
async fn full_happy_path_with_rejection_and_auto_release() {
    let mut env = Env::new().await;
    let inspector = env.inspector.pubkey();
    let (job, vault) = env
        .create_job(7, vec![1_000_000, 2_000_000, 3_000_000], inspector, 30 * 86400)
        .await
        .unwrap();

    env.fund(job, vault).await.unwrap();
    assert_eq!(env.balance(vault).await, 6_000_000);
    assert_err(env.fund(job, vault).await, EscrowError::InvalidJobStatus);

    let contractor = env.contractor.insecure_clone();
    let inspector_kp = env.inspector.insecure_clone();
    let stranger = env.stranger.insecure_clone();
    let client = env.client.insecure_clone();

    // Only the contractor submits, and only in order.
    assert_err(env.submit(job, 0, "x", &stranger).await, EscrowError::Unauthorized);
    assert_err(env.submit(job, 1, "skip", &contractor).await, EscrowError::OutOfOrder);
    env.submit(job, 0, "foundation-v1", &contractor).await.unwrap();

    // No money before the inspector approves, even with client sign-off.
    env.approve(job, 0, &client).await.unwrap();
    assert_err(env.release(job, vault, 0, env.contractor_token).await, EscrowError::NotInspectorApproved);

    // Only the inspector attests; a rejection lets the contractor resubmit.
    assert_err(env.attest(job, 0, true, &stranger).await, EscrowError::Unauthorized);
    env.attest(job, 0, false, &inspector_kp).await.unwrap();
    env.submit(job, 0, "foundation-v2", &contractor).await.unwrap();
    env.attest(job, 0, true, &inspector_kp).await.unwrap();

    // Resubmission cleared the earlier client sign-off, so the window applies.
    assert_err(env.release(job, vault, 0, env.contractor_token).await, EscrowError::ReviewWindowOpen);
    env.approve(job, 0, &client).await.unwrap();

    // Can't redirect the payout to someone else's token account.
    let bad = env.release(job, vault, 0, env.stranger_token).await;
    assert!(bad.is_err(), "payout to stranger must fail");

    env.release(job, vault, 0, env.contractor_token).await.unwrap();
    assert_eq!(env.balance(env.contractor_token).await, 1_000_000);
    assert_err(env.release(job, vault, 0, env.contractor_token).await, EscrowError::NotInspectorApproved);

    // Milestone 2: no client sign-off, released after the review window.
    env.submit(job, 1, "walls", &contractor).await.unwrap();
    env.attest(job, 1, true, &inspector_kp).await.unwrap();
    assert_err(env.release(job, vault, 1, env.contractor_token).await, EscrowError::ReviewWindowOpen);
    env.warp(REVIEW_WINDOW + 1).await;
    env.release(job, vault, 1, env.contractor_token).await.unwrap();
    assert_eq!(env.balance(env.contractor_token).await, 3_000_000);

    // Deadline not reached yet.
    assert_err(env.reclaim(job, vault).await, EscrowError::DeadlineNotReached);

    // Milestone 3 approved by inspector before deadline stays payable after it.
    env.submit(job, 2, "roof", &contractor).await.unwrap();
    env.attest(job, 2, true, &inspector_kp).await.unwrap();
    env.warp(31 * 86400).await;
    assert_err(env.reclaim(job, vault).await, EscrowError::NothingToReclaim);
    env.release(job, vault, 2, env.contractor_token).await.unwrap();
    assert_eq!(env.balance(env.contractor_token).await, 6_000_000);
    assert_eq!(env.balance(vault).await, 0);
}

#[tokio::test]
async fn client_reclaims_unfinished_work_after_deadline() {
    let mut env = Env::new().await;
    let inspector = env.inspector.pubkey();
    let (job, vault) = env.create_job(9, vec![400_000, 600_000], inspector, 100).await.unwrap();
    env.fund(job, vault).await.unwrap();
    let before = env.balance(env.client_token).await;

    let contractor = env.contractor.insecure_clone();
    env.submit(job, 0, "foundation", &contractor).await.unwrap();

    env.warp(101).await;
    env.reclaim(job, vault).await.unwrap();
    assert_eq!(env.balance(env.client_token).await - before, 1_000_000);
    assert_eq!(env.balance(vault).await, 0);

    // Job is completed; nothing else works.
    assert_err(env.reclaim(job, vault).await, EscrowError::InvalidJobStatus);
    assert_err(env.submit(job, 1, "late", &contractor).await, EscrowError::InvalidJobStatus);
}

#[tokio::test]
async fn close_job_only_when_no_money_is_held() {
    let mut env = Env::new().await;
    let inspector = env.inspector.pubkey();
    let client = env.client.insecure_clone();
    let contractor = env.contractor.insecure_clone();

    // Funded and unfinished: cannot be closed.
    let (job, vault) = env.create_job(21, vec![400_000, 600_000], inspector, 100).await.unwrap();
    env.fund(job, vault).await.unwrap();
    assert_err(env.close(job, vault, &client).await, EscrowError::InvalidJobStatus);

    // Settled through the deadline refund: only the client can close, and gets the rent back.
    env.warp(101).await;
    env.reclaim(job, vault).await.unwrap();
    assert_err(env.close(job, vault, &contractor).await, EscrowError::Unauthorized);
    let rent = env.lamports(job).await + env.lamports(vault).await;
    let before = env.lamports(client.pubkey()).await;
    env.close(job, vault, &client).await.unwrap();
    assert_eq!(env.lamports(job).await, 0);
    assert_eq!(env.lamports(vault).await, 0);
    assert!(env.lamports(client.pubkey()).await + 10_000 >= before + rent);

    // Never funded: the client can cancel it outright.
    let (job2, vault2) = env.create_job(22, vec![250_000], inspector, 1000).await.unwrap();
    env.close(job2, vault2, &client).await.unwrap();
    assert_eq!(env.lamports(job2).await, 0);
}
