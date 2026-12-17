# 2026-12-17 approvals card masking (m-1) and REG-GREEN, ported from lane/k1-int

Agent session (Claude Opus 5.5) for Bobby; local commits on `fix/approvals-card-masking` only, nothing pushed.

- REG-GREEN: `registry.ts` and `needs.ts` on main were unchanged since the lane's merge base, so the
  registry still said 20 built functions were not built. Cherry-picked (with `-x`) the audit doc, the red
  test, the data fix and the two test adjustments plus their formatting commit. Data only: no code reads
  a registry status. `tests/integration/follow_ups/functions_30.test.ts` still passes on main.
- m-1: main's phone API already removed card numbers from text, but an address stored as `+1` and 16 card
  digits is one 17-digit run that `redactCardNumbers` keeps whole; it was shown and approvable. The desk
  page showed addresses, names and words raw. Ported `card_address.ts` (address rule D-116, masking with
  `redactCardNumbers`, a card split between name and words) and put the refusal in the approve services.
- Not ported (agent's call, not Bobby's): the change-words box logic (`keptFromBox`), the delivery worker's
  re-check (`card_check.ts`), the owner agent's reads (main scrubs every owner tool result already),
  the lane's FL numbers (main uses FL-180 to FL-184 for other things). See `docs/limitations.md` FL-339 to FL-341.
