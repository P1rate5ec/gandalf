# Council question, 2026-11-24

Bobby (owner), in chat today, shortened: he is testing today and wants a strong, impressive app; the receptionist must
move and cancel appointments and do all 30 listed functions; it must do everything the business needs; the owner's voice
endpoint must point to an ORCHESTRATOR that can deploy and specialise agents for any task, search online for an available
skill and add it to a stockpile of specialists, control the computer; it must speak to the owner by itself when an agent
has a question and wait for the reply; auto-compact, and after two compactions start a new session that knows the prior
one; look at the trentbalone repo and see if it can be integrated. "Figure out exactly how to implement all the features
... make them work quickly without the rigorous process so you can somewhat speedrun it and harden later".

State, verified today: receptionist kernel works in simulation and in a local browser test phone (uncommitted: src/http/
phone, src/cli/testdrive*.ts, local Kokoro/Whisper voice box). Move/cancel now work by visit number (uncommitted, green).
8 of the 30 partly work; 22 have pure decision code (src/domain/automations) and nothing that schedules, stores or sends.
Three builders are running in worktrees: follow-up engine (outbox only), receptionist remainder, owner orchestrator.
No telephony, no messaging provider; the Anthropic key is only in Bobby's own terminal. Strict tools limit 20 (17 used).
Gates that stay whatever the speed: CLAUDE.md invariants 1, 2, 3, 4, 6, 8, 12.

Questions. Answer each with a decision, file names and an order, at most 900 words in total:
1. The fastest order to get every feature demonstrable by Bobby on this Mac, and what may be cut or faked honestly (label
   it) versus what must be real from the start.
2. trentbalone (`~/Desktop/trent`, branch feature/trent-fleet-v2): read the orchestrator, approvals, ask-the-user,
   compaction/session, skills and voice code. Which parts should be reused by copying, by running it as a separate
   process, or not at all? Name files, say what works versus what is claimed, and the integration seam.
3. The owner orchestrator: exact components, data rows, event stream, how a question interrupts by voice and waits, how
   compaction and the third session work, how a skill found online is added safely.
4. How the 30 functions appear to the receptionist and to the owner with the 20-tool limit.
5. The three most likely ways this speedrun fails, and the cheapest test that would catch each.
