// Client-safe collaboration labels. Token minting stays in collaboration.js.

export const COLLABORATION_ROLES = ["reviewer", "approver", "signatory", "recipient"];
export const GUEST_SCOPES = ["summary", "upload", "signoff"];

export const ROLE_LABELS = {
  reviewer: "Reviewer",
  approver: "Approver",
  signatory: "Signatory",
  recipient: "Recipient",
};

export const SCOPE_LABELS = {
  summary: "Approved summary",
  upload: "File upload",
  signoff: "Sign-off",
};

const ROLE_SCOPES = {
  reviewer: ["summary", "upload"],
  approver: ["summary", "signoff"],
  signatory: ["summary", "signoff"],
  recipient: ["summary", "upload"],
};

export function scopesForRole(role) {
  return ROLE_SCOPES[role] ? [...ROLE_SCOPES[role]] : [];
}
