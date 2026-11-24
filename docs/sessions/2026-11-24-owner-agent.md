# 2026-11-24 Owner agent (worktree lane)

Task: build the owner agent, running (loop, owner tools, computer ports, approvals in code, Assistant
page, terminal command). Bobby's word in chat on 2026-11-24; D-016, D-080.

- Read: CLAUDE.md invariants, D-016, D-080 to D-084, the owner tool server specification, approvals,
  computer use, admin, registries, LLM port, import-boundary rules.
- Plan: pure rules in `src/domain/owner_agent`; records in migration 0010; enforcement in
  `OwnerToolRegistry` (a gated tool runs only after it claims an approved row, byte for byte);
  drivers in `src/adapters/computer`; loop in `src/owner`; page in `src/http/admin`.
