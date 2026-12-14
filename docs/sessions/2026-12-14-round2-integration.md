# 2026-12-14 — round 2 integration (D-169, FL-310 to FL-313)

Branch `claude/round2-integration` (worktree `/home/claude/wt/round2`), off `main` `9632f1de`. Combines the
five round 2 lanes, each based on `df07954f` and checkpointed "wip ... unfinished; not reviewed":
`claude/onboard-r2` (D-164, 0025), `claude/livecalls-r2` (D-165, 0026), `claude/quotes-r2` (D-166, 0027),
`claude/reviews-r2` (D-167, 0028), `claude/field-r2` (D-168, 0029). Nothing was pushed. A redesign of the phone
app's look runs beside this in `/home/claude/wt/redesign` (D-170, FL-300 to FL-309); no screen was restyled here.

Everything below is implemented and tested in simulation (and on a throwaway PostgreSQL 16) only. No real call,
text, Google, Anthropic, Expo or phone was used.

## Steps

1. Merged the five lanes in migration order (`45c5d254`, `6fd70e23`, `d8f41b90`, `f7dd61a4`, `41258ab8`).
   Conflicts:
   - Append-only docs (`knowledge/decisions.md`, `docs/limitations.md`, `docs/mobile/api-contract.md`): both
     sides kept, in lane order.
   - `mobile/src/api/mock.ts`: each merge put two lanes' constructor lines and method blocks in one conflict;
     resolved so the constructor closes once and every method keeps its closing brace. `types.ts`: the
     `GandalfApi` interface extends all five lanes' APIs; the push tab union has `quotes` and `reviews`.
     `client.ts`, `_layout.tsx`, `moreMenu.ts`: both sides' imports, screens and rows.
   - `src/owner/phone_api/app.ts`: all five lanes' deps and route registrations (field's replay hooks first).
   - `src/owner/push/signals.ts`: estimate answers (D-166) and low reviews (D-167) both raised.
   - `src/services/connections/{connect,disconnect}.ts`: field's Google-wide lock (V-2) with reviews'
     `googleOthers` (Gmail, Calendar and Google reviews), so the lock covers `google_business` too.
   - Runtime role tests: the public no-access list is the seven of D-161, three of D-167 and the job notes
     (11); the phone no-access list adds the replay keys (6).
   - Migration journal: main's entries untouched, 0025 to 0029 appended with strictly increasing `when`
     (0025 keeps its time; 0026 to 0029 are 1000 ms apart after it). Snapshots chained (`1a9e2b13`): each
     `prevId` is the previous snapshot's id and each holds the previous tables plus its own migration's
     (computed as the lane's own diff against 0024, applied in order; 0025 is byte-identical to the lane's).
2. Ran the gate, then fixed each failure at its root (`94e2cabe`, `71802d5a`): tests that pinned one lane's
   view now name all five (admin writes 41, places `/reviews` `/reports`, said fields, brain route
   `POST /v1/text/updates`, preflight role tables, retention count 108, BR-3 allow-list row
   `adapters/estimate_drafter`, website default `estimate_link_days`), plus real defects:
   - reviews' columns were not classified for retention (now five personal, eight not; FL-310);
   - the Reviews page printed `pnpm` commands in its own words (moved into Details with `<code>`); its waiting
     reply used a hand-written `said` mark (now `said()`); the weekly brief preview, written by code, was
     marked as a person's words (now not);
   - the office's no-card-field check read the card-masking helper as a card field: the check now ignores
     that one helper name, and `quote_draft.ts` imports it from `domain/safety`'s index;
   - `tests/postgres/runtime_role.pgtest.ts` counts for D-167 and D-168.
3. Lane by lane against its brief:
   - quotes (least finished): builder, templates, draft-for-me checked against the price book, customer link
     and settling were all built and tested; the archive route had no control, so the phone's template list
     gained "Remove template" with a jest test (`9896271e`).
   - livecalls and reviews: no session logs; written (`docs/sessions/2026-12-13-livecalls.md`,
     `...-reviews.md`). Reviews: a low-review push opened Today on the phone (tab `reviews` missing from the
     push links); fixed with a test that failed before the fix (`54d6e779`).
   - field: no contract section, decision or limitations; written (contract section "field", D-168,
     FL-290 to FL-295) from the code and tests. Onboard, quotes, field logs finished (`b7acb4bd`).
   - `docs/database_roles.md` names round 2's tables (`42edfd3b`).

