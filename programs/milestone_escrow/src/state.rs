use anchor_lang::prelude::*;

/// Max milestones per job. Kept fixed so the whole job lives in one account.
pub const MAX_MILESTONES: usize = 6;
/// Max length of the evidence URI. NOTE: must match `#[max_len(..)]` below.
pub const MAX_URI_LEN: usize = 96;
/// Upper bound for the inspector -> auto-release review window (30 days).
pub const MAX_REVIEW_WINDOW: i64 = 30 * 24 * 60 * 60;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Default, InitSpace)]
pub enum JobStatus {
    /// Created, vault not yet funded.
    #[default]
    Created,
    /// Funded; milestones can be submitted and paid.
    Active,
    /// Every milestone is either Released or Cancelled.
    Completed,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Default, InitSpace)]
pub enum MilestoneStatus {
    /// Waiting for the contractor to submit evidence.
    #[default]
    Pending,
    /// Evidence submitted, waiting for the inspector.
    Submitted,
    /// Inspector attested the work. Payable once the client approves or the review window ends.
    Approved,
    /// Inspector rejected the evidence. Contractor may resubmit.
    Rejected,
    /// Paid out to the contractor.
    Released,
    /// Refunded to the client after the job deadline.
    Cancelled,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Default, InitSpace)]
pub struct Milestone {
    /// USDC base units payable for this milestone.
    pub amount: u64,
    pub status: MilestoneStatus,
    /// Client has signed off (can speed up release, never replaces the inspector).
    pub client_approved: bool,
    /// SHA-256 of the evidence bundle (photos, BOQ line, report).
    pub evidence_hash: [u8; 32],
    /// Where the evidence bundle lives (e.g. IPFS / storage URL).
    #[max_len(96)]
    pub evidence_uri: String,
    pub submitted_at: i64,
    /// When the inspector approved. Starts the review window.
    pub attested_at: i64,
}

#[account]
#[derive(InitSpace)]
pub struct Job {
    pub client: Pubkey,
    pub contractor: Pubkey,
    pub inspector: Pubkey,
    pub mint: Pubkey,
    pub job_id: u64,
    pub total_amount: u64,
    pub released_amount: u64,
    pub refunded_amount: u64,
    /// Seconds after inspector approval after which anyone may release without client sign-off.
    pub review_window: i64,
    /// After this unix timestamp the client may reclaim unfinished milestones.
    pub deadline: i64,
    pub milestone_count: u8,
    pub status: JobStatus,
    pub bump: u8,
    pub vault_bump: u8,
    pub milestones: [Milestone; MAX_MILESTONES],
}

impl Job {
    /// Marks the job Completed once nothing is left to pay or refund.
    pub fn refresh_status(&mut self) {
        let count = self.milestone_count as usize;
        let settled = self.milestones[..count]
            .iter()
            .all(|m| matches!(m.status, MilestoneStatus::Released | MilestoneStatus::Cancelled));
        if settled {
            self.status = JobStatus::Completed;
        }
    }
}
