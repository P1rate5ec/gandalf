# Managed voice-agent platforms: research findings

Fetched: 2026-11-12 (all sources below). Method: WebFetch/WebSearch of vendor docs and pricing pages. Page text was extracted by a small summarizing model, so treat quoted numbers as second-hand extractions of the page; re-verify before contracting. Prices are USD and subject to change.

Claim tags: [doc] vendor documentation, [pricing-page] vendor pricing page, [vendor-claimed] marketing or unmeasured claim, [not found] with where I looked.

Assumptions for cost estimates (mine, not vendor figures): inbound US local number, call ~4 min, 1,200 min/month (10 calls/day) and 7,200 min/month (60 calls/day), LLM in the "mid-small" range.

---

## 1. Vapi

**Status.** Production product; GA status not stated on intro page [not found: docs.vapi.ai/quickstart/introduction]. Workflows were scheduled for retirement Aug 18-19, 2026 with Squads as the replacement; migration page still uses future tense, so confirm what actually shut off [doc: docs.vapi.ai/workflows/legacy-migration]. Assistant/tool versioning (edits no longer go live immediately) added Aug 17, 2026 [doc: whats-new/2026/8/17]. Simulations added Aug 10, 2026 [doc].

**Telephony.** Vapi SIP/telephony is free; BYO Twilio (inbound $0.008/min per Vapi's table), Telnyx ($0.0055), Vonage ($0.00814) [pricing-page]. Inbound webhook `assistant-request` must be answered within 7.5 s end-to-end (fixed) if the number has no assistantId [doc: server-url/events]. Cold ("blind-transfer") and warm transfer modes; assistant-based warm transfer is labelled `warm-transfer-experimental`; Twilio-only warm modes speak a message/summary to the destination; fallbackPlan returns the caller to the assistant on failed transfer [doc: docs.vapi.ai/call-forwarding]. Caller DTMF capture (`keypadInputPlan`: enabled default false, timeoutSeconds 0-10 default 2, delimiters `#`/`*`) is supported only on native Twilio and Vapi SIP numbers; digits arrive as a user message [doc: keypad-input-settings]. DTMF sending via `dtmf` tool. Voicemail detection: several providers, disabled by default [doc: calls/voicemail-detection]; outbound-oriented, inbound relevance not stated.

**Turn-taking.** Configurable startSpeakingPlan (default wait 0.4 s), smart endpointing (LiveKit English-only; Deepgram Flux or AssemblyAI at transcriber level; or custom endpointing server), heuristic transcription endpointing defaults 0.5 s numbers / 0.1 s punctuation / 1.5 s none; stopSpeakingPlan (numWords, voiceSeconds default 0.2, backoffSeconds default 1) [doc: voice-pipeline-configuration]. Backchanneling is handled through stopSpeakingPlan, no separate toggle found [doc]. Orchestration (endpointing, interruption, backchanneling, filler) runs on Vapi infrastructure [doc: security-and-privacy/data-flow].

**Latency (VENDOR-CLAIMED, not measured).** "Sub-600ms response times" (docs intro) and "<500ms average latency" / "sub-500ms" (vapi.ai homepage); no measurement definition given [vendor-claimed].

**Models / BYO LLM.** Dozens of STT/LLM/TTS providers (Deepgram, Gladia, AssemblyAI, Speechmatics; OpenAI, Anthropic, Azure OpenAI, Gemini, Groq; ElevenLabs, Cartesia, etc.) [doc: data-flow]. Custom LLM: you host an OpenAI-compatible `/chat/completions` endpoint; auth via API key or OAuth2 client credentials; URL must be https/public IP, no query string; cannot set `model.url` from public-key web calls (403). Streaming not explained in the guide (sample repo hints at an SSE endpoint) [doc: customization/custom-llm/using-your-server]. Net: conversation control can stay on our server (we generate each reply), but Vapi still owns audio, turn-taking and interruption.

**Tools.** `tool-calls` server message: POST with toolCallList; respond `{results:[{name,toolCallId,result:string}]}`; docs do not state a tool-call response timeout in that page [doc: server-url/events]. API Request tool default timeout 20 s, range 1-300 s via API (not exposed in dashboard); no automatic retries [doc: tools/api-request/reliability]. `request-start` filler message spoken when tool starts; Function tools can run async [doc]. On GPT-Live models classic tool messages are not spoken [doc]. Webhook auth: Custom Credentials (Bearer, or HMAC with algorithm, signature header name, optional timestamp header), legacy `X-Vapi-Secret`. Docs' sample code uses `x-vapi-signature` HMAC-SHA256 and is inconsistent with the credential fields; verify against a real test webhook [doc: server-url/server-authentication; knowledge-base/custom-knowledge-base].

**Data.** Default: recordings/transcripts/logs stored on Vapi; recording retention "configurable" with no durations on that page [doc: data-flow]. Retention by plan: 14 days (no package), 30 days (Core), 180 days (Pro) [pricing-page]. Zero Data Retention: no recordings/transcripts/messages/summaries/logs retained; metadata (cost, latency, usage) kept; mutually exclusive with HIPAA mode; included with any success package [doc: security-and-privacy/zero-data-retention; pricing-page]. HIPAA mode: add-on $2,000/month plus BAA [pricing-page; doc]. SOC 2 Type II, HIPAA, GDPR stated in FAQ [doc: docs.vapi.ai/faq, via search snippet]. EU region: orchestration models on US/EU infrastructure; EU region only with Premier package via sales [doc: data-flow]; support replies conflict on whether all processing can stay in the EU [vendor support forum; low confidence]. Training on customer data: [not found] (data-flow page says recordings/logs kept "to improve service quality" but not training; looked at data-flow, hipaa, zdr pages).

**Pricing** [pricing-page].
- Platform: $0.05/min Vapi hosting (no package, pre-paid); Core $29/mo (10 concurrent, 5 numbers); Pro 10% of hosting fee with $999/mo minimum (30 concurrent). $5 free credits. Extra concurrency $10/line/mo. Concurrency 4 on base plan.
- Pass-through: Deepgram STT $0.0095-0.0099/min; OpenAI LLM $0.0077-0.0452/min; ElevenLabs TTS $0.0146-0.0238/min.
- Estimate (my arithmetic): 0.05 hosting + 0.0099 STT + 0.02 LLM (assumed mid) + 0.0238 TTS + 0.0085 inbound Twilio (Twilio page) = **~$0.112/min**. Range: low 0.05+0.0095+0.0077+0.0146+0.0055 (Telnyx) = 0.0873; high 0.05+0.0099+0.0452+0.0238+0.008 = 0.1369. Vapi's own estimator: $82-129 per 1,000 min (hosting included) [pricing-page]. Monthly: 1,200 min = ~$134; 7,200 min = ~$808 (+$29 Core if wanted for longer retention/ZDR).

**Lock-in.** Config-as-code: assistants, squads, tools and tests as files in git, open-source repo VapiAI/gitops, CLI [doc: quickstart/introduction]. Good export story. Prompts and tool definitions can live in git; orchestration/endpointing remain Vapi-specific.

**Testing.** Web SDK/web calls [doc]. Evals (single decision) and Simulations (AI testers run full conversations vs assistant/squad); docs say simulations do not fully represent real callers and recommend controlled test calls for telephony and voicemail [doc: test/voice-testing; observability/simulations-overview]. Local webhook testing via CLI [doc: cli/webhook].

**Weaknesses from official docs.** Workflows retirement forced migration; GPT-Live disables classic tool messages; no tool retries; webhook signature docs inconsistent; ZDR vs HIPAA exclusive; DTMF capture limited to native Twilio and Vapi SIP (not Telnyx/BYO SIP); custom LLM URL restrictions. Status page not checked (JS-rendered) [not found].

---

## 2. Retell AI

**Status.** Production. Deprecation schedule is active and busy: multi-prompt agents deprecated (API stops creating them 12/15/2026, existing convert 02/01/2027); Cal.com tool types migrating; legacy SIP endpoint retired 09/30/2026; browser SDK 2.x and `create-web-call` v2 deprecated 10/18/2026; many LLM auto-migrations (Gemini 2.5 Pro 11/29/2026; GPT-4.1 nano 10/20/2026; Claude Sonnet 4.5 10/29/2026); ElevenLabs Turbo voices migrated to Flash 07/12/2026 [doc: docs.retellai.com/deprecation-notice/overview]. Implication: you must budget for periodic migrations.

**Telephony.** Retell-managed US/Canada numbers, or BYO via SIP trunk (Twilio/Telnyx), web call SDK [doc: general/introduction]. Retell numbers $2/mo; SIP trunking/custom telephony no Retell charge; $0.015/min telephony on listed Twilio/Telnyx countries [pricing-page]. Transfer: cold (SIP INVITE default or REFER), warm (agent stays, can whisper-debrief the destination, three-way message), agentic warm (a transfer agent talks to the operator then bridges or cancels); caller-ID options; if caller-ID override unsupported the transfer fails [doc: build/single-multi-prompt/transfer-call.md]. DTMF capture on by default: `digit_limit` 1-50, `termination_key`, `timeout_ms` 1000-15000; RFC 2833 [doc: build/user-dtmf.md]. Voicemail/IVR detection (first 3 min, hang up or leave message) but docs say it does not apply to inbound calls [doc: build/handle-voicemail.md]. Voicemail fallback for inbound must therefore be our own logic (business-hours route to a voicemail agent or number) [inference].

**Turn-taking.** Retell handles turn-taking; proprietary model, no spec published [doc]. `interruption_sensitivity` 0-1 (API default 1; dashboard default 0.9); backchannel `enable_backchannel` default false, `backchannel_frequency` 0.8, `backchannel_words`; denoising modes: none / remove noise (default) / noise+background speech cancellation (+$0.005/min), `denoising_enhancement_level` default 0.8 [doc: build/handle-background-noise.md; backchannel page]. Background-speech cancellation is relevant for job-site noise. Responsiveness parameters page: [not found] (llms.txt lists none; a "Response Wait time" setting appears in the latency page).

**Latency (VENDOR-CLAIMED).** "as low as 600ms", measured from user stops speaking to agent starts responding; best-case platform number, not per-model [vendor-claimed: reliability/check-estimated-latency.md]. Dashboard shows per-agent estimated latency breakdown (TTS/LLM/ASR). Third-party-style comparisons on retellai.com are marketing [vendor-claimed].

**Models / BYO LLM.** Many LLMs (GPT 5.x, Claude 4.x/5, Gemini 3.x) with Standard/Fast tiers; speech-to-speech (GPT Realtime, Grok Voice, GPT-Live); TTS: Retell, Minimax, Fish, Cartesia, OpenAI, Inworld, ElevenLabs [pricing-page]. Custom LLM: Retell opens a WebSocket to your server per call with live transcript; you stream replies (`response_id`, `content_complete`, `agent_interrupt`, `no_interruption_allowed`, flags to end call, transfer, press digits); you own latency/uptime/reconnect. Playground cannot test custom-LLM agents, simulation/batch testing rejects them, agent transfer can't target them [doc: api-references/llm-websocket; integrate-llm/overview]. Retell itself recommends single-prompt or conversation flow agents over custom LLM [doc].

**Tools.** Custom functions: POST/GET/etc., timeout 1-600 s default 120, `max_retry` 0-5, result cap 15,000 chars; `X-Retell-Signature` HMAC-SHA256 of raw body verified with API key via SDK; optional IP allowlist; "payload args only" mode; Talk-While-Waiting / typing sound / background (async) execution [doc: custom-function]. If the user interrupts, the request still runs to completion [doc].

**Data.** Per-agent retention 1-730 days or forever (default forever); storage modes Everything / Everything except PII / Basic attributes only; deletion permanent [doc: accounts/data-retention]. SOC 2 Type 1 and 2, HIPAA with self-signed BAA, GDPR via AWS DPA; "we do not currently operate services within the European Union"; ZDR agreements with LLM/ASR/TTS subprocessors; "doesn't use your data to train models" for enterprise customers with an MSA (non-enterprise: [not found]) [doc: general/compliance]. Data residency: US only per docs [doc].

**Pricing** [pricing-page].
- $0 start, $10 free credits, 20 free concurrent calls (then $8/concurrency/mo). Voice infra $0.055/min; TTS $0.015 (Retell/Cartesia/OpenAI etc.) up to $0.04-0.10 (ElevenLabs); LLM examples: GPT 5.4 mini $0.024, Claude 4.5 Haiku $0.025, Gemini 3.0 Flash $0.016, GPT 4.1 $0.045; Claude 5 Sonnet $0.064. Retell's calculator default: $0.11/min (LLM 0.04 + infra 0.055 + TTS 0.015 + telephony 0.00 with custom telephony).
- Estimate: 0.055 + 0.025 (Haiku 4.5) + 0.015 + 0.015 (Retell-provided telephony) = **$0.110/min**; with BYO SIP trunk the 0.015 drops out but you pay carrier (~0.0085) so ~$0.104. Add denoise +0.005 = ~$0.11-0.115. Monthly: 1,200 min = ~$132; 7,200 min = ~$792. Charged for silence and hold; billing for the AI stops after transfer but telephony continues [pricing-page FAQ].
- Page lists inconsistent phone-number and verified-number fees (page flags itself; confirm before budgeting).

**Lock-in.** API (create/update agent, conversation flow, LLM); CLI `@retell-ai/retell-cli` (Node 22+) manages agents/numbers/KB, but pull/push-as-code workflow is [not found] (looked at docs.retellai.com/get-started/cli.md). Test cases export JSON from dashboard. Agent logic (single prompt or flow) lives in Retell's schema; more dashboard-centric than Vapi or ElevenLabs.

**Testing.** Playground (text chat), web call testing, LLM simulation testing and batch tests with pass-rate, API for test cases and batches (CI-able) [doc: test/*]. Not available for custom-LLM agents [doc].

**Weaknesses (docs).** Voicemail detection not for inbound; custom LLM loses simulation/testing and agent transfer; frequent model/endpoint deprecations; no EU region; charged for silence/hold; pricing page inconsistencies.

---

## 3. ElevenLabs Agents (ElevenAgents; formerly Conversational AI / Agents Platform)

**Status/rename.** Docs now live under `/docs/eleven-agents/` (earlier `/docs/agents-platform/`), product branded "ElevenAgents" on the overview and pricing pages [doc; pricing-page]. Explicit GA statement: [not found] (overview page). Realtime models "rolling out gradually" per workspace [doc: customization/realtime-models.md]. Gemini 2.5 Flash/Flash-Lite deprecated, removal Nov 30, 2026 [doc: customization/llm.md].

**Telephony.** Native Twilio import (purchased numbers inbound+outbound), SIP trunking (Twilio, Vonage, Sinch, Infobip, Telnyx, Exotel, Plivo, Bandwidth), TLS/SRTP, codecs G.722/PCMU/PCMA; inbound callers rejected at concurrency cap unless call queueing enabled; static IPs and regional endpoints (eu, in, sg) are Enterprise [doc: phone-numbers/sip-trunking.md]. Transfer-to-number: Twilio cold blind and warm conference (DTMF post-dial digits supported); SIP cold conference or REFER; warm = operator hears summary [doc: system-tools/transfer-to-number.md]. DTMF capture: out-of-band only (Twilio, SIP, Genesys), 50-char buffer, timeout default 2.0 s (0.5-10), `#` termination, optional redaction; web widget can't send DTMF [doc: customization/multimodal-input.md]. Play-keypad-tone tool exists [doc index]. Voicemail detection is an LLM-based system tool, described for outbound/batch; inbound not addressed [doc].

**Turn-taking.** `turn_timeout` (1-30 s), `turn_eagerness` (eager/normal/patient), `soft_timeout_config` (filler phrase, default disabled), interruptions via client event; noisy-environment detection is Enterprise only [doc: customization/conversation-flow]. Backchannel and VAD docs: [not found]. Turn-taking model is part of the stack but not specified [doc: overview].

**Latency (VENDOR-CLAIMED).** No numbers given; "low-latency" and Mini described as "Lowest latency and cost" [vendor-claimed: overview; realtime-models.md]. Docs advise measuring with your own prompts; reasoning effort adds delay [doc: customization/llm.md].

**Models / BYO LLM.** Large LLM list (Gemini, OpenAI, Anthropic, ElevenLabs-hosted open models) with third-party costs passed through at published rate, no markup (Vertex regional +10%); ElevenLabs Realtime v1 Mini/Max speech-to-speech [doc]. Custom LLM: OpenAI-compatible `/v1/chat/completions` or `/v1/responses` over SSE; ElevenLabs executes system tools (end call, transfer, etc.) the LLM requests; `elevenlabs_extra_body` for extra params; publicly reachable; how ElevenLabs authenticates to your server is [not found] on that page (credential stored as secret in dashboard); custom LLM cannot be combined with Realtime models; LLM cascading fallback exists [doc: customization/llm/custom-llm].

**Tools.** Webhook tools: headers/OAuth2/JWT/Basic/Bearer secrets; JSON or form body; results assigned to dynamic variables; prompt governs how results are spoken; tool-call sounds [doc: tools/webhook-tools.md]. Tool-webhook timeout and request signing: [not found] (searched webhook-tools page and search results; only Reception.ai product shows 5-120 s default 20 and that is a different product). Post-call webhooks are HMAC-signed (`ElevenLabs-Signature`, SDK `constructEvent`, timestamp validated), 200 required, auto-disable after 10+ consecutive failures [doc: workflows/post-call-webhooks.md].

**Data.** Retention and audio-saving configurable; "Maximum Privacy" = audio saving off + 0-day retention [doc: customization/privacy]; per-agent Zero Retention Mode (no recordings/PII transcripts; call data only via post-call webhooks; Realtime v1 Max only Realtime model supported) [doc: privacy/zrm.md]. HIPAA-eligible; BAA only for Enterprise tier [doc: legal/hipaa.md]. Residency: US/EU/India/Singapore for Realtime models; regional SIP endpoints Enterprise [doc]. SOC 2/GDPR attestations and training-on-customer-data: [not found] (looked at privacy, hipaa, zrm pages; elevenlabs.io trust pages not fetched).

**Pricing** [pricing-page].
- Speech Engine $0.08/min; Realtime v1 Mini/Max "$0.08+ LLM usage" (tokens: Mini $0.20 in / $6.00 out per 1M; Max $1.80 / $9.00). Burst above concurrency $0.16/min. Included-minutes tiers (15 to 12,375 min with 4 to 40 concurrency) are shown but plan prices and labels were not extracted: plan monthly prices [not found]. Free/pay-as-you-go tier exists; free agent minutes not listed.
- Estimate: 0.08 + 0.0085 Twilio inbound + LLM (assumed 0.02, custom-config with small Gemini/GPT mini model; token math not computed) = **~$0.11/min** at list; included minutes on paid plans would lower the effective rate. Monthly: 1,200 min = ~$130; 7,200 min = ~$780 (before plan fees).

**Lock-in.** CLI: `agents init/add/push/pull`, `tools`, `tests`, dry-run, GitHub Actions example; `agents.json`/`tools.json`/`tests.json` registries; "Workflows as code"; agent versioning [doc: operate/cli.md; llms.txt index]. Strong as-code story.

**Testing.** Simulation tests (AI user, max turns 1-50), Next-Reply and Tool-Call tests, tool mocking in simulations, probabilistic repeat runs (2-20), CLI `elevenlabs agents test`, API simulate-conversation (text, no telephony implied) [doc: customization/agent-testing.md; llms.txt index].

**Weaknesses (docs).** Realtime + custom LLM incompatible; Realtime Mini unavailable under ZRM/HIPAA; BAA/static IP/noisy detection/redaction Enterprise-only; tool webhook signing/timeout undocumented where I looked; voicemail tool outbound-oriented; mocks don't cover system tools.

---

## 4. Bland AI (brief)

**Status.** Production, self-serve plans; very Twilio-centric. Changelog active (e.g., March 23, 2026) [doc].
**Telephony.** Inbound numbers, BYO Twilio/SIP, SIP transfers, warm transfer, active-call transfer API; BYOT customers pay no transfer fees [doc: llms.txt index; pricing-page FAQ]. DTMF: `ignore_button_press` flag exists; caller-DTMF capture details [not found]. Voicemail via call recipes [doc index].
**Turn-taking.** `interruptibility` 0-4 (default 2); no configurable endpointing; "adaptive resumption" rolling out, up to ~2.5 s wait; short acknowledgements don't interrupt [doc: tutorials/agent-speech.md].
**Latency.** Not found [doc: agent-speech page "not covered"].
**Models/BYO LLM.** Rate includes LLM, STT, TTS "no token charges" [pricing-page]; selectable models and custom LLM endpoint: [not found] (llms.txt lists no custom-LLM page). Conversation control = Bland pathways/prompt; weaker fit for server-owned control.
**Tools/webhooks.** Custom API tools, pathway webhook nodes; post-call webhooks HMAC-SHA256 via `X-Webhook-Signature` (no timestamp/replay protection documented) [doc: tutorials/webhook-signing.md].
**Data.** Retention: [not found]. HIPAA with BAA (Enterprise only), data residency and SSO Enterprise only; llms.txt intro mentions SOC 2 Type II, HIPAA, GDPR, PCI [pricing-page; doc].
**Pricing** [pricing-page]. Start $0.14/min talk, $0.05/min transfer, $0 platform fee, 10 concurrent, 100 calls/day cap; Build $0.12/min + $299/mo, 50 concurrent. Telephony billed separately. Estimate: Start 0.14 + ~0.0085 telephony = ~$0.15/min: 1,200 min = ~$178; 7,200 min = ~$1,070 (Start's 100 calls/day cap is enough for 60/day). Build: 0.12+0.0085 = 0.1285 x 7,200 + 299 = ~$1,224.
**Lock-in/testing.** Pathways in Bland's builder; Testbed re-runs a single turn only; Evaluations and Scenarios/simulation sets exist; Environments for promotion [doc].

---

## 5. Twilio ConversationRelay (brief)

**Status.** GA (announced May 14, 2025; HIPAA-eligible announced Mar 21, 2025; public beta Nov 2024 per third party) [doc: Twilio changelog via search; secondary summary]. Not an "agent platform": Twilio does telephony + STT + TTS and streams text to your WebSocket; your server runs the LLM, tools and all dialogue logic.
**Telephony.** Native Twilio numbers; transfer via `end` message with `handoffData` then your action URL returns TwiML `<Dial>` (cold; warm requires your own TwiML/conference logic) [doc: websocket-messages]. DTMF: `dtmfDetection` (default false) sends keypresses over WebSocket; `sendDigits` message sends tones [doc]. Voicemail: not part of ConversationRelay; use TwiML/AMD (outside scope) [inference].
**Turn-taking.** `interruptible` (any/speech/dtmf/none), `interruptSensitivity` (default high), `speechTimeout` auto, `eotThreshold` 0.8, `ignoreBackchannel`, `preemptible`, `partialPrompts`, `hints`; server receives `interrupt` event with text spoken before cutoff [doc: twiml/connect/conversationrelay].
**STT/TTS.** STT: Deepgram (default; nova-3-general) or Google; TTS: ElevenLabs (default), Google, Amazon Polly [doc].
**Latency.** Not found (no figures on fetched pages).
**Security.** `X-Twilio-Signature` sent on WebSocket handshake; validate with auth token [doc: onboarding]. Webhook/tool signing for your own backend is entirely yours.
**Data.** Base models not trained on customer data per AI Nutrition Facts labels; ElevenLabs TwiML logs reviewable up to 30 days [doc: voice/conversationrelay]. Residency/regions: [not found] (onboarding page "Not stated"). Requires accepting Twilio's AI/ML addendum in console [doc].
**Pricing** [pricing-page]. ConversationRelay $0.07/min (includes STT/TTS per Twilio billing example, "starts at"), plus US local inbound $0.0085/min and $1.15/mo per number (toll-free $0.022/min, $2.15/mo). Your LLM cost and hosting are extra. Estimate: 0.07 + 0.0085 + 0.02 (assumed LLM) = **~$0.0985/min**; 1,200 min = ~$118 + $1.15; 7,200 min = ~$709. Cheapest list price but you build and run orchestration.
**Lock-in.** Lowest; all logic in your code. **Testing.** Your WebSocket server can be tested locally with a fake client sending `setup`/`prompt` JSON [inference]; no Twilio-hosted simulator found [not found].

---

## Comparison table

| | Vapi | Retell | ElevenLabs Agents | Bland | Twilio CR |
|---|---|---|---|---|---|
| Role | Orchestration platform | Orchestration platform | Platform (own TTS/ASR/turn model) | Platform | STT/TTS relay, you own the brain |
| BYO LLM, we control replies | Yes, OpenAI-compatible HTTPS | Yes, WebSocket (loses sim tests, transfer-to) | Yes, OpenAI-compatible SSE (not with Realtime) | Not found | Yes, by design |
| Inbound BYO number/SIP | Twilio, Telnyx, SIP, Vapi numbers | Retell nums, SIP trunk | Twilio native, SIP trunk | Twilio/SIP | Twilio only |
| Cold/warm transfer | Both (warm partly Twilio-only/experimental) | Cold, warm, agentic warm | Cold/warm, Twilio+SIP variants | Yes | Via TwiML after `end` |
| Caller DTMF capture | Yes (Twilio/Vapi SIP only) | Yes | Yes (Twilio/SIP/Genesys) | Unclear | Yes |
| Voicemail detect (inbound) | Outbound-focused | Not for inbound | Outbound-focused | Not found | n/a |
| Latency claim (vendor) | <500-600 ms | ~600 ms best case | none numeric | not found | not found |
| Webhook signing | HMAC credential (docs inconsistent) | HMAC-SHA256 header | Post-call HMAC; tool signing not found | HMAC, no timestamp | Twilio signature on WS |
| ZDR / HIPAA | ZDR yes; HIPAA $2,000/mo | ZDR at subprocessors; HIPAA BAA | ZRM; BAA Enterprise | BAA Enterprise | HIPAA-eligible with BAA |
| EU residency | EU only Premier | None | Realtime in EU; SIP regional Enterprise | Enterprise | not found |
| Platform fee | $0.05/min + $29 Core opt. | $0.055/min infra | $0.08/min | $0.12-0.14/min all-in | $0.07/min |
| Est. all-in/min | ~$0.11 | ~$0.11 | ~$0.11 (before plan) | ~$0.15 | ~$0.10 |
| Est. $/mo @1,200 / 7,200 min | ~$134 / ~$808 | ~$132 / ~$792 | ~$130 / ~$780 | ~$178 / ~$1,070 | ~$119 / ~$709 |
| As-code/CLI | gitops repo + CLI | API; CLI limited | CLI push/pull + tests | API | all yours |
| Sim without telephony | Simulations, web call | Text sim + batch (not custom LLM) | Simulation tests via CLI/API | Evaluations; Testbed single turn | DIY |

All $/min estimates are my arithmetic from list prices plus an assumed ~$0.02-0.025 LLM/min and ~$0.0085 inbound telephony; they exclude taxes, concurrency add-ons, and vendor plan fees not extracted.

---

## Key facts for the decision

1. If server-side control and deterministic validation matter most, all of Vapi, Retell, ElevenLabs offer a custom-LLM endpoint, but each costs something: Retell loses simulation testing, ElevenLabs loses Realtime models, and in every case the vendor still owns audio and turn-taking. Twilio ConversationRelay gives the most control and lowest lock-in at roughly the same all-in price, but you build everything above STT/TTS.
2. At 10-60 calls/day, per-minute cost converges (~$0.10-0.15) across vendors; the differentiators are data posture (ZDR, BAA price: Vapi $2,000/mo vs Enterprise-only on ElevenLabs/Bland), EU residency (none at Retell), inbound voicemail (not provided by Retell/ElevenLabs docs for inbound) and as-code export (Vapi, ElevenLabs strongest).
3. Deprecation churn is highest at Retell (many dated migrations through Feb 2027) and Vapi (Workflows retired Aug 2026); ElevenLabs is deprecating LLM models Nov 30, 2026.

## Not verified

Measured latency (all numbers are vendor claims); ElevenLabs plan prices, tool-webhook signing/timeouts, SOC 2/training policy; Vapi training-on-data policy and recording-retention durations; Retell responsiveness params and CLI as-code workflow; Bland custom LLM, retention, latency, DTMF capture; Twilio CR latency, regions; status-page incident histories for all vendors (JS-rendered, not fetched); jurisdiction-specific rules (call-recording consent, Canada/Quebec Law 25, TCPA) not researched.

---

## Sources (all fetched 2026-11-12)

- https://vapi.ai/pricing
- https://vapi.ai
- https://docs.vapi.ai/quickstart/introduction
- https://docs.vapi.ai/call-forwarding
- https://docs.vapi.ai/customization/custom-llm/using-your-server
- https://docs.vapi.ai/server-url/events
- https://docs.vapi.ai/server-url/server-authentication (via search snippet)
- https://docs.vapi.ai/customization/voice-pipeline-configuration (via search snippet)
- https://docs.vapi.ai/documentation/assistants/conversation-behavior/keypad-input-settings (via search snippet)
- https://docs.vapi.ai/tools/api-request/reliability (via search snippet)
- https://docs.vapi.ai/security-and-privacy/hipaa
- https://docs.vapi.ai/security-and-privacy/zero-data-retention
- https://docs.vapi.ai/security-and-privacy/data-flow
- https://docs.vapi.ai/faq (via search snippet)
- https://docs.vapi.ai/workflows/legacy-migration (via search snippet)
- https://docs.vapi.ai/test/voice-testing, /observability/simulations-overview, /calls/voicemail-detection (via search snippet)
- https://www.retellai.com/pricing
- https://docs.retellai.com/general/introduction
- https://docs.retellai.com/general/compliance
- https://docs.retellai.com/accounts/data-retention
- https://docs.retellai.com/build/single-multi-prompt/custom-function
- https://docs.retellai.com/api-references/llm-websocket
- https://docs.retellai.com/integrate-llm/overview
- https://docs.retellai.com/deprecation-notice/overview
- https://docs.retellai.com/build/single-multi-prompt/transfer-call.md
- https://docs.retellai.com/build/user-dtmf.md
- https://docs.retellai.com/build/handle-voicemail.md
- https://docs.retellai.com/build/handle-background-noise.md
- https://docs.retellai.com/reliability/check-estimated-latency.md
- https://docs.retellai.com/get-started/cli.md
- https://docs.retellai.com/llms.txt and the backchannel page (build/interaction-configuration)
- https://docs.retellai.com/test/* (via search snippet)
- https://elevenlabs.io/pricing/api
- https://elevenlabs.io/docs/agents-platform/overview
- https://elevenlabs.io/docs/eleven-agents/llms.txt (index)
- https://elevenlabs.io/docs/agents-platform/customization/llm/custom-llm
- https://elevenlabs.io/docs/agents-platform/customization/conversation-flow
- https://elevenlabs.io/docs/agents-platform/customization/privacy
- https://elevenlabs.io/docs/eleven-agents/customization/tools/system-tools/transfer-to-number.md
- https://elevenlabs.io/docs/eleven-agents/customization/tools/webhook-tools.md
- https://elevenlabs.io/docs/eleven-agents/customization/privacy/zrm.md
- https://elevenlabs.io/docs/eleven-agents/legal/hipaa.md
- https://elevenlabs.io/docs/eleven-agents/customization/llm.md
- https://elevenlabs.io/docs/eleven-agents/operate/cli.md
- https://elevenlabs.io/docs/eleven-agents/workflows/post-call-webhooks.md
- https://elevenlabs.io/docs/eleven-agents/customization/realtime-models.md
- https://elevenlabs.io/docs/eleven-agents/customization/tools/system-tools/voicemail-detection.md
- https://elevenlabs.io/docs/eleven-agents/customization/multimodal-input.md
- https://elevenlabs.io/docs/eleven-agents/customization/agent-testing.md
- https://elevenlabs.io/docs/eleven-agents/phone-numbers/sip-trunking.md
- https://elevenlabs.io/docs/agents-platform/phone-numbers/twilio-integration/native-integration
- https://www.bland.ai/pricing
- https://docs.bland.ai/welcome-to-bland, /llms.txt, /tutorials/webhook-signing.md, /agents/testbed.md, /tutorials/agent-speech.md
- https://www.twilio.com/en-us/voice/pricing/us
- https://www.twilio.com/docs/voice/conversationrelay
- https://www.twilio.com/docs/voice/twiml/connect/conversationrelay
- https://www.twilio.com/docs/voice/conversationrelay/websocket-messages
- https://www.twilio.com/docs/voice/conversationrelay/onboarding
- https://www.twilio.com/en-us/changelog/conversationrelay-is-now-available-in-ga and /conversationrelay-is-now-hipaa-eligible (via search result titles only; GA/HIPAA dates from search summary)
