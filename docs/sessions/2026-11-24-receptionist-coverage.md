# Session 2026-11-24: receptionist coverage (one builder, isolated worktree)

Scope: capture of every call kind, appointment types, open hours, owner alert, negotiation switch,
text channel. Failing tests first, each slice; targeted files only (the full suite was not run here).

- `record_request`; `scheduling.types`; `src/config/open_hours.ts`: merged into `k1/kernel` as eb08f96.
- Owner alert (migration renumbered 0009 to 0011 on the merge of `k1/kernel`), `pnpm alerts`.
- `pnpm policy:activate|policy:deactivate|policy:show`; a whole simulated call negotiates against an
  activated policy. `RunFixtureOptions.prepare` added to the simulator for it.
- `POST /v1/text/messages`. No provider; HTTP tests only.

Not done: a text transport in the simulator (the HTTP tests cover it); the opt-out is read through
`calls.from_e164`, so deletion by age or of a contact also forgets a STOP (needs a suppression list
before any real texting); the emergency script's wording ("hang up", "over the phone") is spoken
unchanged by text; an idle text session (15 minutes) ends as `provider_failure`; rescheduling does not
know the appointment's type; nothing here met a real model, text or phone.
