# CI workflow file and its structural test: independent review

Dated 2026-11-15. Reviewer: an opus agent that wrote none of the workflow or its test. Two-role
task (tooling) under the lighter process by risk (D-032, D-045). Reviewed: the untracked files
`.github/workflows/ci.yml` and `tests/security/ci_workflow.test.ts`, in two rounds. The reviewer
could not write files; the coordinator filed this report from what it returned. Mutations changed
the real workflow file one at a time and restored it, with its sha256 compared after each.

**Layer: implemented and structurally tested on this computer. The workflow has never run on
GitHub.** Everything said below about the runner's behaviour is taken from documentation or
inferred, not observed.

## Verdict

- Round 0: **NOT APPROVED.** The workflow met every ruling and all five pins matched. The test did
  not enforce what it claimed: 37 of 51 rule-breaking changes to the workflow kept all 23 tests
  green (three Medium classes).
- Round 1 (after the fix round): **APPROVED.** No finding of Medium or higher. One Low finding
  (R1) was closed in a second, one-assertion round (see the end).

## What the workflow does

Triggers `push` and `pull_request` only. Top-level `permissions: contents: read`; no job widens
it; no secret is referenced; every checkout has `persist-credentials: false`. A concurrency group
cancels a superseded run of the same ref. Four jobs, each with a timeout:

| Job | Runs |
|---|---|
| gate | `pnpm install --frozen-lockfile`, `pnpm check`, `pnpm sim:all` |
| secrets | full-history checkout; gitleaks 8.30.1 downloaded from the official release, its sha256 checked before unpacking; then the `secrets` script of `package.json` |
| audit | `pnpm audit --prod` (any level fails), then `pnpm audit --audit-level high` (all dependencies) |
| postgres | a `postgres:17` service pinned by digest, trust authentication, no password anywhere, health-checked over TCP; then `pnpm test:pg` on loopback as the image's default role |

No deploy, publish, cache or artifact upload.

## Pins, looked up again by the reviewer

| Pin | Value | Result |
|---|---|---|
| `actions/checkout` v7.0.1 | `3d3c42e5aac5ba805825da76410c181273ba90b1` | matches `git ls-remote`; lightweight tag; on the origin's main |
| `actions/setup-node` v7.1.0 | `949feb2413d6458794dcd2491c4babbbce0c15c1` | matches; lightweight tag; on the origin's main |
| `pnpm/action-setup` v6.1.0 | `ea17c68df8912ef543352723c149a84f56e3d413` | matches the peeled commit of an annotated tag; on the origin's master |
| gitleaks 8.30.1 linux_x64 | sha256 `551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb` | matches the release's checksums file, the release API's asset digest and a hash of the streamed archive |
| `postgres:17` | `sha256:0d938e975177bef9f1f61f3f9dbcf2e0aa0a139568f66d3415ed8892eb97f6ac` | matches the registry digest for tags `17` and `17.12` (an image index that lists linux/amd64) |

## Round 0 findings

| id | sev | finding | outcome |
|---|---|---|---|
| T1 | Medium | A gate could be switched off and the test stayed green: `continue-on-error`, `if: false`, `|| true` after a gate command, a shell without `-e` | fixed in round 1 |
| T2 | Medium | Secrets and the token could be reached without the literal `secrets.` (`toJSON(secrets)`, `secrets['X']`, `github.token`) | fixed in round 1 |
| T3 | Medium | The gitleaks checksum step was under-pinned: any 64-hex value, any version, a check that always passes, or `tar` before the check | fixed in round 1 |
| T4 | Low | An added step piping `curl` to a shell | fixed in round 1 |
| T5 | Low | Install variants without the frozen lockfile (`pnpm i`, `--frozen-lockfile=false`, `run_install`) | fixed in round 1 |
| T6 | Low | Password variants (lower-case key, `PGPASSWORD`, `?password=` in the URL) | fixed in round 1 |
| T7 | Low | A second service, an unpinned image, a job-level privileged container | fixed in round 1 |
| T8 | Low | A different 40-hex commit with the same tag comment passed | fixed in round 1 (pin table in the test) |
| T9 | Low | Extra gitleaks arguments (`--config /dev/null`, `--exit-code 0`) | fixed in round 1 |
| T10 | Low | Extra `with:` keys (`repository:` on checkout, `cache:` on setup-node) | fixed in round 1 |
| W1 | Low | The health check used the unix socket, which the image's temporary start-up server answers before TCP is up (inferred) | fixed in round 1: `pg_isready -h 127.0.0.1 ...` |
| W2 | Low | `5432:5432` publishes the trust-authentication superuser on all the runner's interfaces for the job's lifetime | **accepted by the coordinator**: it is the documented form; the host-address form has not been seen to run; the test pins the ruling |
| W3 | Low | pnpm 10.33.4 has never run this repository (this computer has 9.15.1); the first run on GitHub is the first proof | recorded |
| W4 | Info | Superseded runs are cancelled on every ref, `main` included; a pull request's commits run twice (push and pull_request) | left |
| W5 | Info | `pnpm/action-setup`'s compiled file was not compared with its source at the pinned commit | recorded |
| W6 | Info | The audit choice is sound. Plain `pnpm audit` is red today on one moderate advisory in a development-only chain (esbuild through drizzle-kit) | recorded |
| W7 | Info | A fork's pull request gets a read-only token and no secrets, but can edit the workflow it runs | a repository setting for Bobby: require approval for outside contributors' runs |

## Round 1: what was re-checked

- The workflow differs from round 0 in the health command only.
- The test (36 tests) now compares each job with an exact expected shape, holds the three action
  pins, the gitleaks version and hash and the image digest as constants (all equal to the
  reviewer's own lookups), allowlists the `with:` keys and the full set of `${{ }}` expressions,
  and bans `password` in parsed text.
- All 50 of the reviewer's round-0 mutations are killed (the round-0 count of 51 included one the
  driver does not hold; the driver defines 50).
- 42 new mutations aimed at an exact-shape test: 32 killed, 10 survived. Every survivor leaves
  the parsed meaning unchanged (a YAML anchor, an explicit type tag with the same value, a
  comment, the workflow's display name, `30.0` for `30`, flow style, line endings).
- An empty file fails all 36 tests; a file with only `on: push` fails 32; unparsable YAML fails
  all 36.

## Round 1 findings

| id | sev | finding | outcome |
|---|---|---|---|
| R1 | Low | The test reads only `ci.yml`; a second file under `.github/workflows/` would be unchecked | closed in round 2 (one assertion: the directory holds exactly `ci.yml`) |
| R2 | Info | The test's YAML parser and GitHub's can disagree on explicit tags and hex numbers; if they do, the failure is loud, not a silently weaker workflow (inferred) | recorded |
| R3 | Info | A future comment containing `uses:` fails the test (fails closed) | left |
| R4 | Info | The workflow's display name is not pinned; expressions in it are still banned | left |

## Not checked

- Any real GitHub Actions run: the shell's `-eo pipefail`, the wait for a healthy service, the
  port mapping, whether a runner can be reached from outside, the runner's `sha256sum`.
- `pnpm test:pg` against the pinned image (no container was run). The proofs did run green the
  same day on this computer's own PostgreSQL 17 cluster (46 proofs in 9 files).
- The gate, the audit or an install under pnpm 10.33.4.
- How long the PostgreSQL proofs take against the 20-minute timeout.
- The repository's settings for outside contributors.

## Follow-ups (not part of this task)

- Pins need a bump process (actions, the gitleaks version and hash, the image digest).
- `actionlint` passes locally but is not part of `pnpm check`.
