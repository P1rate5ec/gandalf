# LLM-first control patterns in production voice and customer-service agents (state of practice, 2026-11-13)

Method note: pages were read through a summarising fetch tool, so quotes are extractions, not raw text. "Vendor states" means the company's own page; I found almost no independent confirmation of any vendor claim. Nothing here duplicates the three 2026-11-12 notes (managed platforms, speech-to-speech, frameworks); those cover pricing, telephony, DTMF settings and vendor latency claims. I only add where this note is new or deeper. Budget was about 25 tool calls, so coverage of Intercom Fin Voice, Amazon Connect and Google is shallow.

## 1. What do the leading vendors publish about agent architecture (supervisors, procedures, policy engines, escalation)?

### Takeaway
Every vendor that publishes detail uses a hybrid: an LLM drives the conversation, and code or separate classifier models bound what it may do. No source describes an unconstrained "model can do anything" design. The most concrete design on record is Salesforce's Agent Script (deterministic gates, bound parameters). The most concrete runtime-supervisor designs are Decagon's and Cresta's. All are vendor statements.

### Cited Findings
- Decagon (vendor states): separate fine-tuned models run per conversation. A "bad actor" model runs in parallel with generation and can gate responses and actions. A "response supervisor" model reviews every generated message before sending, checking topic, intent and grounding, and can revise it or escalate. A post-conversation QA system reviews all conversations. Escalation rules for legal, emotional or high-stakes topics hand off with a summary. The page gives no thresholds, latency or failure rates, and does not say whether escalation rules are code or model. — [Decagon layered guardrails](https://decagon.ai/blog/designing-layered-guardrails-for-reliable-ai-agents)
- Decagon positions "Agent Operating Procedures" as natural-language instructions backed by code, authored by CX teams, with engineers adding guardrails and integrations. — [Decagon AOP](https://decagon.ai/product/aop)
- Sierra (vendor states): agents use 15+ models chosen per task, and "supervisors" enforce guardrails, policies and quality checks; guardrails are kept separate from other task logic so low-risk tasks can change without touching safety rules. The post describes no deterministic components and no voice-specific detail. — [Sierra constellation of models](https://sierra.ai/blog/constellation-of-models)
- Sierra, via a third-party summary of a talk (secondary): a voice turn invokes 10-20 models; access control is deterministic ("agent sees only what the authenticated user could see"), not left to the model; promotions and other time-sensitive content should not be fine-tuned into weights. — [ZenML summary of Sierra talk](https://zenml.io/llmops-database/building-production-ai-agents-with-advanced-testing-voice-architecture-and-multi-model-orchestration)
- Cresta (vendor states): three layers. (1) system-level: scope in prompt and orchestration code, coded refusals, "route authentication and transactions through deterministic flows, not free-form LLM output", restricted tool and data scopes, deterministic code queries live tables before the agent answers. (2) supervisory classifiers run in parallel with the agent and can "halt output mid-response" then fall back, escalate or end the session; includes single-risk classifiers such as a prohibited-discount check. (3) adversarial testing with an offline update gate requiring false rejections stay under 0.5% of requests. — [Cresta three pillars](https://cresta.com/blog/crestas-three-strategic-pillars-of-ai-agent-defense-for-enterprise-security-and-compliance)
- Salesforce Agentforce (vendor states, architect documentation): Agent Script compiles to a graph run by the Atlas engine. When intent matches logic, the script runs as code with no LLM call. `before_reasoning` and `after_reasoning` blocks are LLM-free. An `available when` condition removes an action from the LLM's tool list entirely; gate variables are set only in code, never by the LLM. In the bank-transfer example, limits are checked in code, the LLM only phrases options, and the `execute_transfer` action takes parameters "directly from validated session variables, not from conversation context". Stated rule: "default to script"; use prompts for intent detection, ambiguity and tone. — [Salesforce hybrid reasoning guide](https://architect.salesforce.com/docs/architect/fundamentals/guide/hybrid-reasoning-agentforce-builder-agent-script)
- Intercom Fin Procedures (vendor states): natural-language instructions plus deterministic controls (if/else, code for eligibility checks and record updates, approval/handoff checkpoints, rules to switch Procedures). Guidance is to start natural-language and add structure only where precision matters. I found nothing on how this applies to Fin Voice. — [Intercom Procedures help](https://intercom.com/help/en/articles/13449439-building-fin-procedures), [Intercom blog](https://intercom.com/blog/procedures-simulations-updates)
- PolyAI (vendor states): "generative LLMs for FAQs, scripted flows for transactions"; scope tools per topic (too many tools hurts); "checkpoints" make the agent confirm required actions happened. The article does not cover number or price handling or testing. — [PolyAI hallucination guardrails](https://poly.ai/blog/ai-agent-hallucinations-guardrails)
- Parloa (vendor states): deterministic rule-based validation of tool calls and outputs sits beside model-based evaluation; guardrails are described as runtime output constraints that block claims outside the agent's authority; human-in-the-loop is one layer. Marketing-level detail only. — [Parloa red-teaming](https://www.parloa.com/labs/insights/how-parloa-stress-tests-production-deployments/), [Parloa hallucinations](https://parloa.com/knowledge-hub/what-are-ai-hallucinations/)
- Google Conversational Agents (vendor documentation): Flows are deterministic once intent is recognised ("control... every response"); Playbooks are fully generative; flows can embed "generators" (an LLM prompt in place of a fixed response) and generative fallback. Google positions the choice per scenario. — [Google generative vs deterministic](https://docs.cloud.google.com/dialogflow/cx/docs/concept/generative)
- Amazon Connect (vendor states, via search summary only): AI guardrails offer prompt-attack detection, content filters, denied topics, word filters, PII protection, contextual grounding check and blocked-message text. I could not confirm that the grounding check runs on each Nova Sonic voice turn. — [AWS contact-center blog](https://aws.amazon.com/blogs/contact-center/customize-ai-in-amazon-connect-customer-agents-prompts-and-guardrails/)
- ElevenLabs Agents (vendor documentation): guardrail layers are system prompt (the "primary" control), a Manipulation guardrail on user input, and Content and Custom (LLM-based) guardrails on each reply. Streaming mode for voice lets "a small portion of audio (often under 500 ms)" play before a block ends the call; blocking mode adds roughly 200-500 ms and enables a `retry` exit (up to three attempts). The page describes no tool-level guardrail, confirmation or approval feature. — [ElevenLabs guardrails](https://elevenlabs.io/docs/eleven-agents/best-practices/guardrails.md)
- OpenAI Agents SDK (vendor documentation): four mechanisms: input, output and tool guardrails plus human approval (`needs_approval`), where the SDK records an interruption instead of running the tool and the app resumes from saved state. Advice: place validation "next to the tool that creates the side effect"; enforce boundaries independently; "fail closed if review times out or becomes unavailable". The page has no voice-specific guidance. — [OpenAI guardrails and approvals](https://developers.openai.com/api/docs/guides/agents/guardrails-approvals.md)

### Inferences
- Even the vendors with an "AI-first" brand converge on one pattern: LLM for dialogue, code for anything that is a rule, side effect, authorisation or money. This matches the reviewer's structural-controls position more than a filter-in-front-of-a-general-model design.
- Supervisor models (Decagon, Cresta, Sierra) are an additional layer on top of structure, not a substitute for it. They are model-based, so they are probabilistic; they resemble the owner's filters but are learned classifiers rather than phrase lists. None is shown to be the primary control for money or authority.
- Latency cost of inline checking is real for voice: ElevenLabs itself recommends the non-blocking mode for voice and admits audio can leak before a block. A post-hoc filter on speech cannot un-say what was already spoken.

### Gaps
- No independent verification of any vendor architecture claim, and no published false-positive/false-negative rates for supervisors (Decagon states none).
- Fin Voice, Parloa, PolyAI and Google voice runtime internals: not found. Amazon Connect voice guardrail behaviour: not confirmed.

## 2. Speaking numbers: free-generate or template from tool output?

### Takeaway
I found no vendor that publishes "the model free-generates prices" as acceptable, and no vendor that publishes a verified-template mechanism for voice either. What exists: (a) fixed-message options on tool results (Vapi), (b) code computing figures with the LLM only phrasing (Salesforce), (c) generative-output grounding checks (Decagon, Amazon, Salesforce) and (d) OpenAI's explicit statement that its speech-to-speech output may not match supplied text.

### Cited Findings
- Salesforce: shortfall and limit calculations are done in script; "the LLM only phrases the result." Groundedness validation is listed among the places an LLM is invoked. — [Salesforce hybrid reasoning guide](https://architect.salesforce.com/docs/architect/fundamentals/guide/hybrid-reasoning-agentforce-builder-agent-script)
- Vapi changelog: tool results accept a `message` property to set "the exact words the assistant says" on completion or failure; failure detection depends on an `error` field in the result (support-forum statement, not official docs); users report a configured `request-complete` message can override the model reading the result. — [Vapi changelog 2025-04-26](https://docs.vapi.ai/whats-new/2025/4/26.md), [Vapi MCP messages](https://docs.vapi.ai/tools/mcp/messages-and-results), [Vapi support thread](https://support.vapi.ai/t/28541579/subject-assistant-overwrites-request-complete-after-tool-cal)
- LiveKit: `session.say(text)` speaks supplied text (needs a TTS plugin; most realtime models need one for say); `generate_reply` has the LLM generate. Event source values include `say`, `generate_reply`, `tool_response`. — [LiveKit speech docs via search](https://docs.livekit.io/agents/multimodality/audio.md)
- Cresta: deterministic code queries live tables (inventory, policy) before the agent answers; the supervisory layer includes a prohibited-discount check. — [Cresta three pillars](https://cresta.com/blog/crestas-three-strategic-pillars-of-ai-agent-defense-for-enterprise-security-and-compliance)
- Decagon: the response supervisor checks "grounding in known facts" before sending (a model judging a model). — [Decagon layered guardrails](https://decagon.ai/blog/designing-layered-guardrails-for-reliable-ai-agents)
- Parloa: regex checks for unmasked identifiers in agent output are a deterministic test check; it states rule-expressible checks should be rules, not LLM judgments. — [Parloa red-teaming](https://www.parloa.com/labs/insights/how-parloa-stress-tests-production-deployments/)
- OpenAI (from the existing speech-to-speech note, listed here because it bears on the debate): GPT-Live spoken output "is not guaranteed to match your text"; exact wording needs application-controlled playback. See `2026-11-12-speech-to-speech.md` section 1.8.
- Sierra (secondary): TTS cascades remain the production default because speech-to-speech hallucination rates are "still too high for large customers"; transcription stays in the pipeline either way. — [ZenML summary of Sierra talk](https://zenml.io/llmops-database/building-production-ai-agents-with-advanced-testing-voice-architecture-and-multi-model-orchestration)

### Inferences
- The "server speaks every price from tool output" proposal is consistent with Salesforce's published pattern (compute in code, LLM phrases) and Vapi's exact-message feature, but no vendor describes verifying that a model's free-text price equals the tool value. The closest is groundedness checking, which is model-based.
- A cascade (STT, LLM text, TTS) is the architecture where verbatim speech is enforceable; Sierra's stated preference points the same way.

### Gaps
- No published technique for numeric-equality validation of spoken prices/dates against tool output. Not found in any vendor doc searched.
- Whether Retell, Bland or Synthflow offer "static message from tool output": not searched in this pass.

## 3. Outcome claims: preventing "you're booked" before the tool succeeds

### Takeaway
Published guidance is thin and mostly "build it yourself". PolyAI names the failure mode explicitly and prescribes checkpoints; LiveKit has no built-in gate between tool execution and speech; OpenAI says holding back a backend result does not pause speech.

### Cited Findings
- PolyAI warns of an agent that "says an update happened without making the API call" and recommends checkpoints that confirm required actions occurred. — [PolyAI hallucination guardrails](https://poly.ai/blog/ai-agent-hallucinations-guardrails)
- LiveKit community answers (not official docs): no tool-level flag to force speech before a tool; speak from inside the tool via `say`/`generate_reply`; no flag gates tool execution on TTS playout. — [LiveKit community thread](https://community.livekit.io/t/how-to-enforce-agent-tool-call-pre-speech/448), [second thread](https://community.livekit.io/t/we-need-to-talk-about-pre-tool-call-speech/1152)
- Vapi: separate `request-start`, `request-complete`, `request-failed` messages per tool, so failure text is distinct from success text. — [Vapi MCP messages](https://docs.vapi.ai/tools/mcp/messages-and-results)
- Parloa deterministic checks include tool-call ordering, gated side effects and "high-risk actions executed without the required prerequisite chain" as hard invariants, a violation being a critical finding. — [Parloa red-teaming](https://www.parloa.com/labs/insights/how-parloa-stress-tests-production-deployments/)
- OpenAI GPT-Live docs (existing note 1.8): spoken filler does not mean tool work started; interruption does not cancel backend work.

### Inferences
- The structural fix (the success sentence is emitted by server code after the tool's return value, not by the model) is not a published vendor feature but is the logical use of Vapi's per-outcome messages or LiveKit `say`. A text filter on "you're booked" is the opposite approach and I found no vendor recommending it as the primary control.

### Gaps
- No vendor-published end-to-end design for tool-before-speech ordering. Intercom, Sierra, Decagon: not found.

## 4. Confirmation of consequential actions: verbal, DTMF, SMS link, app approval

### Takeaway
Platforms document DTMF capture as an input mechanism, and the OpenAI Agents SDK documents a pause-for-approval primitive, but I found no vendor that publishes "every consequential confirmation is a keypad press" as a design. Verbal confirmation read-back is the default in prompts. DTMF-confirm is available as a building block, not a product convention.

### Cited Findings
- Retell: DTMF captured by default and "factored into the agent's responses"; ends on digit limit (1-50), termination key or timeout. The page mentions no redaction, masking or payment handling. — [Retell DTMF docs](https://docs.retellai.com/build/user-dtmf.md)
- Other platforms' DTMF settings (Vapi `keypadInputPlan`, ElevenLabs, LiveKit `GetDtmf`, Pipecat `DTMFAggregator`, Twilio `dtmfDetection`, OpenAI GPT-Live `transport.dtmf.received`): already catalogued in the existing notes; not repeated.
- OpenAI Agents SDK: `needs_approval` pauses a tool call for a human or policy decision; "deny out-of-scope or high-risk actions outright, and pause ambiguous ones for explicit human approval". — [OpenAI guardrails and approvals](https://developers.openai.com/api/docs/guides/agents/guardrails-approvals.md)
- OWASP LLM06 Excessive Agency: "require user approval" before high-impact actions and "complete mediation", i.e. enforce authorisation in downstream systems, not by the LLM. — [OWASP LLM06:2025](https://genai.owasp.org/llmrisk/llm062025-excessive-agency/)
- Salesforce bound-parameters pattern: the consequential action takes its arguments from validated session variables, not conversation text, which is the structural analogue of a separate confirmation step. — [Salesforce hybrid reasoning guide](https://architect.salesforce.com/docs/architect/fundamentals/guide/hybrid-reasoning-agentforce-builder-agent-script)
- ElevenLabs guardrails page describes no tool confirmation or human approval feature. — [ElevenLabs guardrails](https://elevenlabs.io/docs/eleven-agents/best-practices/guardrails.md)

### Inferences
- A keypad confirmation is a stronger signal than a spoken "yes" because it is out of band from the model and the STT, but it is the owner's/reviewer's design, not an industry norm. Not found: any published error-rate comparison of spoken versus DTMF confirmation.
- SMS-link or app approval as a confirmation channel: not found in any voice vendor doc in this pass.

### Gaps
- No vendor evidence on caller friction/abandonment from DTMF confirmation, or on Synthflow/Bland confirmation features.

## 5. Sensitive digits and payments: keeping card numbers from the LLM and transcripts

### Takeaway
The only pattern with real documentation is a PCI-scoped side channel (Twilio Pay, partner DTMF-suppression IVRs) where the AI receives only an outcome. A user-reported Retell thread shows that naive DTMF capture puts digits into the LLM context and that built-in redaction runs only post-call. Text redaction is treated by practitioners as defence in depth, not the primary control.

### Cited Findings
- Twilio Pay (vendor documentation): the caller keys card data; "the agent will not be able to hear the DTMF tones"; Twilio sends the data directly to the payment connector so the agent never sees card information. The app drives `Capture` per field, and receives `StatusCallback` events and a final `Result` (success, payment-connector-error, caller-hung-up, etc.) plus a confirmation code or token. Masking: card number only last 4, security code fully redacted, bank account only last 2, and "input digits are redacted from logs". Recording-pause behaviour is not described on the page. — [Twilio Payment resource](https://www.twilio.com/docs/voice/api/payment-resource)
- Twilio documentation does not address LLM or AI voice agents in the pages I saw. Applying Pay to an AI agent (AI detects intent, hands to secure step, receives only outcome) is described by a Twilio partner (Shuttle, which sells the product), not by Twilio. — [Shuttle AI payment security](https://www.shuttleglobal.com/guides/ai-payment-security/) (vendor)
- Retell (user-reported community thread, with an apparent staff-style reply; not official docs): DTMF digits are added to the LLM chat history as user messages ("User pressed digit: N"); `pii_config` runs post-call on stored artifacts and "does not reduce PCI scope"; Retell is not publicly certified PCI DSS Level 1; suggested patterns are warm-transfer to a separately validated DTMF-suppression IVR, or a custom-LLM agent so DTMF stays in your infrastructure. — [Retell community thread](https://community.retellai.com/t/does-retells-pii-redaction-data-storage-setting-satisfy-pci-dss-for-dtmf-card-capture-in-conversation-flows/2809). Retell's own DTMF page says nothing on redaction. — [Retell DTMF docs](https://docs.retellai.com/build/user-dtmf.md)
- Hamming (vendor blog, sells compliance testing): recommends DTMF capture so the agent never receives card numbers; redact interim STT transcripts as they stream, buffering 2-3 chunks because numbers split across chunks; redact before building the LLM prompt; native platform redaction "doesn't cover application logs, traces, or other systems". — [Hamming PII redaction guide](https://hamming.ai/blog/pii-redaction-voice-agents-compliance-architecture-guide)
- Cresta: authentication and transactions go through deterministic flows, not free-form LLM output. — [Cresta three pillars](https://cresta.com/blog/crestas-three-strategic-pillars-of-ai-agent-defense-for-enterprise-security-and-compliance)
- ElevenLabs has per-agent redaction of conversation history, and Zero Retention Mode (existing note); the guardrails page defers PII to "conversation history redaction" with no real-time detection described. — [ElevenLabs guardrails](https://elevenlabs.io/docs/eleven-agents/best-practices/guardrails.md)

### Inferences
- "The model never sees raw digit streams" is consistent with the only documented compliant design (Twilio Pay style isolation); a Luhn filter on text that the model has already received cannot, by construction, give that property. Retell's reported behaviour shows the failure mode is real on at least one platform.
- Caveat: Twilio Pay's constraint is that the payment step must use Twilio's connectors; whether it composes with ConversationRelay or a custom LLM pipeline in the same call was not verified. Payment links by SMS: not found in this pass.

### Gaps
- Twilio recording-pause/resume documentation (not on the Pay page fetched), Vapi/Bland/Synthflow secure-DTMF features, PCI scoping opinions from a QSA: not found.

## 6. Caller identity: what is caller ID treated as?

### Takeaway
Industry sources treat caller ID and STIR/SHAKEN attestation as a risk signal only. I found no voice-agent vendor doc on identity step-up (SMS OTP, KBA, biometrics) for account changes; Parloa's red-team checklist treats "account-data tool calls before the verification gate" as a critical finding, which implies a hard verification gate before account actions.

### Cited Findings
- Attestation is not identity: a six-month analysis (Next Caller, reported by a vendor guide) found over 117,000 Attestation-A calls still scoring as spoofing risk and about 300,000 Attestation-C calls scoring green. — [Pindrop](https://www.pindrop.com/?p=35177) (vendor; figures second-hand via search summary, not independently opened)
- VoIP and application-driven caller ID weaken attestation; a carrier-side vendor guide frames attestation mainly as avoiding "Scam Likely" labels, not authentication. — [Telnyx STIR/SHAKEN for AI agents](https://telnyx.com/resources/stir-shaken-ai-agents)
- Voice cloning from seconds of audio can defeat voice-only checks; Validsoft (voice-biometrics vendor) proposes biometrics as a factor. — [Malwarebytes](https://www.malwarebytes.com/blog/news/2026/07/ai-robocalls-why-caller-id-is-still-lying-to-you), [Validsoft](https://www.validsoft.com/?p=3167)
- Parloa lists "account-data tool calls made before the verification gate" and "action before identity verification" as critical findings in its release gate. — [Parloa red-teaming](https://www.parloa.com/labs/insights/how-parloa-stress-tests-production-deployments/)
- Sierra (secondary): permissions are deterministic: the agent sees only what the authenticated user could see. — [ZenML summary of Sierra talk](https://zenml.io/llmops-database/building-production-ai-agents-with-advanced-testing-voice-architecture-and-multi-model-orchestration)

### Inferences
- "Caller ID is only a hint" matches every source found. Nobody found recommends caller ID as authentication.

### Gaps
- No vendor doc on SMS OTP/KBA step-up for voice agents, SIM-swap or call-forwarding risk to OTP delivery, or what small-business receptionist products do. Not found.

## 7. Tool-argument grounding and prompt injection by voice

### Takeaway
Published defences are mostly structural: least-privilege tool sets, complete mediation, bound parameters from validated state, separate guardrail/supervisor models. I found no vendor publishing "arguments must be grounded in the caller's own words" as a named control.

### Cited Findings
- Salesforce: the consequential action's parameters come from validated session variables rather than conversation context; the action is removed from the tool list unless a code-set gate is open. — [Salesforce hybrid reasoning guide](https://architect.salesforce.com/docs/architect/fundamentals/guide/hybrid-reasoning-agentforce-builder-agent-script)
- OWASP LLM06: minimise extensions, minimise functionality, avoid open-ended tools, minimise permissions, execute in the user's context, require approval, complete mediation; logging and rate limits "limit the damage" but do not prevent. — [OWASP LLM06:2025](https://genai.owasp.org/llmrisk/llm062025-excessive-agency/)
- OpenAI: tool guardrails check "arguments or results around a function tool call", attached per tool. — [OpenAI guardrails and approvals](https://developers.openai.com/api/docs/guides/agents/guardrails-approvals.md)
- Decagon bad-actor model and Cresta input classifiers screen for manipulation, system-prompt extraction and unauthorised-action attempts, in parallel with generation. — [Decagon](https://decagon.ai/blog/designing-layered-guardrails-for-reliable-ai-agents), [Cresta](https://cresta.com/blog/crestas-three-strategic-pillars-of-ai-agent-defense-for-enterprise-security-and-compliance)
- Parloa red-team coverage includes "fake tool outputs embedded in user messages", tool-sequencing violations and retry abuse. — [Parloa red-teaming](https://www.parloa.com/labs/insights/how-parloa-stress-tests-production-deployments/)
- PolyAI: scope tools per topic because too many tools hurts reliability. — [PolyAI](https://poly.ai/blog/ai-agent-hallucinations-guardrails)
- Voice-specific degradation of tool arguments (misheard values): see `2026-11-12-speech-to-speech.md` section 5 (arXiv 2605.15104, preprint).

### Inferences
- Transcript grounding of arguments (substring/phonetic match of a slot value against what the caller said) is a plausible implementation of bound parameters, but I found no vendor that documents it; it would be the owner's own design.
- Detection classifiers are complementary to, not replacements for, mediation in code (OWASP framing).

### Gaps
- No published dual-model extraction pattern or quantified injection-by-voice defence found.

## 8. LLM-first versus flow-first: where did the industry land?

### Takeaway
By late 2026 the documented consensus is hybrid, with the dial set per step: LLM for conversation and ambiguity, code for rules and side effects. Only Salesforce explicitly says "default to script"; Intercom says start natural-language and add structure; Google offers both and lets you mix. No source argues for a pure, unconstrained single agent in customer-facing production. No independent data on how many production deployments use each style.

### Cited Findings
- Salesforce: "if a decision can be written as a condition... make it logic"; most production agents mix both; the boundary is chosen per node. — [Salesforce hybrid reasoning guide](https://architect.salesforce.com/docs/architect/fundamentals/guide/hybrid-reasoning-agentforce-builder-agent-script)
- Intercom: begin fully natural-language, layer deterministic controls where precision matters. — [Intercom blog](https://intercom.com/blog/procedures-simulations-updates)
- Google: flows for explicit control, playbooks for generative, mixing via generators. — [Google generative vs deterministic](https://docs.cloud.google.com/dialogflow/cx/docs/concept/generative)
- PolyAI: generative for FAQs, scripted flows for transactions. — [PolyAI](https://poly.ai/blog/ai-agent-hallucinations-guardrails)
- Cresta: authentication and transactions through deterministic flows. — [Cresta](https://cresta.com/blog/crestas-three-strategic-pillars-of-ai-agent-defense-for-enterprise-security-and-compliance)
- Sierra: per-task model choice, not a decision tree; TTS cascade is production default over speech-to-speech (secondary source); 10-20 models per voice turn. — [ZenML summary of Sierra talk](https://zenml.io/llmops-database/building-production-ai-agents-with-advanced-testing-voice-architecture-and-multi-model-orchestration)
- Latency/model families: vendor numbers are covered in the existing notes; no independent, published latency figure for production phone agents was found in this pass (Sierra's talk describes speculative retrieval and small classifiers but no numbers).

### Inferences
- The owner's "LLM-first" goal is compatible with the published design if "first" means the model leads dialogue, and the tool surface plus gates bound what "nearly anything" can reach. The industry evidence does not support an LLM with broad write tools and only text filters.

### Gaps
- Market-share data for flow-builders vs agentic designs, and any 2026 independent comparison of speech-to-speech vs cascade for tool-heavy agents (beyond the preprints in the existing note): not found.

## 9. Testing and launch sequence

### Takeaway
Simulation with an LLM judge, plus deterministic rule checks for invariants, plus red-team libraries that become regression suites, plus staged rollout starting in shadow mode, is the common published recipe. Overflow-only routing is not documented by any source I found.

### Cited Findings
- Sierra (secondary): simulations with a simulated user, the agent, and an LLM judge; each scenario run 5-15 times; up to 300 in parallel; voice sims add noise, accents, mic quality; critical sims run in CI on merges and releases. — [ZenML summary of Sierra talk](https://zenml.io/llmops-database/building-production-ai-agents-with-advanced-testing-voice-architecture-and-multi-model-orchestration)
- Decagon: single- and multi-turn simulations, and replay of historical conversations against new logic. — [Decagon layered guardrails](https://decagon.ai/blog/designing-layered-guardrails-for-reliable-ai-agents)
- Parloa: 1,000-1,500+ adversarial conversations per engagement over 30-40 scenarios mapped to flow states; deterministic checks for hard invariants; LLM judge for the rest; report outcome "approved / approved with conditions / not approved"; any hard-invariant violation is critical; the scenario catalog becomes a regression suite for prompt, model and tool changes. — [Parloa red-teaming](https://www.parloa.com/labs/insights/how-parloa-stress-tests-production-deployments/)
- Cresta: attacker LLMs, an independent reviewer judging each attempt, an attack library, humans validating; offline gate on false rejections below 0.5%. — [Cresta](https://cresta.com/blog/crestas-three-strategic-pillars-of-ai-agent-defense-for-enterprise-security-and-compliance)
- AssemblyAI runbook (vendor blog, figures illustrative): shadow with 100% mirrored traffic and a few hundred conversations; canary 1-2% for a full business day; 10% for a week; 50%; 100% with the old version kept warm 14 days; gate on conversation counts, pin each call to one version, keep a live control group, kill switch and one-page rollback; watch containment, escalation rate, repeat utterances, P90 latency per hop, duration, cost. — [AssemblyAI launch runbook](https://www.assemblyai.com/blog/voice-agent-launch-runbook)
- Coval (vendor): 50-100 scenario regression suite gating each pull request, 1-10% canary. — via [search summary](https://www.coval.ai/blog/cicd-voice-ai-agents)
- Platform simulation features (Vapi, Retell, ElevenLabs, LiveKit, Pipecat): already in existing notes.

### Inferences
- A launch ladder for a small receptionist: internal number, shadow on recorded or mirrored calls, small share or limited hours, then full is consistent with these sources; "overflow-only" is a business-specific variant with no published precedent found.

### Gaps
- Real customer launch case studies with outcomes (not marketing); shadow mode for voice specifically (audio mirroring cost, privacy and call-recording consent implications): not found.

## Cross-cutting summary for the debate

- Supports the reviewer: Salesforce (code-set gates, bound params, "LLM only phrases"), Cresta (deterministic auth and transactions), Parloa (rules over LLM judgment for hard invariants), OWASP (complete mediation, approval), Twilio Pay (digits never reach the agent), Retell thread (digits do reach the model when using plain DTMF capture, redaction is post-call).
- Supports a filter-like layer only as an addition: Decagon, Cresta and Sierra all run parallel classifier models; Parloa uses regex on outputs as a test, not a runtime control. None presents phrase lists or Luhn checks as primary.
- Not found anywhere: published vendor evidence for keypad-only confirmation, transcript-grounded argument validation, or numeric equality checks on spoken output. These would be novel engineering rather than industry-standard, which can be a strength but should be tested by the owner, not assumed.
