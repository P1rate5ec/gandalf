# 2026-11-24 Lane ownerside (branch lane/f-ownerside, worktree var/wt/f-ownerside)

Task: the owner runs the whole business by talking to the assistant (plan
`docs/superpowers/plans/2026-11-24-finish-features.md`, eight items). Sections below are filled in
as each item lands.

## Rulings made in this lane

- R1. A new gated effect `owner_rule`: anything that changes what the business says, sends, charges
  or may do. Switching a function off is gated too (a caller's words must not be able to talk the
  assistant into silencing the owner's alerts).
- R2. A gated tool's arguments carry the content the owner approves (wording, amount, audience
  count, switch name). The tool refuses if the stored row no longer says the same.
- R3. New tools have no optional parameter, so any 19 of them fit the provider's limits.
- R4. Consent and opt-outs are read only for the assistant, as the brief says. No tool records,
  revokes or clears them.

