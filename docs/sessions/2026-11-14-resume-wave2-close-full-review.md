# Session 2026-11-14: resume on a second machine, close wave 2, full review

Coordinator: Claude Code (main loop). Branch: `k1/kernel`, starting at `35252fc` (code at `df69d1f`).

## Bobby's instruction (in chat)

"resume the work that was being done for my gandalf repo, set everything up that you need to
over here. You have my full permission. Do whatever you need. Do a full review while you're at
it. Make sure everything is going sound. I want you to be a perfectionist."

Read as: set up this machine, finish what the last session left open (wave 2 close), run a full
independent review, fix what it finds. It is not read as approval for anything outside this
machine other than pushing the build branch to his private repository; no deploy, vendor
account, key, real call, real customer message or login creation happens in this session.

## Inherited claims and how each was re-derived (APP-002)

| Claim (from the last session log and wiki) | Re-derivation | Result |
|---|---|---|
| `main` and `k1/kernel` are at the same commit on the remote | `gh api repos/.../branches` | both `35252fc` |
| Gate green at `df69d1f`: 3,490 tests, 65 scenarios | `pnpm check`, `pnpm sim:all` on this machine | see "Baseline" below |
| Task 13b fix round 2 has had no re-review | session log `2026-11-13-k1-build-continued.md`, last entries | true; re-review dispatched this session |
| Wave 2 is not closed (no fresh-clone gate, whole-wave review, docs pass) | same | true |
| The real-PostgreSQL proofs have never run | `pnpm test:pg` needs `PG_TEST_ADMIN_URL`; none existed | true until this session; see "PostgreSQL" below |
| A plan revision ("proof before more kernel") was committed locally on the other machine | wiki log, 2026-11-13 | **not on the remote**; that commit never left the other machine and is not in this clone |

## Setup on this machine

- The repository did not exist here. Cloned from Bobby's private repository into a sibling of his
  other projects; checked out `k1/kernel`.
- Node v26.13.0 was present. pnpm was not; installed 10.33.4 (the version `package.json` pins).
  `pnpm install --frozen-lockfile` exit 0.
- Git on this machine asked the macOS keychain for the GitHub password on every network
  operation. On Bobby's complaint in chat, git's GitHub credential helper was pointed at the
  GitHub CLI he is already signed in to (`gh auth setup-git`, his global git config). No token
  or password was read, typed or printed.

Entries below are appended as the session proceeds.
