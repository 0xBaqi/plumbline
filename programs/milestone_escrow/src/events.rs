use anchor_lang::prelude::*;

#[event]
pub struct JobCreated {
    pub job: Pubkey,
    pub client: Pubkey,
    pub contractor: Pubkey,
    pub inspector: Pubkey,
    pub total_amount: u64,
    pub milestone_count: u8,
}

#[event]
pub struct JobFunded {
    pub job: Pubkey,
    pub amount: u64,
}

#[event]
pub struct MilestoneSubmitted {
    pub job: Pubkey,
    pub index: u8,
    pub evidence_hash: [u8; 32],
    pub evidence_uri: String,
}

#[event]
pub struct MilestoneAttested {
    pub job: Pubkey,
    pub index: u8,
    pub approved: bool,
}

#[event]
pub struct MilestoneClientApproved {
    pub job: Pubkey,
    pub index: u8,
}

#[event]
pub struct MilestoneReleased {
    pub job: Pubkey,
    pub index: u8,
    pub amount: u64,
}

#[event]
pub struct RemainingReclaimed {
    pub job: Pubkey,
    pub amount: u64,
}

#[event]
pub struct JobClosed {
    pub job: Pubkey,
    pub client: Pubkey,
}
