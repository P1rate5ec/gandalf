# The question put to the council (identical for every member)

The repository at /Users/bobbymeher/Documents/gandalf (branch `k1/kernel`) is "Nick AI OS": an AI
operating system for a construction company that also buys and resells products. Its heart is a
customer-facing AI voice receptionist; around it sit an owner-only voice and text agent, a CRM, 30
follow-up and automation functions, and a small online presence. It is built almost entirely by AI
agents, and the owner intends it to be guided, run and maintained by AI for a long time.

The owner's instruction, in his words:

"this is your codebase and you will maintain it for a long time, do what it is you need to finish
this project to the point where i am not needed for testing, use llm council to figure out what is
needed to do and i also want you to remember this is an ai native app that will be guided and run by
ai so use karpathys llm council repo to decide how to go forward and audit what you have done so far
and make sure the 30 automations are present and refined and think of anything else that might be
needed by researching and reassessing what youre doing"

And, a little later:

"you have permission to install whatever you need and do whatever you need to push this project to
the cutting edge of whats possible for the needs of this project make sure that all our features are
cutting edge and up to date with the current bleeding edge"

You are one member of that council. Answer independently. Ground every claim about the repository
in what you read there (cite file paths and lines). Be direct: if the current approach is wrong,
slow, over-built or pointed at the wrong thing, say so and say what to do instead.

## Where to look (pointers, not conclusions)

- `CLAUDE.md`, `CONTEXT.md`, `README.md`, `docs/limitations.md` (the dated record of what is and is
  not proven), `docs/sessions/RESUME-PROMPT.md` (current state and blockers),
  `knowledge/decisions.md` (the decision ledger).
- Design: `docs/superpowers/specs/2026-11-13-llm-first-kernel-design.md`; plans under
  `docs/superpowers/plans/` (the K1 index, waves 1 to 3, the automation functions plan
  `2026-11-14-automation-functions-plan.md` which places the 30 functions).
- Code: `src/`, tests under `tests/`, simulation fixtures, `config/business/`, `.github/workflows/`.
- Reviews: `stages/07_review/output/`.

## Facts about the present state (verify them if you doubt them)

- Everything proven so far is proven in simulation or against a local database. No real language
  model has ever been called by this code, no real phone call has been made, nothing is deployed.
- No model API key, no telephony or speech vendor account and no test phone number exist; only the
  owner may create accounts, keys and logins, and no agent may read or type a credential or open
  any `.env*` file.
- Four task branches holding unfinished or unmerged work (the outage path, the model adapter edge,
  caps and boundary checks, the end-of-call path) exist only on a second computer and are not on
  the remote. The owner has said he will push them from there; it has not happened yet.
- The CI workflow file is pushed, but the hosting account's billing stopped every job from starting.
- The client's business facts (services, hours, prices, service area) are not yet known.

## What to answer (use exactly these seven headings)

1. **Audit of what exists.** What is really built and how sound is it; what is claimed but thin;
   what is over-built for this stage; what is missing that a working product needs. Strongest
   three things, weakest five things.
2. **Getting the owner out of testing.** What machinery must exist so that AI agents can test this
   product end to end without him: simulated callers driven by a real model, evaluation sets with
   graders, voice-loop tests, regression gates, CI, staging, monitoring after launch. What needs
   him today; what will always need him (and how to shrink that to a one-time setup); what should
   be built first.
3. **AI-native operation.** What it means for this product to be guided and run by AI after launch
   (the owner's agent, self-monitoring, evaluations in production, agents changing configuration
   and prompts safely, agent-readable runbooks, incident handling), what the repository already
   has for that, and what it lacks.
4. **The 30 automation functions.** Check each of the 30 by number in the automation plan: is it
   present, placed in a phase, and specified well enough to build (trigger, data it needs, consent
   and legal basis, stop conditions, what proves it works)? List every function that is missing,
   merged away, vague or wrong, and give the refinement. Say which of them can be proven without
   the owner.
5. **What else is needed, and is it cutting edge.** Things nobody has planned yet. Then compare
   the main features and technical choices (the voice stack and turn-taking, the model and how it
   is called, tool use, evaluation, the agent that serves the owner, the automations, memory, the
   developer tooling and dependencies) with the best current practice, and name each place where
   this project is behind, with the specific upgrade. Research it: your training data is out of
   date, so search the web for the current state (voice agents and speech-to-speech models, their
   evaluation, agent frameworks, AI operations). Use only generic search terms, never the
   project's or the owner's name or any detail of this repository. Say what you verified by
   search and what you are recalling.
6. **How to go forward.** The next ten concrete steps in order, each with what "done" means and
   whether it can be done now on this computer given the facts above. Say plainly what to do about
   the four absent branches (wait, set a limit, rebuild here, work around), and whether the order
   of work (close wave 2, then waves 3 to 5 of the kernel, then live voice, the owner agent, the
   automations, the website) is right.
7. **Risks and what to stop.** The five biggest risks, and anything the project should stop doing.

Length: at most 2,500 words. Plain language, full sentences.
