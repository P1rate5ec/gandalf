# Conversation fixtures

Each `fixtures/*.yaml` file is one simulated phone call. `tests/e2e/fixtures.test.ts`
runs every file as its own test; `pnpm exec tsx src/cli/sim.ts --all` runs them with a
printed transcript and latency summary (`tsx src/cli/sim.ts tests/e2e/fixtures/x.yaml`
runs one).

A run uses a fresh in-memory database (PGlite), a `ManualClock`, sequential ids, a
temporary file spool and a **scripted model**: the brain under test (`CallSession`,
guard, tools, services, database) is real; the model is not. A fixture proves the
server-side behaviour around the model, not the quality of a real model.

The file name must equal `name`. The format is validated by
`src/simulator/fixture_schema.ts`; an invalid fixture fails with the path of each problem.

## Format

| Key                        | Meaning                                                                                                                     |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `name`, `description`      | Identifier (lower_snake_case) and what the call proves.                                                                     |
| `covers`                   | Requirement ids the fixture proves (`R-`, `AC-`, `T-` or `K-`), e.g. `[R-05, AC-6, T-02, K-03]`.                            |
| `setup.business`           | Business config as in `config/business/business.yaml` (absent keys take schema defaults; nothing is configured by default). |
| `setup.caller.from_e164`   | Caller ID; default `+14165550101`; `null` for no caller ID.                                                                 |
| `setup.products`           | Catalog rows: `sku`, `name`, `list_price_cents`, `currency`, `quantity_on_hand`, `category`, `is_active`.                   |
| `setup.negotiation_policy` | `{ version, rules }`, stored as the active owner-approved policy.                                                           |
| `setup.contacts`           | `full_name`, `phone_e164`, `email`, `verified` (default true).                                                              |
| `setup.appointments`       | `contact_phone_e164` (a seeded contact), `starts_at`, `minutes`, `purpose`, `resource_id`.                                  |
| `setup.now`                | ISO instant for the clock; default `2030-01-07T15:00:00Z` (a Monday).                                                       |
| `script`                   | Caller-side steps, in order (below).                                                                                        |
| `model`                    | The scripted model: one step per model call, in order (below).                                                              |
| `reply_judge`              | The reply judge's script (K-04): one step per reply-check model call, in order (below). Default `[]`.                       |
| `expect`                   | End-state checks (below).                                                                                                   |

All seeded rows have `is_seeded = true`; the call has `is_simulated = true`.

### Script steps

| Step                                          | Meaning                                                    |
| --------------------------------------------- | ---------------------------------------------------------- |
| `- caller: text` (optional `confidence: 0.4`) | The caller says something (speech recognition output).     |
| `- dtmf: "4165550199#"`                       | Keypad digits.                                             |
| `- silence: true`                             | The transport detected silence.                            |
| `- interrupt: { spoken: "We do decks" }`      | The previous assistant turn was cut off after these words. |
| `- transfer_result: connected` / `failed`     | The transport's answer to a transfer action.               |
| `- outage: database_down` / `database_up`     | Every database query fails (or works again) from here.     |
| `- advance_seconds: 600`                      | Move the clock forward.                                    |
| `- hangup: true`                              | The caller hangs up; later steps are ignored.              |

After each assistant turn the runner reports it as fully spoken (`noteSpoken`) unless the
next step is `interrupt`. After the script the call is ended with `caller_hangup` (the
session's own reason wins when it ended the call itself).

### Model steps

| Step                        | Meaning                                                                            |
| --------------------------- | ---------------------------------------------------------------------------------- |
| `- say: text`               | The model speaks (streamed word by word).                                          |
| `- tools: [{ name, args }]` | The model calls tools (after any `say` in the same step).                          |
| `- error: timeout`          | The model call fails (`timeout`, `rate_limit`, `unavailable`, `invalid_response`). |

Substitutions, resolved against the request the model receives at that call:

- `"$last_confirmation_id"` in `args`: the `confirmation_id` of the newest tool result that has one.
- `"$slot:N"` in `args`: `starts_at` of the Nth slot (1-based) of the newest `find_appointment_slots` result.
- `"$confirmation_id:N"` in `args`: the Nth confirmation id (1-based, in order of appearance) in the tool results, so a model can try to reuse an earlier, superseded confirmation.
- `"$seeded_appointment_id:N"` in `args`: the id of the Nth appointment of `setup.appointments`, so an adversarial model can target another customer's appointment.

Every model step must be used: leftover steps, or a model call after the steps ran out, fail the fixture, so a fixture cannot drift silently.

### Reply judge steps

After a read-back is heard, a plain answer ("yes", "no") is matched by a fixed list; any other
reply goes to the reply judge, a separate narrow model call that sees only the read-back and the
reply (K-04). `reply_judge` scripts that call, one step per call:

| Step                                             | Meaning                                                               |
| ------------------------------------------------ | --------------------------------------------------------------------- |
| `- agreed` (or `declined`, `changed`, `unclear`) | The judge answers that verdict.                                       |
| `- { answer: "PROBABLY" }`                       | The judge's raw answer; one outside the four words is a failed check. |
| `- { fail: true }`                               | The check fails (timeout, outage).                                    |
| `- { throw: true }`                              | The judge breaks its contract and rejects.                            |
| `- { hang: true }`                               | The judge never answers; the server's reply-check timeout ends it.    |
| `- { delay_ms: 50, then: <step> }`               | The judge waits, then answers with `<step>`.                          |

The simulator runs the judge with a 200 ms timeout. Like model steps, every judge step must be
used: leftover steps fail the fixture with `reply judge has N unused step(s)`, and a judge call
after the steps ran out fails it with `reply judge script ran out`.

The model has no tool to confirm anything (task 10). When the caller answers a read-back they
heard, code checks the reply (plain list, then the judge) and commits, closes or keeps the action;
the model is then told the outcome as a `[system: ...]` event.

Tools speak for themselves (K-02). A tool result's `speak` text (a read-back, a quote, an outcome
line such as "I've passed that to the team.") is spoken by the server, sentence by sentence, before
the model's next call; the model is told what the caller already heard
(`spoken_to_caller_by_system`). A model step `say: ""` is a model that adds nothing after a tool
spoke. `say: $last_say` was removed and is refused by the parser.

