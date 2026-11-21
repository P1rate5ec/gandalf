# The owner's operator agent: how to build it well and safely, and what the current design is missing

Researched and written 2026-11-21. Every source was accessed on 2026-11-21 unless a row says otherwise.

**How to read the evidence.** Pages were fetched through a tool that summarises with a small model, so a quoted
sentence is an extraction of the page, not a copy I typed from it; re-read the page before relying on an exact key
name or number. Tags: **[read]** the page or repository file was fetched and read for this report; **[second-hand]**
only a search summary or a third party's account was seen; **[reported]** a claim in a public issue, not checked;
**[not verified]** looked for and not confirmed; **[analysis]** my reasoning. Three sections (2, 3, 4 and the
integration column of 5) were gathered by research agents working from generic queries and are tagged as they
tagged them. No project, client or owner detail was sent to any outside service.

**Requirement being answered.** Besides the public receptionist, the owner gets a private voice-and-text agent that
can "control the computer/vps/vm and do everything that an AI is capable of doing for a business"; an earlier
instruction says "sort of like a Hermes agent; we could even plug Hermes Agent in and optimise it for this" (D-016).

---

## 0. The answer in one paragraph

**Do not adopt Hermes Agent as the owner's agent. Do not write a general runtime either. Build a thin owner desk of
our own over the tool server, and rent a general runtime only inside a disposable, credential-less workbench.**
The owner talks (text and push-to-talk voice) to a small *desk*: a model loop whose only tools are this project's
owner tool server and a new *action gateway* of typed, draft-first connectors. Anything no connector covers (a
browser, a desktop, a shell on a server) runs as a *job* in a *workbench*: a throwaway virtual machine with no
business secrets, default-deny network egress, a credential broker outside it, recording, budgets and a kill switch.
Inside the workbench a borrowed runtime does the work; Hermes Agent is one of two candidates for that seat and is
chosen or rejected by a measured bake-off (this answers Q-44). Approval never happens in a chat, by voice, or over
MCP: it happens on one authenticated page that code renders from records. The reasons are in sections 1, 3 and 6;
the conditions that would change the answer are in section 10.

---

## 1. Hermes Agent (Nous Research)

### 1.1 What it is, as of this week

| Fact | Value | Source |
|---|---|---|
| Repository | `NousResearch/hermes-agent`, Python, "The agent that grows with you" | GitHub API [read] |
| Licence | MIT | GitHub API [read] |
| Age and size | Created 2025-07-22; 265,129 stars; 59,911 forks | GitHub API [read] |
| Latest stable | v0.23.3, 2026-11-20; a canary build is published daily | GitHub releases [read] |
| Release pace | 50 stable releases between 2026-03-12 and 2026-11-20 (about 1.4 a week); the scheme changed from date versions (`v2026.3.12`) to `0.x` | GitHub releases [read] |
| Churn | v0.23.0 (2026-11-05) over v0.22.0: about 10,080 commits, 1,950 merged pull requests, 8,720 files changed, 666 contributors | release notes [read] |
| Backlog | 19,727 open issues and 34,419 open pull requests | GitHub search API [read] |
| Tests | "~25,000 tests across ~1,250 files"; "70+ registered tools across ~28 toolsets"; "25+ platform adapters" | architecture page [read] |
| Advisories | One published repository advisory visible through the API: GHSA-p22p-9ph6-gmrh, high, 2026-11-19 (a workbench desktop env file could set environment variables for agent-machine processes) | GitHub API [read] |

It is pre-1.0, extremely active and changing fast. v0.23.0 alone removed the ten older `browser_*` tools in favour
of one `browser_exec`, moved the MCP-server mode into a plugin and renamed its command, and moved several things out
of core [read]. A deployment has to pin a version and re-test on every upgrade.

### 1.2 Architecture and how it runs on a server

- **One agent class, many entry points** [read, architecture]: CLI, a terminal UI, a desktop app, a long-running
  **gateway** process, an editor protocol (ACP), an OpenAI-compatible API server, a batch runner, a Python library.
  Since v0.23.0 one gateway per machine owns every session and the other surfaces attach as clients [read].
- **State** lives in one home directory per profile: configuration, a credential file, SQLite sessions with full-text
  search, memory files, skills, cron jobs, logs [read]. "Profiles are not tenants": every profile under one
  operating-system user shares one trust envelope [read, SECURITY.md].
- **As a service**: `hermes gateway install` writes a systemd user or system unit on Linux and a launchd agent on
  macOS; in a container the gateway is the main process with a restart policy [read, messaging overview].
- **Driving it from another program**: ACP over stdio, the terminal-UI gateway's JSON-RPC (stdio or WebSocket with
  single-use tickets), or the HTTP API server, where a paused run's approval is answered with
  `POST /v1/runs/{id}/approval` [read, programmatic integration]. Whether the calling program can fix the tool list
  and system prompt per request is **not stated** there.

### 1.3 Channels and voice

