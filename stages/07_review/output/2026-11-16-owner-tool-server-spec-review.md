# Owner tool server and approvals: specification review (2026-11-16)

Specification: `docs/superpowers/specs/2026-11-16-owner-tool-server-and-approvals.md` (480 lines,
requirements OW-01 to OW-30). Author and reviewer were separate opus agents; the reviewer wrote
none of it and could not write files; the coordinator filed this from what it returned. Three
passes: a review, a verification of the first correction round, and a second correction round
that was NOT verified again. The specification is not approved by Bobby; its defaults stand
unless he strikes them, and most of its tasks wait for files frozen until 2026-11-18.

## The central rule held

Nothing that arrives over the agent connection (MCP) can approve, commit or switch anything on.
Over it the server reads, proposes, declines, and switches unprotected functions off; every other
change is an approval the owner answers himself, against a frozen hash of what was proposed. The
reviewer tried to build sequences that break this through the server and found none. What it
found sits around the rule.

## Pass 1: READY WITH CORRECTIONS

Every protocol fact the author cited was verified against the primary sources (current protocol
revision, statelessness, the replacement of server-initiated elicitation, stdio and credentials,
tool annotation defaults, the TypeScript SDK's package and entry point). One changed the test
plan: the SDK's in-memory test transport covers only earlier revisions.

| id | sev | finding | correction applied |
|---|---|---|---|
| H1 | High | Any process running as the owner's OS user can approve without his password (build its own login record; drive the console under a pseudo-terminal) | Stated plainly; a separation precondition (OW-24) before any agent runtime connects; fixed login path; an optional presence check |
| H2 | High | Switch-off was immediate for every function: an injected agent could switch off the emergency alert or the missed-call text-back | A protected list (10, 1, 26, 6, 21, 30, 19, 17, 16) needs approval to switch off; every switch-off raises an owner task |
| M1 | Med | A lead status change walked the shortest path, passing through `quoted` with no quote event | One edge per action, with the expected starting status frozen in the payload |
| M2 | Med | Approval flooding and conflicting open approvals | One open approval per target; caps; conflicts refused |
| M3 | Med | Caller text (never stripped of control characters when stored) could draw fake console lines | The console strips, escapes and labels caller-supplied text; an ownership guard |
| M4 | Med | One database role could write every table, approvals and switches included | Separate owner roles; the public runtime role reads the new tables only |
| M5 to M11 | Med | The gate would go red mid-build; three processes on a single-process database; approving code importable from the agent side; customer data leaving through the agent's model; silent declines; the test transport; an overstated import-boundary claim and edits to frozen files | Each corrected; masking by default with unmasking as an approval; declines shown to the owner; tasks marked "now" or "waits" |
| L1 to L6 | Low | An `approve` verb over MCP; a self-reported client name; a vacuous check; a hash that covered too little; name drift; uncovered owner actions | Each corrected |

## Pass 2 (verification): all 24 closed; READY WITH CORRECTIONS

| id | sev | finding | correction applied (not verified again) |
|---|---|---|---|
| N1 | High | The client allowed in the interim could itself be a model with a terminal running as the owner | Until the separation holds, only a hand-driven client with no shell, file or code tools; every model client is a runtime under OW-24 |
| N2 | High | With a local connection the runtime and the server share an OS user, so the runtime could use the database directly as the tools role, around masking and caps, and insert a forged approval | The server is started as a different OS user through a launcher; triggers force the kind and requester of inserted approvals and limit updates to declining |
| N3 | Med | The presence check guarded only the console's own code | The console's database credential is released only by the presence prompt; honest wording where that does not hold |
| N4 | Med | Lead actions would fail under the console role (row locking needs a privilege it lacked) | Minimum privilege granted; a real-PostgreSQL proof runs one action under that role |
| N5 | Med | The separation check passed trivially and could be omitted | Paths recorded at install; the role check runs in every mode; stated plainly that the server cannot tell who drives it |
| N6 | Med | Caps reset with a new launch id; junk approvals could block the owner | Caps per database role; the owner's own acts supersede; one step to decline everything from a launch id |
| N7 | Med | A status tool could still enter `quoted`; some leads could never be qualified; a mistaken `lost` took four sessions to undo | Fixed; an owner correction in the console; `won` and a completed job stated as final in this slice |
| N8 | Med | Unmasking not bound to requester or contact, not audited per read, and masking missed formatted numbers | Bound, audited, digits compared with separators removed; stated that spoken emails and third parties' numbers are not reliably masked |
| N9 to N14 | Low | Smaller inconsistencies | Corrected |

## What Bobby has to decide or set up (from the specification's last section)

Ten defaults that stand unless struck, and seven questions: whether the client gets an owner
login; whether a terminal is acceptable for approving until a page exists; which runtime connects
first and under which OS user or machine; which model providers may receive names, addresses and
transcripts; who records each estimate; the protected, lost-reason and channel lists; and whether
he will create the database roles, the console credential and its keychain item, and the
server's OS user (no agent may).

## Buildable now

Only the pure rules in new files: the untrusted-text envelope, contact-data masking, approval
states, payload schemas and hash, the job state machine, and the console's rendering. Everything
else waits for the frozen files (2026-11-18 or the four branches). The coordinator moved the two
new test paths out of `tests/unit/safety/`, which no task may edit.

## Task 1 (the pure rules): three roles, three rounds, 2026-11-16

Test author, implementer and security reviewer were three separate opus agents. The tests were
committed and frozen before each implementation round (`3702755`, `0f91523`, `8d78a3d`); the
implementer never edited a test (checked by `git diff` each round). Final: 618 tests on the
eight modules; coordinator's gate on the final tree `pnpm ci:local` exit 0 (283 files, 5,234
tests, 65 fixtures, 46 PostgreSQL proofs, no leaks).

- **What held under every attack the reviewer tried, in both of its passes:** no actor or state
  lets an agent or the system approve, re-answer a closed approval or approve an expired one; the
  rendered envelope never contains a raw angle bracket, control or invisible character and cannot
  be closed from inside; the payload schemas refused every malformed input; no special-casing of
  test inputs; every regular expression linear.
- **Found in pass 1 (all gaps in the frozen tests, pinned in round 2):** forged rows on the
  approval screen through line wrapping and stacked marks; masking then cleaning rebuilding a
  number; symbol separators; an expiry that could lie through a Date subclass; hostile view
  fields controlling the header; unapprovable items with no marker; the protected list unpinned.
- **Found in pass 2 (pinned in round 3):** keycap and accented digits unmasked; a creation time
  in the future; a bad-expiry row that could not be declined; the lead machine widenable at run
  time; four more bracket look-alikes; a blank-drawing character that let a forged row copy a
  code line's indent.
- **Round 3 was not reviewed again.** The coordinator re-ran the reviewer's keycap reproduction
  against the final code: masked. One style (circled dingbat digits) still passes and is recorded
  as a limit (L-21).
- **Not closed in these modules, by design:** the 64-bit hash must not be the only check at
  approval (OW-31); a wrapped row of about 52 caller characters is still possible until the
  console cuts by display width (OW-36); masking must precede the length cap (OW-35); long input
  must be bounded before masking (OW-37, L-22).
- **Two incidents in this task**, both by the test author's scratch scripts, both reported by it
  and verified by the coordinator to have left no difference: two production files rewritten
  through symlinks and restored; the whole `tests/` folder deleted by a command that ran in the
  repository after a failed `cd`, and restored from the last commit. See the session log.