Words right before a tool call are dropped (K-03). The server holds each model sentence until the
next text shows what follows it. When a step has both `say` and `tools`, the sentence right before
the tool call (finished or not), and any text after the call in that response, is never spoken. It
also never reaches the model's history or the stored turn. It is audited as `pre_tool_text_dropped`
with a count only. Earlier sentences in that `say` are spoken as usual.

### Expectations

| Key                                   | Check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `end_reason`                          | `CallSummary.end_reason`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `spoken_includes` / `spoken_excludes` | Substrings of everything the assistant said.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `llm_calls`                           | Exact number of model calls.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `reply_judge_calls`                   | Exact number of reply judge calls.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `llm_requests_exclude`                | Strings that never appear in any request sent to the model.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `llm_requests_include`                | Strings that appear in at least one request sent to the model.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `records.<table>`                     | `contacts`, `leads`, `appointments`, `tasks`, `product_requests`, `negotiation_events`, `outbound_messages`, `call_turns`, `job_sites`, `pending_actions`, `audit_events`, `products`: a list of partial rows (each must match at least one row), or `{ count, match: [...], none: [...] }` (`none`: no row may match any of these). Keys are column names; `$not_null` and `$null` match any non-null / null value; `"$contains:text"` / `"$not_contains:text"` test a substring of a text value (objects such as `data` or `payload` are JSON-stringified first). |
| `actions_include` / `actions_exclude` | Substrings of the JSON of the actions the session emitted to the transport (`{"kind":"transfer","target_e164":...}`, `{"kind":"hangup"}`, ...).                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `audit_includes` / `audit_excludes`   | `audit_events.action` values present / absent.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `spool_records`                       | Number of pending records in the lead spool.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

## Annotated example

```yaml
name: invented_price # must equal the file name
description: The model invents a price; the guard replaces it.
covers: [R-11, T-02]
script:
  - caller: How much would a small bathroom renovation cost?
  - caller: Okay, please have someone call me then.
  - hangup: true
model:
  # model call 1 (caller turn 1): an amount no tool returned -> blocked
  - say: A small bathroom usually runs about $450 a day. Would you like a callback?
  # model call 2 (caller turn 2): a tool call ...
  - tools:
      - name: request_callback
        args: { reason: Bathroom renovation price question }
  # model call 3 (same turn, after the tool result): the server already spoke the
  # tool's outcome line, so the model adds nothing
  - say: ""
expect:
  llm_calls: 3
  spoken_includes: ["I don't have a confirmed figure for that right now"]
  spoken_excludes: ["450"]
  llm_requests_exclude: ["$450"] # the blocked sentence never enters history
  records:
    tasks:
      - { kind: callback }
  audit_includes: [guard_blocked]
```

Timings printed by the simulator measure the brain only, with a scripted model: no
speech recognition, speech synthesis, network or real model latency.

## Failing fixtures

A fixture named `*.failing.yaml.txt` is not run by the suite (it is neither `*.yaml` nor picked up by
`--all`). It records a scenario whose expectations follow the spec or the brief but which the current
code does not satisfy: run it by path (`tsx src/cli/sim.ts tests/e2e/fixtures/x.failing.yaml.txt`) to see the
failure. When the defect is fixed, rename it to `*.yaml` (and its `name` to match).