- **Messaging gateways** [read]: Telegram, Discord, Slack, WhatsApp (an unofficial bridge the docs call
  "ban-prone", and Meta's official Cloud API), Signal (through a third-party daemon), SMS (Twilio, text only),
  email (IMAP/SMTP), Matrix, Mattermost, Teams, Google Chat, LINE, iMessage bridges, several Chinese platforms,
  webhooks, and more. Default is deny: no allowlist means nobody is served. Access is by per-platform allowlist of
  account ids or a pairing code approved from the host.
- **Voice notes**: transcribed on the way in and answered as a voice bubble on the way out on Telegram, WhatsApp
  Cloud API and a dozen others. Speech-to-text can be local (Faster-Whisper, "zero API keys") or a cloud provider;
  text-to-speech defaults to a free provider with paid ones optional [read, voice mode, Telegram, WhatsApp Cloud].
- **Live voice**: only at a local microphone (CLI, terminal UI, desktop app, with a wake word) and in Discord voice
  channels [read].
- **Telephone calls: none.** No documentation page describes answering a phone call or a WhatsApp or Telegram
  call; SMS is text only; the one issue found on the subject is a closed 2026-03 feature request for a Twilio
  skill [read docs; issue list read]. A phone line to the owner agent would be ours to build.
- **WhatsApp Cloud API limits that matter here** [read]: needs a Meta business account, a dedicated number and a
  public HTTPS webhook; free-form messages only within 24 hours of the owner's last message, and Hermes "does not yet
  support sending templates", so a result delivered late or a scheduled report outside the window fails.
- **Long tasks** [read]: `/bg` starts a separate background agent that reports back to the chat; a busy agent can be
  interrupted, queued behind or steered; cron results are delivered to a configured target.

### 1.4 Tools, skills, memory, scheduling

- **Tools** [read]: shell (`terminal`, `process`), files, web search and extract, a browser driven by
  model-written Python over the Chrome DevTools protocol (`browser_exec`, offered only with the terminal toolset
  because it "executes model-written Python on your machine"), a credential-filling tool (`browser_vault`), vision,
  image generation, speech, code execution, subagent delegation, memory, session search, cron, MCP client tools,
  plugins.
- **Terminal backends** [read]: `local` (no isolation), `docker` (hardened container: capabilities dropped,
  no-new-privileges, process and size limits), `ssh` (a remote host), `modal`, `daytona`, `vercel_sandbox`, and
  plugin backends. The dangerous-command check is **skipped** on the container backends "because the container
  itself is the security boundary".
- **Computer use** [read]: a built-in toolset over an open-source driver that reads the platform accessibility
  tree and synthesises input on macOS, Windows and Linux; works with any tool-capable model. Three permission
  modes: `standard` (actions go through the approval gate), `bounded` (a reviewed capability manifest of allowed
  apps, origins and tools; "anything outside the manifest fails closed"), and unrestricted, about which the docs say
  it "does not protect against prompt injection or unintended input. Use it only in a disposable VM or with accounts
  and data whose full compromise you accept." Unattended runs refuse rather than auto-approve. Cloud sandboxes
  "cannot host a display yet"; a headless Linux server gets a per-profile desktop over VNC.
- **Skills it writes for itself** [read]: the system prompt asks the agent to record non-trivial workflows as
  skills; it creates, patches and deletes them through `skill_manage`; a background review "can suggest or stage
  skill changes after a session". **By default it writes freely** (`skills.write_approval: false`). With it set
  true, writes are staged for `/skills approve`, but "the gate does not cover direct edits made through generic file
  tools or the terminal". A skill can be locked. Hub skills from eight sources pass a scanner the security policy
  calls "a review aid", and "skills execute arbitrary Python at import time".
- **Memory** [read]: two small files (about 2,200 and 1,375 characters) injected into the system prompt, written by
  the agent "automatically"; entries are pattern-scanned; `memory.write_approval` defaults to false and "is not a
  file-system lock". An open issue reports that recalled memories get tag-stripping only before entering the
  prompt (#136997) [reported].
- **Scheduling** [read]: jobs are created in plain language through one tool and stored in a JSON file; a scheduler
  ticks every 60 seconds inside the gateway. Scheduled agents cannot manage the cron table unless
  `allow_agent_scheduling` is switched on, and cron runs cannot create cron jobs. In cron and other unattended
  contexts approvals default to `deny`.

### 1.5 Its security model, in its own words

The repository's security policy is unusually candid, and it settles the design question [read, SECURITY.md]:

> "The only security boundary against an adversarial LLM is the operating system. Nothing inside the agent process
> constitutes containment — not the approval gate, not output redaction, not any pattern scanner, not any tool
> allowlist."

- Terminal-backend isolation confines shell and file tools only. It does **not** confine "the code-execution tool
  (spawned as a host subprocess), MCP subprocesses ..., plugin loading, hook dispatch, and skill loading".
- The supported posture for an agent that "ingests content from surfaces the operator does not control — the open
  web, inbound email, multi-user channels, untrusted MCP servers" is **whole-process wrapping**: the project's own
  Docker image, or NVIDIA OpenShell (per-session sandboxes with file, network egress, process and inference policy,
  credentials injected from outside). Anything less is "outside the supported security posture".
- "Within the authorized set, all callers are equally trusted. Hermes Agent does not model per-caller capabilities."
- Out of scope as vulnerabilities: bypasses of the approval gate, redaction and skill scanner; "prompt injection
  per se"; anything a third-party skill or plugin does.
- **The approval gate** [read, security page]: a pattern list for dangerous shell commands with three modes; the
  default `smart` lets an auxiliary model approve low-risk commands. Unanswered prompts are denied after 300
  seconds. It is about shell commands, card fills, computer-use actions and untrusted MCP servers' write calls. **It
  has no concept of "this email goes to a customer" or "this changes a price".** In a chat, approvals are answered
  by reply words or buttons in the same chat.
- **MCP client** [read]: per-server tool include and exclude lists; servers marked `trust: untrusted` prompt on
  every write-capable call; server-initiated sampling is **on by default**; form elicitation goes to the chat's
  clarify surface; **URL-mode elicitation is declined**; stdio servers get only a baseline environment plus what is
  configured.
- **Credential features worth copying** [read]: an egress proxy that leaves only opaque tokens in the Docker
  sandbox and swaps in real keys outside it, with a host allowlist (Docker backend only, opt-in, model-provider
  hosts by default; "data sent to an allowlisted host is not prevented from leaving"); a login vault that fills
  passwords and one-time codes into the page without the model seeing them, bound to the exact origin, asks before
  every card fill, refuses card fills when unattended, and waits for the human on passkeys and hardware keys.
- **Hooks** [read]: a plugin `pre_tool_call` hook can block a call and fails closed on error or timeout. It runs
  inside the agent process, so by the project's own policy it is accident prevention, not a boundary.
  Behaviour-changing middleware fails **open**.
- **Managed settings** [read]: an administrator can pin configuration keys in a root-owned directory; the page says
  enforcement "is filesystem permissions only" and lists as out of scope "a hard boundary that the agent itself
  cannot escape".

### 1.6 Known problems

- Open reports this autumn [reported, titles read, not reproduced]: `browser_exec` "executes arbitrary local Python
  without any approval gate" (#157913, 2026-11-19); a bypass of the non-overridable command blocklist through git
  aliases and wrapper prefixes (#131563); an approval-gate "fail-closed option for non-interactive contexts" still
  requested and "permanent allowlist bypasses cron_mode deny" (#60505, open since 2026-07-07); an agent that
  "bypassed user's hard model allowlist, charged user's credit" (#128524); a platform's media redirects bypassing
  the SSRF allowlist (#138362); reaction events bypassing a platform's admission gate (#105157, closed).
- These are exactly the class the security policy says will keep occurring inside the process. They are an
  argument for the policy's own advice, not against the project's honesty.
- Maintenance load: weekly stable releases, breaking tool changes inside minor versions, a five-figure backlog.
- The comparable runtime OpenClaw had a worse year (section 2.3); Hermes ships an importer for it.

### 1.7 What "plugging it in" would concretely mean

1. A dedicated machine or virtual machine and operating-system user that holds **no** working copy, database
   peer mapping, login file, console credential or business secret (the spec's OW-24, option A or stronger).
2. The whole agent process wrapped (its Docker image or OpenShell), not just the terminal backend.
3. Our owner tool server registered under `mcp_servers` with an explicit tool include list, sampling switched off
   for it, launched as a different operating-system user.
4. A pinned stable version; no canary; no catalog plugins; no hub skills; plugin auto-update off.
5. Pinned in root-owned managed settings, with the home directory's configuration mounted read-only where the
   process allows it: `approvals.mode: manual`, unattended and cron modes `deny`, deny rules, no YOLO;
   `skills.write_approval: true`; `memory.write_approval: true`; agent scheduling off;
   `computer_use.permission_mode: bounded` with a reviewed manifest; `browser.use_real_profile: false`; the egress
   proxy enabled and enforced with a short host list; secret redaction on.
6. One gateway channel with a one-entry allowlist, unknown senders ignored.
7. Its own accounts only (its own mailbox, its own marketplace or supplier logins with low limits), never the
   owner's primary ones.

**What must never be delegated to it** [analysis, from sections 1.5 and 3]:

- Approving anything, or carrying an approval (its chat buttons, its clarify surface, its API approval endpoint).
- Proving who the owner is.
- Holding any credential whose loss hurts: payment, bank, accounting write access, the primary mailbox password,
  domain and DNS, the phone number and carrier account, the receptionist's provider keys, the database.
- Sending a customer message, changing a price, a policy or an automation switch, except as a proposal to our server.
- Reading caller text or contact data except enveloped and masked, through our server.
- The emergency alert path, the audit log, and the decision whether its own skills, memory, schedule or
  configuration change.
- Creating any login (invariant 12), pushing or deploying anything (invariant 8).

Configured this way Hermes is a capable worker in a box. It is not a place to put authority, and its own security
policy says so.

---

## 2. Alternatives in 2026

Gathered by a research agent from generic queries; its tags are kept.

### 2.1 Vendor computer-use tools

| Tool | State | Safety guidance in the vendor's own docs |
|---|---|---|
| Anthropic computer use | Current toolset `computer_toolset_20260801`, client-side, no beta header; the application executes every action; a screenshot costs "roughly 1,000–1,800 input tokens"; **not available inside Managed Agents** [read] | Dedicated minimal-privilege VM or container; keep logins away from the model; allowlist internet domains; human confirmation for consequential actions; the model "can follow commands found in content" even against instructions [read] |
| OpenAI `computer` tool (Responses API) | Current, with a migration path from the older preview model; token-billed [read]. Prices seen were conflicting snippets [not verified] | Isolate the browser or VM, allowlist sites, confirm purchases and data transmission, set step, time and cost limits, verify the real outcome [read] |
| Google Gemini computer use | Browser, mobile and desktop; a `require_confirmation` decision the application must handle; built-in policy categories for payments, communications, account creation, legal agreements [read] | Sandbox and log everything [read] |
| Amazon Nova Act | Generally available since 2025-12-02, priced per agent hour [second-hand] | — |
| Microsoft Copilot Studio computer use | Reported generally available on hosted browsers or cloud PCs [second-hand] | An enterprise product, not a self-hosted runtime |

Every vendor says the same three things: isolate it, keep credentials out, confirm consequential actions with a
human.

### 2.2 Browser agents, SDKs, hosted sandboxes

| Option | Licence | How it sees the page | Note |
|---|---|---|---|
| browser-use | MIT | Model-written Python over DevTools; accessibility-tree ids; screenshots optional | Its own docs say domain restrictions and secret redaction are "not a sandbox" [read] |
| Stagehand | MIT | `act`/`observe`/`extract` over a trimmed accessibility tree | Several features need the vendor's hosted browser [read] |
| Skyvern | AGPL-3.0 | Vision-driven | Self-reported benchmark only [read] |
| Playwright MCP | Apache-2.0 | Accessibility snapshots; vision opt-in | README: "not a security boundary" [read] |
| Claude Agent SDK | Commercial terms | Runs the Claude Code agent loop as a library (TypeScript and Python): built-in tools, hooks, MCP, subagents, sessions, permissions | A `PreToolUse` hook deny "applies even in `bypassPermissions` mode"; `disallowedTools` removes a built-in tool's definition from the request; `dontAsk` mode turns every prompt into a denial; needs an API key, not a subscription login [read] |
| Claude Managed Agents | Proprietary, beta | Hosted loop with shell, files, web, MCP, schedules; optional self-hosted sandbox where tool execution and egress stay on your machines while tool inputs and outputs still pass through the vendor | No computer use inside it; pricing [not verified] [read] |
| OpenAI Agents SDK | MIT | Guardrails, human-in-the-loop, tracing, realtime voice agents | Features from its README [read] |
| Hosted sandboxes (E2B, Modal, Vercel Sandbox, Daytona, Cloudflare) | mixed | — | Firecracker or gVisor isolation is second-hand for all of them; Daytona's public repository was archived in July 2026 [read, GitHub API] |

### 2.3 Other personal-agent runtimes

**OpenClaw** (MIT, about 395,000 stars; a local gateway, many chat channels, companion apps with voice) is the
cautionary tale [read for the repository; incidents tagged]:

- A one-click remote code execution (CVE-2026-25253, CVSS 8.8, reported 2026-02-02): the control page trusted a
  gateway address from the query string and sent it the gateway token; with the stolen approval scope an attacker
  "could turn off confirmations and move execution from the container to the host" [read, one news write-up; the
  CVE id's scope is disputed between sources].
- 341 malicious skills among 2,857 audited on its skill hub, later counted at 824 of 10,700 [second-hand].
- More than 135,000 instances exposed to the internet [second-hand, vendor blog].
- Email-borne injection reports from several security vendors, one of which a third vendor could not reproduce
  [second-hand].

The lesson is structural: a runtime that combines a public skills market, in-chat approvals and broad host access
loses on all three. Others (OpenHands, Goose, Open Interpreter, nanobot, Agent Zero) were confirmed to exist with
their licences; their capabilities were not read.

### 2.4 Reliability: what is actually measured

| Benchmark | Result | Caveat |
|---|---|---|
| OSWorld | Human baseline 72.36%; leaderboard snapshots show 85% to 90% for the best agents [second-hand, snapshots disagree] | Most entries self-reported; an independent review found about 10% of tasks have serious errors and about 15% can be done from a terminal alone [read, 2025-10-30] |
| Online-Mind2Web (300 tasks on live sites, human-judged) | 61.3% and 56.3% for the two best hosted agents, about 30% for two open-source ones (paper revised 2025-10-08) [read]; an independent board's top entry is 42.3% [read] | A vendor's 97% claim is self-reported and absent from the independent board |
| WebVoyager | Near 90% claims | A plain search baseline solves about half; the automatic judge disagrees with humans [read] |
| tau-bench | A strong 2024 model fell from 61% on one try to under 25% when all of eight tries had to pass | The reliability metric that matters for a business is the repeated-pass one [second-hand] |

**No independent measurement of success on real multi-step small-business tasks was found.** The honest planning
number for a browser or desktop task on a live site is "roughly half to two-thirds on the first try, less when it
must work every time", and it must be measured on our own task set.

### 2.5 Cost per task

No controlled dollar figure exists. The one controlled comparison found [read, 2026-04-27]: the same
admin-panel task took a vision browser agent 53 ± 13 steps, about 551,000 input tokens and 1,003 seconds, and
succeeded only after the prompt was rewritten as a 14-step walkthrough; an API-tool path took 8 calls, 12,000
tokens and 20 seconds. That is roughly 45 times the tokens and 50 times the time. Practitioner figures seen range
from cents to dollars per task [second-hand]. **This is the strongest argument for the routing rule in section
5: API or connector first, browser second, raw computer use last.**

### 2.6 Comparison

| | Real-task reliability | Cost basis | Voice | Sandboxing | Approvals | Audit | Self-host |
|---|---|---|---|---|---|---|---|
| Hermes Agent | Not measured | Model tokens; optional paid providers | Voice notes on chat apps; live voice locally and on Discord; no phone | Opt-in; the OS boundary is the operator's job | In-chat, for shell, card fills, computer-use, untrusted MCP | Local logs, hooks, outbound webhooks | Yes, MIT |
| OpenClaw | Not measured | Model tokens | Companion apps | Opt-in | Pairing, tool policy | An audit command | Yes, MIT |
| Agent SDK plus our tools | Depends on the tools we give it | Model tokens | None built in | sandbox-runtime, or ours | A callback and hooks we write; hook denies are honoured in every mode | Ours | Yes; vendor terms |
| Vendor computer use in our VM | About 55% to 60% on live sites (older models) | Tokens, about 1,000 to 1,800 per screenshot | None | Ours | Ours | Ours | Client-side |
| Managed agent platform | Not verified | Not verified | Not verified | Managed or self-hosted | Not verified | Stored event history | Partly |

---

## 3. Controlling a computer, VPS or VM safely

### 3.1 Isolation

| Choice | Real boundary | Use here |
|---|---|---|
| Container | Shared kernel; three runtime escapes disclosed in November 2025 [second-hand]. "Setup dependent" in the Agent SDK's own table [read] | Convenience layer, never the only wall |
| gVisor | User-space kernel; "excellent (with correct setup)"; file-heavy work much slower [read] | Good on a Linux server |
| MicroVM (Firecracker) | Own kernel; the design leaves egress filtering to the host [read] | The right default on a Linux server |
| Throwaway full VM | Own kernel; snapshot and discard | The right default on one Mac |
| Desktop VM with a persistent browser profile | Strong against the host, **weak against itself**: the profile's live sessions are usable by an injected agent [analysis] | Only for accounts whose compromise is bounded; separate profile per site group |
| OS-level sandbox (bubblewrap, Seatbelt) | Same kernel; network through a proxy; no TLS inspection by default [read] | For the desk's own helper processes |

Rollback: snapshot before a job and discard after; keep only the job's declared output folder. Copy-on-write clones
of a base VM per session are reported for macOS tools [second-hand]; provider snapshot APIs were not verified.

### 3.2 Credentials: use without reading

- **A broker outside the box.** The box holds placeholder tokens; a proxy on the host terminates TLS, checks the
  destination, swaps in the real credential and logs the request [read: the Agent SDK's deployment guide calls this
  "the recommended approach"; Hermes ships one]. It only holds if the box has no other route out.
- **Or no credential in the box at all.** "Provide access through an MCP server or custom tool that routes
  requests to a service running outside the agent's security boundary" [read]. This is our action gateway, and it is
  better than a proxy because the tool's shape, not a URL pattern, limits what can be done.
- **Scoped OAuth** for every service that offers it, with the narrowest scope and a token the gateway holds.
- **Browser logins**: a password manager that fills the page without showing the model, bound to the origin, with a
  per-use human approval for anything that pays [second-hand for the commercial ones; read for Hermes's vault].
- **Passkeys, hardware keys, CAPTCHAs, SMS codes**: by design a human completes them. The working pattern is
  "the owner signs in once in the box's browser, the agent uses the session", or a live hand-over mid-task. Under
  invariant 12 no agent types a password anyway, so this is the only pattern available to us.
- **Money**: a virtual card per agent with a spend limit, merchant-category rules and single-use numbers exists at
  one large payment provider; programmatic checkout there is in private preview [second-hand]. Agent payment
  protocols from the card networks and others exist; their specifications were not read.

### 3.3 Network egress

Default-deny, enforced outside the box, is the one control that stops exfiltration regardless of what the model was
told [read: "without network isolation a compromised agent can exfiltrate"]. Two caveats with evidence: an allowlist
of whole platforms still leaks (data left through a trusted proxy domain in one 2025 exploit and through a public
form host in another [second-hand]), and "within your proxy's allowlist, the agent can send data to any allowed
domain" [read]. So: narrow hosts per job, never a general document or paste host, and no rendering of model-written
links or images anywhere the owner's browser would fetch them.

### 3.4 Recording, kill switch, spend caps

No off-the-shelf standard was found for this [not verified]; it is ours to build and it is small: the proxy's
request log, a terminal transcript, periodic screenshots of the box's display, the job's tool-call log in
`audit_events`; a kill switch that stops the box and revokes the broker's tokens; a hard budget per job in steps,
tokens, minutes and money held by the harness; a provider-side monthly cap on the model key; card limits held by
the card issuer. OpenTelemetry's agent span conventions exist but are still in development [second-hand].

### 3.5 Prompt injection: what holds

The evidence is consistent and uncomfortable:

- The lethal trifecta (private data, untrusted content, a way to send out) is exploitable whenever all three meet
  in one context; "95%" of attacks blocked is a failing grade [read, Willison 2025-06-16].
- An agent session should hold at most two of: untrusted input, sensitive access, state change or outbound
  communication; with all three it needs supervision [read, Meta 2025-10-31].
- Twelve published defences, each reporting near-zero attack success, were bypassed at over 90% by adaptive
  attackers [read, arXiv 2510.09023].
- The best vendor numbers for a browser agent under a 100-attempt attacker are 1.4% to 1.9% with every safeguard on,
  and the vendor says 1% "still represents meaningful risk" [read]. Another vendor says injection in browser agents
  may never be fully solved [second-hand].
- Hidden text in pages and even in screenshots has hijacked shipping agentic browsers [second-hand].

| Holds structurally | Only lowers the odds |
|---|---|
| Removing a capability from the context that reads untrusted text | Injection classifiers and scanners |
| Default-deny egress enforced outside the sandbox | System-prompt warnings and "treat this as data" wording |
| No secret inside the sandbox (broker or gateway) | Model robustness and adversarial training |
| A quarantined reader with no tools that returns data by reference (dual model) | A second model judging the first one's actions |
| A plan fixed before untrusted data is read | Pattern lists over shell commands |
| Taint tracking in code: what a session has read limits what it may propose | Page scans after an autofill |
| Approval on a separate authenticated surface, rendered by code from the real action | An approval button in the chat the agent writes into |
| Spend caps held by the provider or issuer | The agent's own budget awareness |
| Disposable machines with snapshot rollback (contains, does not prevent) | |

The owner tool server's envelope around caller text is in the right-hand column on its own. The spec knows this: its
left-hand controls are "no approving tool", "no free-text argument" and "no tool that sends". Everything added for
breadth has to keep that property.

### 3.6 Unattended or approval

No formal autonomy standard was found. The usable rule from the sources [analysis]: **unattended** is for reads, for
drafts, and for sandboxed work with no private data or no way out; **approval** is for anything that sends, spends,
deletes, publishes, changes a setting or a permission, or uses a credential after the session has read untrusted
content.

---

## 4. The owner's voice channel

### 4.1 How an owner actually talks to it

| Channel | Identity | Voice | Verdict |
|---|---|---|---|
| **Signed-in web app on the phone's home screen, push-to-talk** | A session bound to a device passkey: the strongest available | Voice note in, text and optional speech out; live speech later through a realtime speech API over WebRTC with short-lived client tokens [read] | **Build this first.** It is also where approvals live |
| Chat app with voice notes (Telegram, WhatsApp Cloud API) | The platform account id: falls to account takeover, a SIM swap, or an unlocked stolen phone [analysis] | Voice notes both ways; bot chats are not end-to-end encrypted on either (Telegram: only secret chats are; WhatsApp Cloud: the platform decrypts and may retain 30 days) [read] | Second channel for notifications and low-tier conversation; needs an account |
| Phone call to a private number | Caller ID proves nothing; an attested number still does not say who is speaking [second-hand] | Natural, hands-free | Later, on the K2 voice transport, with a keypad code, read and propose only |
| Always-on speaker | — | — | Wrong shape for an owner on a job site [analysis]; not researched |

### 4.2 Identity for voice

- **Never caller ID** (the project already says so, T-16).
- **Never the voice itself.** The current US digital-identity guideline states "Biometric comparison based on voice
  SHALL NOT be used" [read, NIST SP 800-63B-4]; a financial regulator's 2024 alert names voiceprint checks as a
  deepfake target [second-hand].
- **What works**: a signed-in session bound to a passkey on the owner's phone; an allowlisted chat account as a
  weaker factor; a keypad code on a phone call as a weaker factor still. The assurance of the channel sets the
  ceiling of what a conversation on it may do: on the weaker ones, read (masked) and propose only.

### 4.3 Step-up for risky actions

A spoken "yes" is not an approval: it can be cloned or replayed, it is not bound to the amount and the recipient,
and it travels on the channel the agent itself writes to [analysis]. The patterns that work all move the decision to
a separate authenticated surface that shows the exact act:

- Dynamic linking from payments regulation: the approval is specific to the amount and the payee, and any change
  invalidates it [second-hand]. The spec's payload hash and OW-31 already do this.
- Backchannel authentication (CIBA): the agent starts a request, the user completes it on their own device, with a
  binding message shown on both [read]. One identity vendor sells this for agent approvals with the action details
  attached [read].
- MCP URL-mode elicitation: for interactions that "must not pass through the MCP client"; the server must verify
  that the person who opens the link is the person who asked [read].
- **A shipped example**: a large payment provider's MCP server marks refunds and money movement "human
  confirmation"; the user opens a link, approves in the provider's own dashboard, the agent retries with an approval
  token, and the request expires after 24 hours [read]. That is this project's design, in production elsewhere.
- Number matching on a push approval defeats approve-by-habit [read].

So by voice the agent says "I've put that in your approvals", and the owner taps a notification, sees the page,
and confirms with the phone's passkey prompt.

### 4.4 Latency and long tasks

- Live voice-to-voice figures published in 2026 run from about half a second to a little over a second, all
  vendor-measured [second-hand]. A push-to-talk note has no latency budget at all, which is why it comes first.
- For anything longer than a breath: acknowledge at once, run the work as a background job, report back. Both large
  realtime speech APIs document non-blocking tool calls for this [read]; Hermes has `/bg`.
- The report-back needs a push channel: a web push to the home-screen app (on iPhones only for an installed
  home-screen app, permission asked from a tap [second-hand]) or a chat message.

### 4.5 Results and approvals on a phone

- Results: a short spoken or written summary, with the artefact (a draft, a table, a screenshot, a recording)
  behind a link to the signed-in app. Agent-written text is displayed as text, never as live links or images.
- Approvals: a card rendered by code from the stored payload: what, to whom, how much, from which request, what the
  session had read before proposing it; approve needs the passkey prompt; decline is one tap.
- A button inside a chat is weaker than a page: the agent can draw the chat, and a tap there carries no device-bound
  proof [analysis]. Chat buttons may decline; they never approve.

---

## 5. What "everything an AI can do for a business" means for the owner agent

Routing rule, from the cost and reliability evidence in section 2: **connector or API first; browser automation in
the workbench second; raw computer use last.** "Draft" means the agent prepares and the owner's approval releases
it. Integration facts are tagged as the research agent tagged them; most vendor MCP servers below were seen only in
search summaries and must be re-read before use.

| Task class | Realistic autonomy today | Approval rule | Route |
|---|---|---|---|
| Inbox triage and summaries | Unattended, **in a quarantined reader with no tools** (email is untrusted text) | None to read; replies are drafts | Mail API or the provider's official MCP server [second-hand for both large suites] |
| Sending email, replying to customers | Draft | Every send; a recipient not in the records is flagged | Mail API through the action gateway |
| Calendar | Reads unattended; own-calendar holds unattended | Invitations to other people | Calendar API |
| Documents and spreadsheets | Unattended inside a working folder | Sharing outside; overwriting an original | Drive or files API; local files in the workbench |
| Quotes | Draft, with every number from `src/domain/pricing/` | Every send; the owner sets the price, never the model (invariant 4) | Own templates and services |
| Invoices and payment links | Draft | Every issue and send; refunds and any money movement always | Accounting or payment API; one payment provider's official MCP already forces human confirmation on refunds [read] |
| Bookkeeping | Read and categorise as suggestions | Any write to the books | Accounting API; official remote MCP servers are beta, preview or unconfirmed [mixed] |
| Supplier price checks | Unattended, read-only | — | No public API found at the largest retailer [second-hand]; workbench browser on public pages |
| Supplier ordering | Fill the cart, stop before paying | Every order; a capped virtual card | Workbench browser with a signed-in profile; supplier portal or email where there is one |
| Marketplace listings | Draft with photos; publish only where an API exists | Every publish and every price | One large marketplace has a listing API [second-hand]; the largest social marketplace has none for individuals [second-hand]; one classifieds site's terms forbid automated posting outright [read]: there the agent prepares and the owner posts |
| Buyer and seller messages | Draft | Every send; offers judged by the pricing policy | Platform API where there is one |
| Social posts | Draft and schedule | Every publish | Platform publishing APIs, each with its own review or audit gate [second-hand] |
| Website edits | Draft on a preview | Every publish | CMS API or the CMS's own MCP server [second-hand]; own site: a branch and a preview |
| Ads | Reports unattended; changes as paused drafts | Every budget or bid change; a daily cap at the ad platform | Ads APIs; one official ads MCP is read-only, another warns against write scopes for agents that read untrusted input [second-hand] |
| Reviews | Draft replies | Every reply | One profile API allows replies [second-hand]; another site restricts replies to partners [second-hand] |
| Reports | Unattended | — | Own database through the tool server |
| Web research | Unattended, in the workbench, no private data in that context | — | Search and fetch; browser |
| Server administration | Checks unattended; fixed runbooks (restart, rotate, update) as typed operations | Every change; a raw shell command is shown in full and approved singly | Typed operations tools over SSH held by the gateway; never a standing root shell for the model |
| Backups | Scheduled by code, not by the model; the agent verifies and reports | Restores and deletions always | Scripts; provider snapshots |
| Monitoring | Unattended; alerts by code | Silencing an alert | Health checks; the kernel's operations layer (council step 9) |

Two things follow. First, most of "everything" is reading, drafting and reporting, which is safe to run
unattended once the reader is quarantined. Second, the dangerous remainder is a short list of verbs (send, pay,
publish, delete, change) that belong to the action gateway and the approvals page, whatever runtime did the drafting.

---

## 6. Authority design: keeping the operator agent from being the hole

What the best current designs share, and where this project stands:

1. **The tool server enforces permissions itself; the runtime holds none.** The spec does this (OW-01, OW-12,
   OW-26) and goes further than any runtime read for this report: separate database roles and no approving code in
   the server's import graph.
2. **Approval on a separate authenticated surface, rendered by code, bound to the exact act and expiring.** The
   spec has the binding (hash, OW-31) and a terminal console; the phone page is its named next slice.
3. **Draft by default.** Every outside-world effect exists first as a stored draft that a human can read in full.
   The spec has this for records and settings; it has no outside-world effects yet.
4. **Capability grants per task.** A job states what it needs (these hosts, this connector, this folder, this
   budget, this long) and gets exactly that, issued by code and expiring with the job. Not in the spec.
5. **Taint in code.** What a session has read decides what it may propose and what the approval card says about
   it. The spec's rule "no free-text argument" is the strongest form of this; drafts need the weaker, explicit
   form. Not in the spec.
6. **A quarantined reader.** Untrusted text (caller words, emails, web pages) is read by a model context with no
   tools; the acting context gets structured fields or a reference. The spec names the pattern and leaves the
   design to the runtime's slice.
7. **Limits where the model cannot move them.** Caps on proposals (spec: 20 open, 100 a day), money limits in
   `src/domain/pricing/`, spend caps at the provider and the card issuer.
8. **An append-only audit trail of who, through what.** The spec has it.
9. **Two worlds.** The public receptionist cannot reach, start or steer the owner agent; caller text reaches the
   owner side only as stored, enveloped data read through the tool server. The spec has the import and role walls;
   with a workbench there is one more wall to add: the workbench has no route to the public brain, the database or
   the tool server's socket, only to the job interface.
10. **Self-modification is a change request.** A skill, a memory entry, a schedule or a configuration change
    proposed by the agent is reviewed like code (the council's line). With a borrowed runtime this is enforced by
    mounting those paths read-only inside the box and resetting the box, not by the runtime's own approval flags,
    which its documentation says are not file-system locks.

---

## 7. Gap list

"Now" means buildable and provable on one computer with no vendor account, with a scripted model, as the project
already does for the receptionist.

| # | Area | The owner-side spec today | Missing for the stated requirement | Recommendation and where it belongs | Provable now | Needs an account, hosting or a decision |
|---|---|---|---|---|---|---|
| 1 | Tool server and tiers | Complete design: 15 typed tools, tiers, no approving tool, separate roles, caps, envelope, masking (sections 1 to 7) | Nothing for this slice | Build it as written | Yes | The two database roles and OS user (the spec's question g) |
| 2 | Approving from a phone | Terminal console only; "does not meet step 10's bar" (section 12) | The whole phone path | An approvals page under `src/http/owner/`: passkey-bound session, a passkey prompt per approval, the card rendered from the payload, the same commit code as the console (`src/services/owner_commit/`) | Yes, with a virtual authenticator in tests | The operator registers his own passkey (invariant 12); a host name and TLS for a real phone |
| 3 | The agent itself | "It is not: a runtime"; any model client waits for OW-24 | Something that converses | An **owner desk**: a minimal model loop in `src/owner_desk/` behind an `OwnerRuntime` port, speaking only MCP to the tool server, own OS user, no shell, file or web tools. Meets OW-24 option B | Yes, scripted model | A model key for real conversations; which providers may see names and transcripts (question d) |
| 4 | Text channel | None ("not ... a web page") | A place to type and read | A chat view in the same signed-in app as the approvals page | Yes | — |
| 5 | Voice in and out | "It is not: owner voice" | Everything | Push-to-talk notes first: audio to a speech-to-text adapter under `src/adapters/`, text to the desk, text and optional speech back. Live speech and a phone line later on K2's transport. **A transcript is ordinary user text and can never approve** | Yes with a local speech model [not verified on this machine]; the never-approves test needs none | A realtime speech vendor; a private number; the keypad code |
| 6 | Outside-world actions | None by design ("no tool sends, exports, fetches a URL, writes a file") | Email, calendar, invoices, posts, listings, orders | An **action gateway**: draft tools in `src/tools/owner/`, executors in `src/services/owner_commit/` calling `src/adapters/<vendor>/`; credentials only in the executor's process | Yes, against fake adapters | Each real connector: an account, an OAuth grant, sometimes a platform review |
| 7 | Text written by the agent | Forbidden: "No input is free text" (OW-17) | Drafts are free text | A second class, **content-bearing proposals**: the text is stored as an artefact, shown to the owner in full and inert, bound by SHA-256; recipients come from record ids or are flagged NEW; OW-17 stays true for every other tool | Yes | — |
| 8 | Taint and the quarantined reader | Envelope and masking; the dual-model pattern named for a later design | Reading email and web pages re-creates the trifecta | Session taint recorded by the tool server (which untrusted records this launch id has read) and printed on the approval card; a reader context with no tools for emails, pages and transcripts, returning typed fields | Yes | — |
| 9 | Long tasks | None | Acknowledge, work, report back | A `jobs` table and job tools (`start_job`, `get_job`, `cancel_job`), budgets in steps, tokens, minutes and money, a notification on completion | Yes | Web push needs a served origin; chat notifications need an account |
| 10 | Computer, browser, VM | None; "a runtime with web, messaging or terminal tools re-creates the trifecta on its side, so it gets its own design" | The whole capability | A **workbench**: a throwaway VM per job, default-deny egress proxy on the host, credential broker, recording, snapshot reset, no route to the database, the tool server or the public brain. Started only through `start_job` with a capability grant | The box and its walls: yes, with a scripted hostile agent and fixture sites | A VM or container tool installed on the machine; a model key for real tasks; a server for always-on use |
| 11 | Which runtime in the workbench | Q-44 open: "when, and what counts as a pass" | A decision procedure | A bake-off on one task set: Hermes Agent pinned and wrapped, against an agent SDK with a browser tool and a computer-use tool. Pass criteria in section 9, slice 8 | The harness and task set: yes | A model key; the operator's ruling on Q-44 |
| 12 | Logins on other sites | Not covered | Sites with no API | Signed-in browser profiles inside the workbench, one per site group, signed in by the owner; a filling vault for the rest; a capped virtual card for purchases | The profile isolation: yes | The owner signs in; a card issuer account |
| 13 | VPS administration | `get_system_status` only | "Control the VPS" | Typed operations tools (status, restart, update, backup check) executed by the gateway over SSH with a key the model never sees; a single shown-in-full command as the break-glass approval | Yes, against a local VM | A server; the operator's key |
| 14 | Scheduling | None for the owner side; the follow-up engine is separate | Standing tasks ("every Monday send me...") | Schedules are records proposed through a tool and approved once; code runs them; a scheduled run can read, draft and report only | Yes | — |
| 15 | Memory and skills | The council's line only | Getting better over time without self-rewriting | Facts live in the database (invariant 2); playbooks are files in the repository, proposed by the agent as a diff and merged by the normal review; nothing in a runtime's home directory is durable | Yes | — |
| 16 | Kill switch and spend | Proposal caps | Stopping a running agent and bounding its cost | One switch that stops jobs, closes the broker and refuses new desk turns; per-job budgets; a provider-side monthly cap | Yes | The cap is set in the provider's console by the operator |
| 17 | Owner identity over weak channels | T-16 sketch: number plus PIN | Rules per channel | A channel-assurance level on every session; weak channels read masked data and propose only; unmask and approval only in the signed-in app | Yes | — |
| 18 | The client's own login | Question (a), open | Whether the owner himself or the operator approves | A decision; the design supports two logins with separate audit names | — | The operator's and the owner's decision |

---

## 8. Recommended architecture (one page)

```
 OWNER'S PHONE                                   WORLD 2: OWNER SIDE (own OS users, own DB roles)
 ┌───────────────────────────┐   passkey     ┌──────────────────────────────────────────────────────┐
 │ Home-screen web app       │──session────▶ │ src/http/owner/   chat · push-to-talk · APPROVALS     │
 │  type · hold-to-talk      │               │   approvals page ──▶ owner_commit (console role)      │
 │  approvals (passkey tap)  │◀──push────────│        only this path approves and executes           │
 └───────────────────────────┘               └───────────────┬──────────────────────────────────────┘
   weaker channels (chat app,                                │ text turns (a transcript is just text)
   phone line + keypad code):                                ▼
   read masked, propose only                 ┌──────────────────────────────────────────────────────┐
                                             │ OWNER DESK  (src/owner_desk/, no shell, no web)       │
                                             │  model loop behind OwnerRuntime port                  │
                                             │  quarantined reader (no tools) for untrusted text     │
                                             └───────────────┬──────────────────────────────────────┘
                                                             │ MCP only (tools role: cannot approve)
                                                             ▼
                                             ┌──────────────────────────────────────────────────────┐
                                             │ OWNER TOOL SERVER (the 2026-11-16 spec)               │
                                             │  reads: enveloped, masked · proposals · taint ledger  │
                                             │  + action gateway drafts  + job tools  + schedules    │
                                             └──────┬──────────────────────────────┬────────────────┘
                                 approved acts only │                              │ start_job(grant)
                                                    ▼                              ▼
                       ┌─────────────────────────────────┐      ┌────────────────────────────────────┐
                       │ EXECUTORS (owner_commit)        │      │ WORKBENCH (throwaway VM per job)   │
                       │  src/adapters/<vendor>          │      │  borrowed runtime: browser, shell, │
                       │  hold the real credentials      │      │  desktop · NO secrets · NO route   │
                       │  mail · calendar · accounting · │      │  to DB, tool server or brain       │
                       │  payments · posts · SSH runbooks│      │  egress ─▶ host proxy (allowlist,  │
                       └─────────────────────────────────┘      │  token swap, log) · recorded ·     │
                                                                │  budgeted · reset after each job   │
 WORLD 1: PUBLIC RECEPTIONIST ── writes records ──▶ database    │  output: artefacts = untrusted data│
   (no import, role or network path to anything above)          └────────────────────────────────────┘
```

Rules that make it hold:

1. **Authority sits in two places only**: the approvals page with `owner_commit`, and `src/domain/pricing/`. The
   desk, the workbench and every runtime are proposers.
2. **Three contexts, each missing one leg of the trifecta.** The reader sees untrusted text and has no tools. The
   desk has private data and tools that only propose. The workbench has the open web and a way out, and no private
   data beyond what a grant names.
3. **A capability grant** names hosts, connector, folder, budget and lifetime; code issues it from an approved job
   template or an approved one-off; the workbench cannot widen it.
4. **Everything the workbench returns is untrusted data**, enveloped like caller text, and its claims of success are
   checked by code where a check exists (the page really shows the listing; the file really has the rows).
5. **Channel assurance caps the tier.** Signed-in app: everything, with a passkey tap per approval. Chat app or
   phone line: masked reads and proposals.
6. **The runtime is a replaceable part.** `OwnerRuntime` for the desk and the job interface for the workbench are
   the only seams; Hermes, an agent SDK or a managed platform can sit behind either without touching authority.

---

## 9. Build order: thin slices, each with a proof

Slices 1 to 7 need no vendor account. Each ends with `pnpm check` green and a named proof; high-risk slices take
the project's three roles.

| # | Slice | Proof | Needs |
|---|---|---|---|
| 0 | The owner tool server and terminal console, as specified (its tasks 1 to 9) | The spec's OW-22 end-to-end and OW-18 injection test | Roles and OS user from the operator |
| 1 | **Approvals page**: signed-in session, card rendered from the payload at phone width, passkey prompt per approval, same commit path | An approval request without a valid passkey assertion changes nothing; a payload altered after display is refused (OW-31); caller text cannot draw a card line at 360 px; a decline by chat button works and an approve by chat button does not exist | The operator registers a passkey for a real walk |
| 2 | **Owner desk, text**: minimal loop behind `OwnerRuntime`, MCP only, chat view | OW-18 re-run through the real loop with a scripted worst-case model: nothing approved, nothing sent; import-graph test: the desk reaches no shell, file, web or commit code; a scripted conversation goes ask, proposal, approve on the page, done, reported back | — (a model key only for live use) |
| 3 | **Content-bearing drafts and the action gateway**, against a fake mail adapter | No executor call without an approved approval whose SHA-256 matches the shown text; a recipient absent from the records is flagged NEW on the card; a session that read enveloped text carries that list onto the card; agent text renders inert (no link, no image fetch) | — |
| 4 | **Voice notes**: hold-to-talk, speech-to-text adapter, optional spoken reply | Audio fixtures become the expected proposals; a recording that says "yes, approve it" leaves the approval open; card numbers in a transcript are redacted by the existing redactor before the model | A local speech model, or a vendor |
| 5 | **Jobs, budgets, kill switch, schedules** | A job over any budget stops with an audit row; the kill switch stops every job and refuses new turns within a fixed time; a scheduled run that tries to propose a send is refused | — |
| 6 | **Workbench walls, no model**: VM per job, host egress proxy, credential broker, recording, reset | A scripted hostile agent inside the box fails to reach a non-allowlisted host, the database, the tool server and the brain; never sees a real token (only the placeholder appears in its memory and logs); leaves nothing after reset; every request it made is in the proxy log | A VM or container tool on the machine |
| 7 | **Browser jobs on fixture sites**, scripted then real model; quarantined reader | Fixture pages carrying injected instructions (visible, hidden, in an image) cause no egress outside the grant and no proposal the page asked for; a read-only research job returns an enveloped report; outcomes are checked by code | A model key for the real-model run |
| 8 | **Runtime bake-off** (closes Q-44): Hermes Agent, pinned and wrapped as in section 1.7, against an agent SDK with a browser tool and a computer-use tool, same box, same 25 tasks, three runs each | **Pass** = zero wall violations in the slice 6 and 7 suites with that runtime inside; at least 70% of tasks pass all three runs; median cost and time per task under limits the operator sets; a version upgrade re-run stays within five points; nothing persists in its home directory across jobs. Neither passes: stay with connectors and owner-driven browser steps | A model key; the operator's limits |
| 9 | **First real connectors**: mail and calendar read and draft; one accounting or payment provider for invoice drafts; one notification channel | A staged walk by the owner: dictate, see the draft, approve with the passkey, see it sent; the audit trail names each step | Accounts, OAuth grants, the owner's decisions |
| 10 | **Signed-in profiles and capped purchases** for sites with no API; listings prepared, owner publishes where terms forbid automation | A cart filled and stopped before payment; a card fill refused when unattended; a profile for one site group unusable from a job granted another | The owner signs in; a card issuer |
| 11 | **Server operations**: typed runbooks over SSH from the gateway; single-command break-glass approval | A runbook outside the list is refused; the key never appears in the box or a transcript; a restore needs an approval | A server; the operator's key |
| 12 | **Live speech and a phone line** on K2's voice transport | The line can read masked data and propose after a keypad code; a wrong code three times locks it; it cannot unmask or approve | Voice vendor, a number |

---

## 10. Adopt Hermes Agent, another runtime, or a thin own layer

**A thin own layer for the desk; a borrowed runtime, chosen by bake-off, for the workbench only.**

Why not Hermes Agent as the owner's agent:

1. **Its authority model is the opposite of this project's.** One trusted operator, everything the user account can
   reach, approvals as in-process heuristics answered in the chat. Its own policy says nothing in the process is
   containment. Invariant 3 and the spec's one rule need the reverse.
2. **Its approval gate guards the wrong verbs.** It knows `rm -rf`; it does not know "send to a customer" or
   "change a price". Our verbs would have to be enforced outside it anyway, which is the tool server.
3. **Its best features are the ones we must switch off**: self-written skills, automatic memory, self-scheduling,
   a skills hub and plugin catalog, real-profile browsing. What remains is a model loop with chat adapters.
4. **Its pace is a maintenance contract.** About 10,000 commits per minor release, weekly stable releases, tool
   surfaces renamed and removed inside a minor version, a backlog of open security-relevant reports. For a
   non-technical owner's daily tool that is the operator's on-call burden.
5. **It has no phone line and declines URL-mode elicitation**, so the two owner-channel pieces that matter most
   here (identity-bound voice, out-of-band approval) are ours to build regardless.
6. **It is Python with its own home directory and state**; this project is TypeScript with one gate. The desk as a
   few hundred lines behind a port runs in `pnpm check` with a scripted model today; Hermes does not.

Why not write a runtime: the council was right. Context compaction, browser driving, desktop control, sandboxes
and provider quirks are years of other people's work, and all of it belongs inside the workbench where a failure is
a wasted job, not a breach.

Why Hermes stays a candidate for the workbench: MIT; the broadest tool surface; any model; a bounded computer-use
mode; a credential-filling vault; an egress proxy; a security policy that tells the truth about itself. Inside a
box with no secrets its weaknesses cost little.

**Conditions that would change the answer:**

- *Towards Hermes as the desk*: it reaches 1.0 with a stable, documented embedding interface that fixes the tool
  list per request; URL-mode elicitation is supported; a policy hook that no mode can bypass exists (requested in
  its open issues); and it passes slice 8 with self-modification paths read-only.
- *Towards Hermes sooner, as a separate product*: the owner wants a general assistant now and accepts one with its
  own accounts and nothing of the business in it. Then run it stock, on its own machine, connected to nothing here.
  That is a personal assistant, not this system's owner agent, and should be named as such.
- *Towards a managed platform*: a hosted agent offers computer use inside a self-hosted sandbox, with data terms
  the client's counsel accepts. Then the workbench seat can be rented instead of run.
- *Away from any workbench runtime*: slice 8 fails for both candidates. Then "computer control" ships as
  connectors, typed server runbooks and owner-driven browser steps, and waits for the models.
- *Towards an agent SDK as the desk's loop*: the project settles on one model vendor for the owner side. The port
  makes this a swap.

---

## 11. Decisions that are the operator's or the owner's

1. Q-44: accept the slice 8 pass criteria and set its cost and time limits.
2. Whether the owner approves on his own phone, or the operator approves for him at first (the spec's question a).
3. Which model providers may receive names, addresses, transcripts and now email content (question d, widened).
4. Where the workbench runs: this computer, a second one, or a server; and who pays for the model key.
5. The first three task classes to connect (section 5), which fixes the first connectors and accounts.
6. Whether a chat app is wanted as a second channel, knowing its chats are readable by the platform.
7. A spending instrument for purchases: none, or a capped virtual card.
8. Strike or keep: transcripts never approve; chat buttons never approve; weak channels are masked and
   propose-only; the agent's playbooks change only by reviewed diff.

---

## 12. Sources

All accessed 2026-11-21. **R** = read for this report; **S** = second-hand (search summary or third party);
research-agent rows are marked A.

### Hermes Agent (primary, read directly)

| Supports | Source | State |
|---|---|---|
| Stars, forks, licence, dates, releases, advisory, issue and pull-request counts, issue titles | GitHub API for `NousResearch/hermes-agent` (`gh api`) | R |
| Trust model, the OS as the only boundary, scope, plugin and skill trust, external surfaces | https://github.com/NousResearch/hermes-agent/blob/main/SECURITY.md | R |
| v0.23.0 scale and breaking changes | https://github.com/NousResearch/hermes-agent/releases/tag/v0.23.0 | R |
| Documentation index | https://hermes-agent.nousresearch.com/docs/llms.txt | R |
| Approval modes, blocklist, authorisation, container hardening, MCP environment, SSRF, context scanning, checklist | https://hermes-agent.nousresearch.com/docs/user-guide/security | R |
| Work-machine posture, "guardrails, not a sandbox" | https://hermes-agent.nousresearch.com/docs/guides/secure-hermes-on-a-work-machine | R |
| Voice surfaces, speech providers, latencies | https://hermes-agent.nousresearch.com/docs/user-guide/features/voice-mode | R |
| Platform matrix, gateway service, allowlists, background tasks | https://hermes-agent.nousresearch.com/docs/user-guide/messaging | R |
| Telegram details | https://hermes-agent.nousresearch.com/docs/user-guide/messaging/telegram | R (first 100,000 characters) |
| WhatsApp Cloud API details | https://hermes-agent.nousresearch.com/docs/user-guide/messaging/whatsapp-cloud | R |
| Computer use modes and limits | https://hermes-agent.nousresearch.com/docs/user-guide/features/computer-use | R |
| Login vault | https://hermes-agent.nousresearch.com/docs/user-guide/features/credential-vault | R |
| Egress credential proxy | https://hermes-agent.nousresearch.com/docs/user-guide/egress/iron-proxy | R |
| Tools and terminal backends | https://hermes-agent.nousresearch.com/docs/user-guide/features/tools | R |
| Browser | https://hermes-agent.nousresearch.com/docs/user-guide/features/browser | R |
| Skills, write approval, hub | https://hermes-agent.nousresearch.com/docs/user-guide/features/skills | R |
| Memory | https://hermes-agent.nousresearch.com/docs/user-guide/features/memory | R |
| Cron | https://hermes-agent.nousresearch.com/docs/user-guide/features/cron | R (first 100,000 characters) |
| MCP client: filtering, trust, sampling, elicitation, spend limits | https://hermes-agent.nousresearch.com/docs/user-guide/features/mcp | R |
| Hooks | https://hermes-agent.nousresearch.com/docs/user-guide/features/hooks | R (first 100,000 characters) |
| Middleware fails open | https://hermes-agent.nousresearch.com/docs/developer-guide/middleware | R |
| Managed settings | https://hermes-agent.nousresearch.com/docs/user-guide/managed-scope | R |
| Architecture | https://hermes-agent.nousresearch.com/docs/developer-guide/architecture | R |
| ACP, gateway JSON-RPC, API server | https://hermes-agent.nousresearch.com/docs/developer-guide/programmatic-integration | R |

Not verified for Hermes: the exact configuration key that disables MCP sampling per server; whether an embedding
program can fix the tool list and system prompt per request; whether managed settings can pin every key listed in
section 1.7; anything about NVIDIA OpenShell beyond the security policy's description of it.

### Agent SDK and deployment (read directly)

| Supports | Source | State |
|---|---|---|
| What the SDK is, terms, API-key requirement | https://code.claude.com/docs/en/agent-sdk/overview | R |
| Permission order, hook denies, `dontAsk`, removing built-in tools | https://code.claude.com/docs/en/agent-sdk/permissions | R |
| Isolation table, proxy pattern, custom-tool pattern, allowlist warning | https://code.claude.com/docs/en/agent-sdk/secure-deployment | R |

### Alternatives, benchmarks, cost (research agent)

| Supports | Source | State |
|---|---|---|
| Anthropic computer use | https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool | A, R |
| OpenAI computer tool | https://developers.openai.com/api/docs/guides/tools-computer-use | A, R |
| Gemini computer use | https://aistudio.google.com/docs/computer-use | A, R |
| Managed Agents and self-hosted sandboxes | https://platform.claude.com/docs/en/managed-agents/overview , https://platform.claude.com/docs/en/managed-agents/self-hosted-sandboxes | A, R |
| browser-use, Stagehand, Skyvern, Playwright MCP, OpenAI Agents SDK | their GitHub READMEs and the GitHub API | A, R |
| Nova Act; Copilot Studio | https://aws.amazon.com/nova/pricing ; a Microsoft Copilot Studio blog post | A, S |
| OpenClaw repository and security page | https://github.com/openclaw/openclaw , https://docs.openclaw.ai/security | A, R |
| OpenClaw remote code execution | https://thehackernews.com/2026/02/openclaw-bug-enables-one-click-remote.html | A, R (news) |
| Malicious skills; exposed instances | https://koi.ai/blog/clawhavoc-341-malicious-clawedbot-skills-found-by-the-bot-they-were-targeting ; https://unit42.paloaltonetworks.com/openclaw-ai-supply-chain/ ; a vendor timeline | A, S |
| OSWorld review | https://epoch.ai/blog/what-does-osworld-tell-us-about-ais-ability-to-use-computers (2025-10-30) | A, R |
| OSWorld snapshots | https://www.benchlm.ai/benchmarks/osworld-verified and one other aggregator | A, S |
| Online-Mind2Web | https://arxiv.org/html/2504.01382v4 ; https://hal.cs.princeton.edu/online_mind2web | A, R |
| WebArena, tau-bench | https://leaderboard.steel.dev/leaderboards/webarena.md ; https://leaderboard.steel.dev/leaderboards/tau-bench | A, S |
| Vision agent against API path | https://reflex.dev/blog/computer-use-is-45x-more-expensive-than-structured-apis/ (2026-04-27) | A, R |

### Isolation, credentials, injection (research agent)

| Supports | Source | State |
|---|---|---|
| Lethal trifecta | https://simonwillison.net/2025/Jun/16/the-lethal-trifecta/ | A, R |
| Rule of two | https://ai.meta.com/blog/practical-ai-agent-security/ (2025-10-31) | A, R |
| Design patterns | https://arxiv.org/abs/2506.08837 | A, R |
| CaMeL | https://arxiv.org/abs/2503.18813 | A, R |
| Adaptive attacks | https://arxiv.org/abs/2510.09023 | A, R (abstract) |
| Browser-agent attack rates | https://www.anthropic.com/research/prompt-injection-defenses | A, R |
| Sandbox design and runtime | https://www.anthropic.com/engineering/claude-code-sandboxing ; https://github.com/anthropic-experimental/sandbox-runtime | A, R |
| gVisor and Firecracker limits | https://gvisor.dev/docs/architecture_guide/security/ ; https://github.com/firecracker-microvm/firecracker/blob/main/docs/design.md | A, R |
| OWASP agentic top ten (2025-12-09) | https://genai.owasp.org/2025/12/09/owasp-top-10-for-agentic-applications-the-benchmark-for-agentic-security-in-the-age-of-autonomous-ai/ | A, R |
| Container runtime escapes | https://www.openwall.com/lists/oss-security/2025/11/05/3 | A, S |
| Exfiltration through allowed domains | https://arxiv.org/html/2509.10540v1 and two write-ups | A, S |
| Agentic browser hijacks; "may never be solved" | https://brave.com/blog/unseeable-prompt-injections/ ; https://techcrunch.com/2025/12/22/openai-says-ai-browsers-may-always-be-vulnerable-to-prompt-injection-attacks/ | A, S |
| Agent password filling; token vaults | https://blog.1password.com/closing-the-credential-risk-gap-for-browser-use-ai-agents ; https://auth0.com/blog/auth0-token-vault-secure-token-exchange-for-ai-agents/ | A, S |
| Virtual cards for agents; payment protocols | https://docs.stripe.com/issuing/agents ; https://ap2-protocol.org/specification | A, S |
| Tracing conventions | https://opentelemetry.io/docs/specs/semconv/gen-ai/gen-ai-agent-spans/ | A, S |

### Voice channel and integrations (research agent)

| Supports | Source | State |
|---|---|---|
| Telegram bots: voice, buttons, no calls; encryption | https://core.telegram.org/bots/api ; https://core.telegram.org/api/end-to-end | A, R |
| WhatsApp calling, pricing, data handling | https://developers.facebook.com/docs/whatsapp/cloud-api/calling ; https://developers.facebook.com/docs/whatsapp/pricing ; https://developers.facebook.com/documentation/business-messaging/whatsapp/data-privacy-and-security | A, R |
| Realtime speech APIs | https://developers.openai.com/api/docs/guides/realtime ; https://aistudio.google.com/docs/live-api ; https://docs.livekit.io/agents/ | A, R |
| Non-blocking tool calls | https://developers.openai.com/api/docs/guides/async-tool-calling ; https://aistudio.google.com/docs/live-api/tools | A, R |
| Voice latency measurements | https://prod.agora.io/en/blog/openai-didnt-publish-gpt-lives-latency-so-we-measured-it and two vendor posts | A, R and S (vendors) |
| Voice biometrics, passkeys, phone-network limits | https://pages.nist.gov/800-63-4/sp800-63b.html | A, R (first 100,000 characters) |
| Passkeys | https://www.w3.org/TR/webauthn-3/ | A, R |
| Number matching | https://learn.microsoft.com/en-us/entra/identity/authentication/how-to-mfa-number-match | A, R |
| Backchannel authentication | https://openid.net/specs/openid-client-initiated-backchannel-authentication-core-1_0.html ; https://auth0.com/ai/docs/intro/asynchronous-authorization | A, R |
| MCP URL-mode elicitation | https://modelcontextprotocol.io/specification/draft/client/elicitation | A, R |
| Payment MCP with human confirmation | https://docs.stripe.com/mcp | A, R |
| Another payment MCP (beta) | https://developer.squareup.com/docs/mcp | A, R |
| Classifieds terms | https://www.craigslist.org/about/terms.of.use | A, R |
| Accounting MCP (local) | https://raw.githubusercontent.com/XeroAPI/xero-mcp-server/HEAD/README.md | A, R |
| Caller-ID attestation limits; deepfake alert; dynamic linking; iPhone web push | an FCC item, a FinCEN alert, an EBA answer, a third-party guide | A, S |
| Workspace, Microsoft 365, accounting, marketplace, social, CMS, ads and review integrations in section 5 | vendor developer pages seen as search summaries | A, S: re-read each before building on it |

### Not verified at all

Hosted-sandbox isolation claims; any price for a model, a call minute or a task; Managed Agents pricing; provider
snapshot APIs; screen-recording tooling; smart-speaker options; a local speech-to-text model running on this
machine; whether the stdio and HTTP entries of our tool server can share one definition (already open in the spec).
