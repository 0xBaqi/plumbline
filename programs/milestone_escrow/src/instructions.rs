use anchor_lang::prelude::*;
use anchor_spl::token::{self, CloseAccount, Token, TokenAccount, Transfer};

use crate::errors::EscrowError;
use crate::events::*;
use crate::state::*;

// ---------------------------------------------------------------------------
// 1. create_job
// ---------------------------------------------------------------------------

#[derive(Accounts)]
#[instruction(job_id: u64)]
pub struct CreateJob<'info> {
    #[account(mut)]
    pub client: Signer<'info>,

    pub mint: Account<'info, anchor_spl::token::Mint>,

    #[account(
        init,
        payer = client,
        space = 8 + Job::INIT_SPACE,
        seeds = [b"job", client.key().as_ref(), &job_id.to_le_bytes()],
        bump
    )]
    pub job: Box<Account<'info, Job>>,

    /// Escrow vault. Owned by the job PDA, so only this program can move funds.
    #[account(
        init,
        payer = client,
        seeds = [b"vault", job.key().as_ref()],
        bump,
        token::mint = mint,
        token::authority = job
    )]
    pub vault: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn create_job_handler(
    ctx: Context<CreateJob>,
    job_id: u64,
    contractor: Pubkey,
    inspector: Pubkey,
    amounts: Vec<u64>,
    review_window: i64,
    deadline: i64,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let client = ctx.accounts.client.key();

    require!(
        !amounts.is_empty() && amounts.len() <= MAX_MILESTONES,
        EscrowError::InvalidMilestoneCount
    );
    require!(
        (1..=MAX_REVIEW_WINDOW).contains(&review_window),
        EscrowError::InvalidReviewWindow
    );
    require!(deadline > now, EscrowError::InvalidDeadline);
    // The whole point is independent verification: no one may hold two roles.
    require!(
        client != contractor && client != inspector && contractor != inspector,
        EscrowError::RolesMustBeDistinct
    );

    let job = &mut ctx.accounts.job;
    let mut total: u64 = 0;
    for (i, amount) in amounts.iter().enumerate() {
        require!(*amount > 0, EscrowError::InvalidAmount);
        total = total.checked_add(*amount).ok_or(EscrowError::MathOverflow)?;
        job.milestones[i].amount = *amount;
    }

    job.client = client;
    job.contractor = contractor;
    job.inspector = inspector;
    job.mint = ctx.accounts.mint.key();
    job.job_id = job_id;
    job.total_amount = total;
    job.released_amount = 0;
    job.refunded_amount = 0;
    job.review_window = review_window;
    job.deadline = deadline;
    job.milestone_count = amounts.len() as u8;
    job.status = JobStatus::Created;
    job.bump = ctx.bumps.job;
    job.vault_bump = ctx.bumps.vault;

    emit!(JobCreated {
        job: job.key(),
        client,
        contractor,
        inspector,
        total_amount: total,
        milestone_count: job.milestone_count,
    });
    Ok(())
}

// ---------------------------------------------------------------------------
// 2. fund_job
// ---------------------------------------------------------------------------

#[derive(Accounts)]
pub struct FundJob<'info> {
    #[account(mut)]
    pub client: Signer<'info>,

    #[account(mut, has_one = client @ EscrowError::Unauthorized)]
    pub job: Box<Account<'info, Job>>,

    #[account(mut, seeds = [b"vault", job.key().as_ref()], bump = job.vault_bump)]
    pub vault: Account<'info, TokenAccount>,

    #[account(mut, token::mint = job.mint, token::authority = client)]
    pub client_token: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
}

pub fn fund_job_handler(ctx: Context<FundJob>) -> Result<()> {
    let job = &mut ctx.accounts.job;
    require!(job.status == JobStatus::Created, EscrowError::InvalidJobStatus);
    let amount = job.total_amount;
    job.status = JobStatus::Active;
    let job_key = job.key();

    token::transfer(
        CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            Transfer {
                from: ctx.accounts.client_token.to_account_info(),
                to: ctx.accounts.vault.to_account_info(),
                authority: ctx.accounts.client.to_account_info(),
            },
        ),
        amount,
    )?;

    emit!(JobFunded { job: job_key, amount });
    Ok(())
}

// ---------------------------------------------------------------------------
// 3. submit_milestone  (contractor)
// ---------------------------------------------------------------------------

#[derive(Accounts)]
pub struct SubmitMilestone<'info> {
    pub contractor: Signer<'info>,

    #[account(mut, has_one = contractor @ EscrowError::Unauthorized)]
    pub job: Box<Account<'info, Job>>,
}

