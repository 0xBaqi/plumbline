use anchor_lang::prelude::*;

pub mod errors;
pub mod events;
pub mod instructions;
pub mod state;

use instructions::*;

declare_id!("3FtDNgwtU5EktEUDVgFx9wx1vmse2tLuCXRM3bvcX5Vo");

/// Three-party milestone escrow.
///
/// client   -> locks USDC for a job
/// contractor -> submits evidence per milestone
/// inspector  -> independently attests the work
///
/// Funds only move to the contractor after the inspector approves AND either
/// the client signs off or the review window elapses.
#[program]
pub mod milestone_escrow {
    use super::*;

    pub fn create_job(
        ctx: Context<CreateJob>,
        job_id: u64,
        contractor: Pubkey,
        inspector: Pubkey,
        amounts: Vec<u64>,
        review_window: i64,
        deadline: i64,
    ) -> Result<()> {
        create_job_handler(ctx, job_id, contractor, inspector, amounts, review_window, deadline)
    }

    pub fn fund_job(ctx: Context<FundJob>) -> Result<()> {
        fund_job_handler(ctx)
    }

    pub fn submit_milestone(
        ctx: Context<SubmitMilestone>,
        index: u8,
        evidence_hash: [u8; 32],
        evidence_uri: String,
    ) -> Result<()> {
        submit_milestone_handler(ctx, index, evidence_hash, evidence_uri)
    }

    pub fn attest_milestone(ctx: Context<AttestMilestone>, index: u8, approve: bool) -> Result<()> {
        attest_milestone_handler(ctx, index, approve)
    }

    pub fn approve_milestone(ctx: Context<ApproveMilestone>, index: u8) -> Result<()> {
        approve_milestone_handler(ctx, index)
    }

    pub fn release_milestone(ctx: Context<ReleaseMilestone>, index: u8) -> Result<()> {
        release_milestone_handler(ctx, index)
    }

    pub fn reclaim_remaining(ctx: Context<ReclaimRemaining>) -> Result<()> {
        reclaim_remaining_handler(ctx)
    }

    /// Close a never-funded or fully settled job and return its rent to the client.
    pub fn close_job(ctx: Context<CloseJob>) -> Result<()> {
        close_job_handler(ctx)
    }
}
