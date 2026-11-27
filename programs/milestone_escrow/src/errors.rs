use anchor_lang::prelude::*;

#[error_code]
pub enum EscrowError {
    #[msg("Milestone count must be between 1 and 6")]
    InvalidMilestoneCount,
    #[msg("Milestone amounts must be greater than zero")]
    InvalidAmount,
    #[msg("Review window is out of range")]
    InvalidReviewWindow,
    #[msg("Deadline must be in the future")]
    InvalidDeadline,
    #[msg("Client, contractor and inspector must be three different wallets")]
    RolesMustBeDistinct,
    #[msg("Arithmetic overflow")]
    MathOverflow,
    #[msg("Signer is not authorized for this action")]
    Unauthorized,
    #[msg("Job is not in the right state for this action")]
    InvalidJobStatus,
    #[msg("Milestone index out of range")]
    InvalidMilestoneIndex,
    #[msg("Milestone is not in the right state for this action")]
    InvalidMilestoneStatus,
    #[msg("Previous milestone must be released first")]
    OutOfOrder,
    #[msg("Evidence hash cannot be empty")]
    EmptyEvidenceHash,
    #[msg("Evidence URI is too long")]
    EvidenceUriTooLong,
    #[msg("Inspector has not approved this milestone")]
    NotInspectorApproved,
    #[msg("Review window is still open and the client has not approved")]
    ReviewWindowOpen,
    #[msg("Job deadline has not passed yet")]
    DeadlineNotReached,
    #[msg("Nothing to reclaim")]
    NothingToReclaim,
    #[msg("Vault still holds tokens")]
    VaultNotEmpty,
}
