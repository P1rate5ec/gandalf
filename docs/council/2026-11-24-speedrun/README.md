# Council of 2026-11-24 (speedrun): the chairman's final answer

Asked for by Bobby in chat. Karpathy's three stages, run on Claude models (no OpenRouter key; running it across vendors
would send this private repository to them): first opinions A (opus), B (fable), C (sonnet); anonymous ranking by three
reviewers (opus, fable, sonnet). Models of one vendor share blind spots, and each model also reviewed its own answer.

| Response | Ranks | Average |
|---|---|---|
| A | 1, 1, 1 | 1.0 |
| B | 2, 2, 2 | 2.0 |
| C | 3, 3, 3 | 3.0 |

## Decision
1. **Order.** Commit the main tree (0007, test phone). Then receptionist remainder, follow-up engine, owner orchestrator,
   owner voice, skills, computer control. Text before voice in the orchestrator.
2. **Migrations.** One integrator (the coordinator) renumbers, regenerates snapshots and sets `when` in the order applied.
   Proof: migrate a 0007 database one step at a time and check no column is missing (a fresh database does not show it).
3. **trentbalone.** Not imported and not run beside the app. Ported into our own files: `sessions/compaction.ts`
   (planCompaction), `solo/compaction.ts` (pruneToolResults, fixed headings), `tools/plugins/git.ts` (cloneAtCommit),
   `skills/git-install.ts` (file walk); `solo/park.ts` as a pattern. Not its scan, hub, voice or orchestrator.
4. **Owner questions.** Question, checkpoint and event in one transaction; the run waits; the open owner page speaks it and
   opens the microphone; the reply binds to that question id; no timeout, no default; survives a restart.
5. **Approvals: SUPERSEDED by Bobby the same day.** The council chose clicks or the terminal, never voice. Bobby: "voice
   answers always approve actions". So a spoken yes in the owner's signed-in voice session approves the exact action read
   out (no click needed), a no refuses, and an unclear answer is asked again. Clicks and the terminal stay. Caller audio,
   pages, files and agents can never approve.
6. **Compaction.** Prune, then summarise; the third trigger starts session seq+1 from a handover built by code from rows,
   with model prose fenced as recollection. Never across a pending tool call.
7. **Skills.** Text only, pinned commit, hashed, quarantined, shown whole, the owner's yes binds the hash. Scripts dropped
   in this round. A skill grants no tools. Skill search uses one task-scoped approval (named hosts, GET only, 20 requests,
   30 minutes), not one per request.
8. **The 30.** Not 30 tools: receptionist at most 18 of 20. The owner gets a Functions page: each row inbound, simulated,
   or waiting for a fact, with its last decision and outbox link. Never 30 green ticks.
9. **Fix now.** `actionKey` hashes the full text; `microphone=(self)` on the owner page only; a tool-budget test over the
   owner registry and every specialist subset.
10. **Rejected.** C's own owner tables, its Trent child process, an `approve` tool for the model, and the local model.
11. **Labelled simulated:** delivery, telephony, elapsed time, business data.

Bobby's speedrun ruling defers exhaustive hardening. It does not lift the CLAUDE.md gates.