## Commands (final HEAD unless said; Node 26, `export PATH=/opt/node26/bin:$PATH`)

| Command | Exit | Result |
|---|---|---|
| `pnpm install --frozen-lockfile` | 0 | |
| `npm ci --ignore-scripts` in `mobile/` (after the field merge added `expo-file-system`) | 0 | |
| `pnpm db:generate` | 0 | "No schema changes, nothing to migrate"; wrote nothing |
| `pnpm lint` | 0 | 2073 files, no fixes |
| `pnpm typecheck` | 0 | |
| `pnpm boundaries` | 0 | "import boundaries: ok" |
| `pnpm vitest run --maxWorkers=4` (first run, before the fixes) | 1 | 814 files; 14115 passed, 16 failed, 24 skipped |
| `pnpm vitest run --maxWorkers=4` (final) | 1 | 814 files (811 passed, 2 failed, 1 skipped); 14130 passed, 2 failed, 24 skipped; the 2 are BR-9 and BC-9 only (root in this container); 1795 s |
| lane test files on the branch, `npx vitest run --maxWorkers=4 <files>` | 0 each | onboard 11 files 162; livecalls 14 files 96; quotes 6 files 67; reviews 10 files 104; field 6 files 77 |
| `npx tsc --noEmit` in `mobile/` | 0 | |
| `npx jest --json` in `mobile/` | 0 | 21 suites, 368 passed (onboard 7, livecalls 14, quotes 15, reviews 14, field 16) |
| `EXPO_OFFLINE=1 npm --prefix mobile run config:check` | 0 | development, preview, production ok |
| `pnpm test:pg` on a throwaway PostgreSQL 16.15 (`/tmp`, 127.0.0.1:55436, trust auth, run as `postgres`) | 0 | 34 files, 172 passed, 1 skipped (run twice, same); server stopped and its folder deleted |
| `gitleaks git --log-opts=origin/main..HEAD --redact -c .gitleaks.toml .` (8.30.1) | 0 | no leaks found (re-run after this log's commit: see the report) |

## What each lane does (short)

- onboard (D-164): reads the owner's website through an SSRF-safe reader and proposes facts, each accepted or
  rejected beside its words and page; a setup checklist on the computer and the phone; a practice call from
  the phone, labelled practice.
- livecalls (D-165): watch calls and chats in progress and put a line in, call back, take a chat over; missed-
  call text-back through the follow-up engine, each text approved by default; reply by text from a thread.
- quotes (D-166): estimates built on the phone from the price book or own lines, templates, "draft it for me"
  from the owner's words checked against the price book, and a signed link where the customer accepts by
  typed name and tick or asks a question.
- reviews (D-167): Google reviews as a connection, replies posted only on the owner's yes to the exact words,
  low ratings pushed; reports counted by SQL; a weekly brief built by code.
- field (D-168): the phone works offline from a sealed cache, queues six safe actions with replay keys the
  computer honours once, voice job notes; connection lock fixes V-1 to V-3.

## What's left

- An independent review of the combined branch (invariant 10), then CI, then Bobby's word to push and merge
  (FL-312). Combining with the redesign branch (FL-313).
- Open limits FL-250 to FL-259, FL-260 to FL-267 and FL-269, FL-270 to FL-279, FL-280 to FL-288, FL-290 to
  FL-295, FL-310 to FL-313.

## Needs Bobby

- On each real database after merge: `pnpm db:migrate` (0025 to 0029), then `pnpm db:grant-runtime` for the
  public and office roles.
- `SITE_LINK_SECRET` and `website.address` before estimate links (FL-275); an Anthropic API key and his word
  before draft-for-me calls a real model (FL-274); a Google Cloud OAuth client with the Business Profile APIs
  approved by Google for reviews; counsel on accept-by-typed-name (FL-270) and on texting a caller who never
  spoke (FL-265).
- Whether BR-9 and BC-9 may skip when run as root (still failing only in root containers).
