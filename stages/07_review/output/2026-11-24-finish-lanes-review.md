# Independent review of the merged finishing lanes (2026-11-24)

Reviewer: an opus agent that wrote none of the code. Scope `67166de..b0b0509` (lane/f-merge), read only; no test, server or
network call. Verdict: nothing lets a website visitor act on another's data and nothing lets public code reach owner tools;
the serious faults are merge seams and approvals that do not contain the thing approved.

| Id | Finding | Where |
|---|---|---|
| H1 | Office messages are stored `approved` with no approval row: recorded as sent, can never leave | `src/services/office/messages.ts:39`, `src/services/delivery/source_outbound.ts` |
| H2 | `pnpm deliver` and the owner processes lack booking links: functions 1, 16, 26 blocked `changed_since_queued` | `src/cli/deliver.ts:188`, `owner_server.ts`, `owner_chat.ts` |
| H3 | The model can set prices by importing its own CSV; the approval shows counts, no prices | `src/tools/owner/office_tools.ts:141` |
| H4 | An agreement price set by the model, approved unseen | `src/tools/owner/resale_trade_tools.ts:102`, `src/services/resale/conversations.ts:558`, `requests.ts:79` |
| M1 | Send approvals do not pin recipient or words | `src/services/office/messages.ts:52` |
| M2 | Approved messages with no contact block for good (`no_address`) | `source_outbound.ts`, `judge.ts:71` |
| M3 | Deposits: after a final invoice; drafts credited; progress invoices not credited | `src/services/office/invoice_drafts.ts` |
| M4 | The model chooses a line's tax class | `src/services/office/lines.ts` |
| M5 | A standing task's text counts as the owner's own words | `src/services/owner/agent_schedules.ts`, `src/services/office/owner_words.ts` |
| M6 | Buying limits activated with other amounts than approved | `resale_trade_tools.ts:224` |
| M7 | The photo sweep deletes by absence from whatever database is open | `src/services/website/photos.ts:94` |
| M8 | Three slow connections shut the estimate form | `src/http/site/routes_estimate.ts:170` |
| M9 | Web chat uses up the anonymous callers' allowance | `src/services/spend_caps.ts` |
| M10 | Test drive hands carrier secrets to every child | `src/cli/testdrive.ts:45` |
| M11 | Erasing a contact can wipe unrelated owner records (substring of a name) | `src/services/retention_owner_day.ts` |
| L1 | Test-drive admin uses the real job photo folder and the wrong business file | `testdrive.ts` |
| L2 | `CARRIER_PORT` and the owner port both default to 4320 | env |
| L3 | Web booking marks a typed phone and email verified | `saveConfirmedCallerDetails` |
| L4 | A call stuck after a lost status callback is never swept; ten fill the line | `src/http/carrier/voice_calls.ts` |
| L5 | A wrong provider key is retried to a permanent failure | delivery |
| L6 | A refund is capped at the maximum integer when tax is unknown | `sales.ts:440` |
| L7 | The public role may write the new owner tables | runtime role grants |
| L8 | `/visit` tries counted after the read; web guesses lock phone callers | site |
| L9 | No ready-made specialist holds office or resale tools | `src/owner/ready_made.ts` |
| L10 | Id-only approvals read out no content | several tools |
| L11 | `list_unanswered` is declared `read` but writes | `fact_tools.ts` |
| L12 | Web form replies hold on `no_consent`; the estimate tool says CAD for every currency | site, office |

Not looked at or skimmed: the turns lane (receptionist, brain), `evals` and practice content, admin page rendering,
`office_actions` and `resale_actions` bodies, `money.ts`, the voice box, the Mac driver, the shell, describer prompts,
`carrier/keypad.ts`, `heard.ts`, `documents.ts`, `brain.ts`, `twilio/protocol.ts`, card redaction on every office and resale
field. No real PostgreSQL run, concurrency test or browser walk.