pub fn submit_milestone_handler(
    ctx: Context<SubmitMilestone>,
    index: u8,
    evidence_hash: [u8; 32],
    evidence_uri: String,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let job = &mut ctx.accounts.job;
    require!(job.status == JobStatus::Active, EscrowError::InvalidJobStatus);
    require!(index < job.milestone_count, EscrowError::InvalidMilestoneIndex);
    require!(evidence_hash != [0u8; 32], EscrowError::EmptyEvidenceHash);
    require!(evidence_uri.len() <= MAX_URI_LEN, EscrowError::EvidenceUriTooLong);

    let i = index as usize;
    // Milestones are paid in order (foundation before roofing).
    if i > 0 {
        require!(
            job.milestones[i - 1].status == MilestoneStatus::Released,
            EscrowError::OutOfOrder
        );
    }
    let job_key = job.key();
    let m = &mut job.milestones[i];
    require!(
        matches!(m.status, MilestoneStatus::Pending | MilestoneStatus::Rejected),
        EscrowError::InvalidMilestoneStatus
    );

    m.status = MilestoneStatus::Submitted;
    m.evidence_hash = evidence_hash;
    m.evidence_uri = evidence_uri.clone();
    m.submitted_at = now;
    m.attested_at = 0;
    m.client_approved = false;

    emit!(MilestoneSubmitted { job: job_key, index, evidence_hash, evidence_uri });
    Ok(())
}

// ---------------------------------------------------------------------------
// 4. attest_milestone  (inspector)
// ---------------------------------------------------------------------------

#[derive(Accounts)]
pub struct AttestMilestone<'info> {
    pub inspector: Signer<'info>,

    #[account(mut, has_one = inspector @ EscrowError::Unauthorized)]
    pub job: Box<Account<'info, Job>>,
}

pub fn attest_milestone_handler(ctx: Context<AttestMilestone>, index: u8, approve: bool) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let job = &mut ctx.accounts.job;
    require!(job.status == JobStatus::Active, EscrowError::InvalidJobStatus);
    require!(index < job.milestone_count, EscrowError::InvalidMilestoneIndex);

    let job_key = job.key();
    let m = &mut job.milestones[index as usize];
    require!(m.status == MilestoneStatus::Submitted, EscrowError::InvalidMilestoneStatus);

    if approve {
        m.status = MilestoneStatus::Approved;
        m.attested_at = now;
    } else {
        m.status = MilestoneStatus::Rejected;
        m.client_approved = false;
    }

    emit!(MilestoneAttested { job: job_key, index, approved: approve });
    Ok(())
}

// ---------------------------------------------------------------------------
// 5. approve_milestone  (client)
// ---------------------------------------------------------------------------

#[derive(Accounts)]
pub struct ApproveMilestone<'info> {
    pub client: Signer<'info>,

    #[account(mut, has_one = client @ EscrowError::Unauthorized)]
    pub job: Box<Account<'info, Job>>,
}

/// The client's sign-off only speeds payment up. It can never release funds
/// without the inspector's approval.
pub fn approve_milestone_handler(ctx: Context<ApproveMilestone>, index: u8) -> Result<()> {
    let job = &mut ctx.accounts.job;
    require!(job.status == JobStatus::Active, EscrowError::InvalidJobStatus);
    require!(index < job.milestone_count, EscrowError::InvalidMilestoneIndex);

    let job_key = job.key();
    let m = &mut job.milestones[index as usize];
    require!(
        matches!(m.status, MilestoneStatus::Submitted | MilestoneStatus::Approved),
        EscrowError::InvalidMilestoneStatus
    );
    m.client_approved = true;

    emit!(MilestoneClientApproved { job: job_key, index });
    Ok(())
}

// ---------------------------------------------------------------------------
// 6. release_milestone  (permissionless)
// ---------------------------------------------------------------------------

#[derive(Accounts)]
pub struct ReleaseMilestone<'info> {
    /// Anyone can trigger a release once the conditions are met.
    pub caller: Signer<'info>,

    #[account(mut)]
    pub job: Box<Account<'info, Job>>,

    #[account(mut, seeds = [b"vault", job.key().as_ref()], bump = job.vault_bump)]
    pub vault: Account<'info, TokenAccount>,

    /// Must belong to the contractor recorded on the job, so a caller can't redirect funds.
    #[account(mut, token::mint = job.mint, token::authority = job.contractor)]
    pub contractor_token: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
}

pub fn release_milestone_handler(ctx: Context<ReleaseMilestone>, index: u8) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let job = &mut ctx.accounts.job;
    require!(job.status == JobStatus::Active, EscrowError::InvalidJobStatus);
    require!(index < job.milestone_count, EscrowError::InvalidMilestoneIndex);

    let review_window = job.review_window;
    let job_key = job.key();
    let (client, job_id, bump) = (job.client, job.job_id, job.bump);

    // Effects before interaction.
    let amount = {
        let m = &mut job.milestones[index as usize];
        require!(m.status == MilestoneStatus::Approved, EscrowError::NotInspectorApproved);
        let window_end = m
            .attested_at
            .checked_add(review_window)
            .ok_or(EscrowError::MathOverflow)?;
        require!(m.client_approved || now >= window_end, EscrowError::ReviewWindowOpen);
        m.status = MilestoneStatus::Released;
        m.amount
    };
    job.released_amount = job
        .released_amount
        .checked_add(amount)
        .ok_or(EscrowError::MathOverflow)?;
    job.refresh_status();

    let id_bytes = job_id.to_le_bytes();
    let bump_seed = [bump];
    let signer_seeds: &[&[&[u8]]] = &[&[b"job", client.as_ref(), &id_bytes, &bump_seed]];

    token::transfer(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            Transfer {
                from: ctx.accounts.vault.to_account_info(),
                to: ctx.accounts.contractor_token.to_account_info(),
                authority: ctx.accounts.job.to_account_info(),
            },
            signer_seeds,
        ),
        amount,
    )?;

    emit!(MilestoneReleased { job: job_key, index, amount });
    Ok(())
}

