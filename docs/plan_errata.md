# Plan errata (append-only)

Errata override the plan text they name.

## 2026-11-12

- E-01: `engines.node` raised from 24 to 26 before any code was written, to use the
  built-in `Temporal` API for timezone math (verified `typeof Temporal === "object"` on
  Node 26.13.0).
- E-02: Biome 2.6 formats Markdown and JSON by default; the linter is restricted to
  `src/`, `tests/`, `scripts/` and root `*.ts` so docs and `package.json` keep their
  own formatting.
- E-03: public tool `get_my_appointments` added (returns only id, time and purpose of
  upcoming appointments tied to the caller's own number); reschedule and cancel need it to
  choose among several appointments. Spec R-08 and R-16 are unchanged.
- E-04: `evaluate_offer` takes the offered price as a decimal string or number in major
  units and converts it to cents by string parsing, so the model never does cent
  arithmetic.
- E-05: T-07, T-08 and T-12 agents reported that they did not observe a RED run before
  implementing (only T-09 did). Their tests exist and pass; the independent verifier
  (T-19) is asked to mutate behaviour to confirm those tests can fail.