// ---------------------------------------------------------------------------
// 7. reclaim_remaining  (client, after deadline)
// ---------------------------------------------------------------------------

#[derive(Accounts)]
pub struct ReclaimRemaining<'info> {
    pub client: Signer<'info>,

    #[account(mut, has_one = client @ EscrowError::Unauthorized)]
    pub job: Box<Account<'info, Job>>,

    #[account(mut, seeds = [b"vault", job.key().as_ref()], bump = job.vault_bump)]
    pub vault: Account<'info, TokenAccount>,

    #[account(mut, token::mint = job.mint, token::authority = client)]
    pub client_token: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
}

/// After the deadline the client gets back every milestone that has not been
/// approved by the inspector. Work the inspector already approved stays payable
/// to the contractor.
pub fn reclaim_remaining_handler(ctx: Context<ReclaimRemaining>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let job = &mut ctx.accounts.job;
    require!(job.status == JobStatus::Active, EscrowError::InvalidJobStatus);
    require!(now > job.deadline, EscrowError::DeadlineNotReached);

    let job_key = job.key();
    let (client, job_id, bump) = (job.client, job.job_id, job.bump);

    let count = job.milestone_count as usize;
    let mut refund: u64 = 0;
    for m in job.milestones[..count].iter_mut() {
        if matches!(
            m.status,
            MilestoneStatus::Pending | MilestoneStatus::Submitted | MilestoneStatus::Rejected
        ) {
            refund = refund.checked_add(m.amount).ok_or(EscrowError::MathOverflow)?;
            m.status = MilestoneStatus::Cancelled;
        }
    }
    require!(refund > 0, EscrowError::NothingToReclaim);

    job.refunded_amount = job
        .refunded_amount
        .checked_add(refund)
        .ok_or(EscrowError::MathOverflow)?;
    job.refresh_status();

    let id_bytes = job_id.to_le_bytes();
    let bump_seed = [bump];
    let signer_seeds: &[&[&[u8]]] = &[&[b"job", client.as_ref(), &id_bytes, &bump_seed]];

    token::transfer(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            Transfer {
                from: ctx.accounts.vault.to_account_info(),
                to: ctx.accounts.client_token.to_account_info(),
                authority: ctx.accounts.job.to_account_info(),
            },
            signer_seeds,
        ),
        refund,
    )?;

    emit!(RemainingReclaimed { job: job_key, amount: refund });
    Ok(())
}

// ---------------------------------------------------------------------------
// 8. close_job
// ---------------------------------------------------------------------------

#[derive(Accounts)]
pub struct CloseJob<'info> {
    /// The client paid the rent for both accounts, so the client gets it back.
    #[account(mut)]
    pub client: Signer<'info>,

    #[account(mut, has_one = client @ EscrowError::Unauthorized, close = client)]
    pub job: Box<Account<'info, Job>>,

    #[account(mut, seeds = [b"vault", job.key().as_ref()], bump = job.vault_bump)]
    pub vault: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
}

/// Closes a job that holds no money: either never funded (Created), or fully
/// settled (Completed: every milestone paid or refunded). Returns the rent of
/// the job account and the vault to the client. A funded, unfinished job can
/// never be closed, so this cannot be used to walk away with escrowed funds.
pub fn close_job_handler(ctx: Context<CloseJob>) -> Result<()> {
    let job = &ctx.accounts.job;
    require!(
        matches!(job.status, JobStatus::Created | JobStatus::Completed),
        EscrowError::InvalidJobStatus
    );
    require!(ctx.accounts.vault.amount == 0, EscrowError::VaultNotEmpty);

    let job_key = job.key();
    let id_bytes = job.job_id.to_le_bytes();
    let bump_seed = [job.bump];
    let client = job.client;
    let signer_seeds: &[&[&[u8]]] = &[&[b"job", client.as_ref(), &id_bytes, &bump_seed]];

    token::close_account(CpiContext::new_with_signer(
        ctx.accounts.token_program.to_account_info(),
        CloseAccount {
            account: ctx.accounts.vault.to_account_info(),
            destination: ctx.accounts.client.to_account_info(),
            authority: ctx.accounts.job.to_account_info(),
        },
        signer_seeds,
    ))?;

    emit!(JobClosed { job: job_key, client });
    Ok(())
}
