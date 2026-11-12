# Speech-to-speech realtime APIs for an inbound phone receptionist

Research date: 2026-11-12. All "fetched" dates are 2026-11-12.
Tags: [doc] vendor documentation, [pricing-page] vendor pricing page, [vendor-claimed] vendor assertion, [third-party] not primary, [not found] not found in primary source (where looked is given).

Caveat on method: the fetch tool returns a model-generated extract of each page, not raw HTML. Numbers below are as extracted; re-confirm prices and model names on the live page before contracting. Model/product names in this space are new and changing (see section 1.0).

---------------------------------------------------------------------------
## 1. OpenAI

### 1.0 Two overlapping products (decision-relevant)
OpenAI today documents TWO voice APIs:
- Realtime API (`/v1/realtime`), models `gpt-realtime`, `-1.5`, `-2`, `-2.1`, and `-mini` / `-2.1-mini` variants. [pricing-page] (https://developers.openai.com/api/docs/pricing) lists all six. `gpt-realtime-2.1` model page: reasoning model with tool use, 128k context, 32k max output, audio+text+image input, audio+text output, function calling and prompt caching supported. [doc] (https://developers.openai.com/api/docs/models/gpt-realtime-2.1)
- GPT-Live (`gpt-live-1`, endpoint `/v1/live/sessions` only; not usable on Responses/Chat/Realtime endpoints). Full duplex (listens while speaking). Model page: "can delegate reasoning and tool use to a backend agent"; function_calling supported; structured_outputs unsupported; no context window stated; knowledge cutoff 2025-07-31. [doc] (https://developers.openai.com/api/docs/models/gpt-live-1)
- A "migration from Realtime" guide exists; it does not say whether Realtime is deprecated or which regions GPT-Live is in. [doc] (https://developers.openai.com/api/docs/guides/live-migration) -> status of Realtime long-term support: [not found].
- Sources contradict naming: the older Realtime SIP docs use webhook `realtime.call.incoming` and `/v1/realtime/calls/{call_id}/...`; the GPT-Live telephony page uses `live.transport.incoming` and `/v1/live/sessions/{session_id}/...`. Confirm which API your project is on before coding.

### 1.1 Transports
- WebRTC (recommended for browser/mobile/server), WebSocket (server-side), SIP; "sideband" = extra server WebSocket to monitor/control an existing session; partner connectors listed: LiveKit, Twilio, Telnyx, Bandwidth, Daily/Pipecat. [doc] (https://developers.openai.com/api/docs/guides/live, https://developers.openai.com/api/docs/guides/voice-webrtc)
- Realtime WebRTC: POST to `/v1/realtime/calls`; GPT-Live WebRTC: POST `/v1/live/sessions`. [doc]

### 1.2 SIP / telephony
GPT-Live (page "Telephony and SIP (GPT-Live)") [doc] (https://developers.openai.com/api/docs/guides/voice-sip.md):
- Point SIP trunk at `sip:$PROJECT_ID@sip.api.openai.com;transport=tls`. TLS signalling and SRTP (SDES) media required.
- Webhook `live.transport.incoming`; accept `POST /v1/live/sessions/{id}/accept`; reject with status 300-699; first decision wins; then attach sideband WebSocket `/v1/live/sessions/{id}/attach`.
- Outbound calls supported via `POST /v1/live/sessions` with `transport.type: "sip"`.
- DTMF: inbound `transport.dtmf.received` event; send tones with `transport.dtmf.send` (confirmed by `transport.dtmf.sent`). [doc]
- Transfer: `POST .../refer` with `target_uri` (`tel:` or `sip:`) sets SIP Refer-To; provider handles rest. Hangup endpoint exists. [doc]
- Limits: ring cap 3 min, connected call cap 2 hours. [doc]
- Regional hosts: `sip.api.openai.com` (global, GeoIP), `sip-eu.api.openai.com` (EU data residency), `sip-in.api.openai.com` (India). [doc]
- Codec: SIP negotiates format; page says omit `audio.format`; specific codec list [not found] on that page. GPT-Live WebSocket guide lists `audio/pcmu` and `audio/pcma` at 8 kHz and PCM 16/24 kHz; G.711 can pass through without conversion. [doc] (https://developers.openai.com/api/docs/guides/voice-websockets?voice-api=realtime)
Realtime SIP (older): webhook `realtime.call.incoming`; accept/reject/refer/hangup at `/v1/realtime/calls/{call_id}/...`; refer `target_uri` required; reject defaults to 603; sideband WebSocket `wss://.../v1/realtime?call_id=...`. [doc] (API reference https://developers.openai.com/api/reference/cli/resources/realtime/subresources/calls/index.md; Azure mirror https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/realtime-audio-sip). DTMF handling for Realtime SIP: [not found] (the Azure mirror page and the API reference do not describe DTMF; the primary OpenAI realtime-sip page returned 404 on every URL I tried). A community post reports REFER not reaching the far end when the dialog has Record-Route [third-party] (https://community.openai.com/t/api-realtime-sip-refer-not-reaching-far-end/1396729) - not verified, but test transfer with your trunk early.
Realtime audio formats: session config accepts `audio/pcm` (24 kHz only), `audio/pcmu`, `audio/pcma`; G.711 sample rate not stated on the client-events page. [doc] (https://developers.openai.com/api/reference/resources/realtime/client-events, via search result summary).

### 1.3 Turn detection and interruption
- Realtime: `server_vad` (threshold, silence_duration_ms, prefix_padding_ms) and `semantic_vad` (eagerness low/medium/high/auto); `interrupt_response` and `create_response` flags. Higher threshold "may help in noisy environments"; no noise-reduction option mentioned on that page. [doc] (https://developers.openai.com/api/docs/guides/realtime-vad)
- Truncation: over WebRTC and SIP the server automatically truncates unplayed audio on interruption; over WebSocket you must send `conversation.item.truncate` yourself. Transcript is not precisely aligned: "the realtime model doesn't have enough information to precisely align transcript and audio". [doc] (https://developers.openai.com/api/docs/guides/realtime-conversations)
- GPT-Live: streams audio continuously and the model decides when to speak; no manual commit. No end-of-response event: track playback in your client. "Instructions do not provide precise control over when it stops speaking," model may keep talking briefly after interruption. [doc] (live-migration, live-prompting, voice-websockets pages above; live-prompting: https://developers.openai.com/api/docs/guides/live-prompting)

### 1.4 Function calling
- Realtime: define tools in session; model emits `function_call` item (name, JSON-string arguments, call_id); your code runs it; send `function_call_output` then `response.create`. [doc] (realtime-conversations). Tool execution is on your server.
- GPT-Live: tools run either via "Responses delegation" (OpenAI hosts the backend model; your app runs custom functions) or "client delegation" (your own model/agent). "Your application always owns permissions, confirmations, business records, and task state." Mode fixed at session creation. [doc] (https://developers.openai.com/api/docs/guides/live-delegation)

### 1.5 Pricing (arithmetic shown)
Per 1M tokens, from https://developers.openai.com/api/docs/pricing [pricing-page]:
| Model | Audio in | Audio out | Cached audio in |
|---|---|---|---|
| gpt-realtime-2.1 | $32.00 | $64.00 | $0.40 |
| gpt-realtime-2.1-mini | $10.00 | $20.00 | $0.30 |
| gpt-realtime-1.5 / gpt-realtime | $32.00 | $64.00 | $0.40 |
| gpt-realtime-mini | $10.00 | $20.00 | $0.30 |
GPT-Live: `gpt-live-1` $0.05 per minute, billed per second; backend model and tool usage billed separately. [pricing-page] + [doc] (model page). Idle time counts; muting mic does not stop billing; creating a WebRTC session bills 15 s up front (credited). [doc] (https://developers.openai.com/api/docs/guides/voice-latency-cost?api=realtime)

Token rates (Realtime): user audio 1 token per 100 ms = 600/min; assistant audio 1 token per 50 ms = 1,200/min; VAD filters empty input audio so it is not billed unless you add it; whole conversation re-sent each response (cached tokens are discounted). [doc] (voice-latency-cost page above)
Arithmetic, gpt-realtime-2.1 (assumptions mine, not vendor):
- Upper bound, agent talks the whole minute and user audio fully billed: 600 x $32/1M = $0.0192; 1,200 x $64/1M = $0.0768; total $0.096/min.
- Plausible call (user speech 50% of minute, agent speech 40%): 300 x $32/1M = $0.0096; 480 x $64/1M = $0.0307; total about $0.040/min, BEFORE context re-billing of earlier turns (cached at $0.40/1M if cache hits; the vendor says caching is "best-effort"). Context re-billing cost is not quantified by the vendor; measure it in the Playground.
- gpt-realtime-2.1-mini, same upper bound: 600 x $10/1M = $0.006; 1,200 x $20/1M = $0.024; $0.030/min.
- gpt-live-1: $0.05/min voice only. A 4-minute call = $0.20 plus backend tokens. At 60 calls/day x 4 min = 240 min/day -> $12/day voice charge, backend extra.
(Text-token prices for instructions/tools are additional; not computed.)

### 1.6 Retention, ZDR, regions
- Not trained on unless opted in. `/v1/realtime`: abuse-monitoring logs 30 days, application state not stored, ZDR eligible. `/v1/live/sessions`: abuse logs 30 days, session storage off by default (if enabled recordings kept 30 days), ZDR eligible. [doc] (https://developers.openai.com/api/docs/guides/your-data)
- Data residency for realtime and live: US and Europe (EEA + Switzerland); Europe requires ZDR, Modified Abuse Monitoring, Private Retention with PSP, or Safety Retention; "Tracing is not currently EU data residency compliant for /v1/realtime." [doc] (same page)
- Azure-hosted Realtime SIP regions: East US 2, France Central, Sweden Central. [doc] (Azure page above)

### 1.7 Latency (VENDOR-CLAIMED)
OpenAI pages fetched (model pages, live, delegation, cost guide) state NO latency figures: "The page makes no specific latency claims" [not found in primary docs]. Figures such as 0.8 s turn-taking circulating for GPT-Live are third-party/aggregator and one source says OpenAI did not publish latency [third-party] (https://prod.agora.io/en/blog/openai-didnt-publish-gpt-lives-latency-so-we-measured-it, not opened by me). Do not use them.

### 1.8 Determinism / workflow limits (official statements)
- GPT-Live: spoken output "is not guaranteed to match your text"; the append event "is trained to paraphrase the text"; "The model may paraphrase the greeting"; for exact wording use application-controlled playback; "transcripts may contain mistakes"; holding a backend result does not pause speech, so "checks before playback must be built into your audio path"; spoken filler does not mean tool work started; interruption does not cancel backend work; behavior "prompt-sensitive", "exact wording and behavior can vary". [doc] (live-delegation, live-prompting, live-migration)
- Realtime: transcript-audio alignment imprecise (above). Eval guide: "Transcripts aren't ground truth"; audio is ground truth; tool-call grading should use transcripts plus traces. [doc] (https://developers.openai.com/cookbook/examples/realtime_eval_guide)
- Alphanumeric capture: `gpt-realtime-2.1` page claims "better alphanumeric recognition, silence and noise handling, and interruption behavior" than 2 [vendor-claimed]; no measured figures given.

### 1.9 Where prompts/tools live (lock-in)
Realtime: instructions, tools, voice, VAD config are sent in your session/accept call (in your code); tool bodies run in your server. Low lock-in at the schema level but the event protocol is OpenAI-specific; Azure and Voice Live reuse a compatible protocol. GPT-Live: higher lock-in (delegation modes, `session.commentary.append`, hosted Responses backend); client-delegation mode lets you keep logic in your own agent. [doc]

### 1.10 Testing without phone calls
- Realtime eval guide: replay TTS audio in 20 ms chunks with VAD off; replay saved audio including telephony-compressed versions (preprocessing must match production); simulated users; deterministic graders for tool name/args; mock tool outputs. [doc] (eval guide URL above)
- GPT-Live WebSocket: send base64 audio via `session.input_audio.append`; must stream at real-time rate ("piping a whole file at once doesn't simulate a microphone"); text input via WebSocket: [not covered on that page]. [doc]
- No SIP-less automated test suite documented for WebRTC ("docs don't include a formal automated test suite"). [doc]

---------------------------------------------------------------------------
## 2. Google Gemini Live API (Gemini API + Vertex AI)

Note: docs moved; ai.google.dev now 301-redirects to aistudio.google.com/docs. Vertex is branded "Gemini Enterprise Agent Platform".

### 2.1 Models
- Gemini API pricing page lists `gemini-3.8-live`, `gemini-3.8-live-extended-thinking`, `gemini-3.1-flash-live-preview`, `gemini-2.5-flash-native-audio-preview-12-2025`, and `gemini-3.5-live-translate-preview` (speech-to-speech translation). [pricing-page] (https://aistudio.google.com/docs/pricing)
- Vertex: `gemini-3.8-live` (GA, "Recommended"), `gemini-live-2.5-flash-native-audio` (GA, "Recommended"), `gemini-3.5-transcribe-live-preview` (preview, STT only). [doc] (https://docs.cloud.google.com/vertex-ai/generative-ai/docs/live-api)
- Native-audio models accept only AUDIO response modality (text needs transcription). 30 HD voices, 24 languages per Vertex overview. [doc] (https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/live-api)

### 2.2 Transport, formats, telephony path
- Stateful WebSocket (WSS); server-to-server or client-to-server (ephemeral tokens). Input raw PCM16 16 kHz; output PCM16 24 kHz. [doc] (https://aistudio.google.com/docs/live-api)
- No native SIP/PSTN. SIP: "not mentioned" on Vertex overview. [not found] Google lists partners that integrated over WebRTC: Daily, LiveKit, Twilio, Voximplant (Gemini API page also lists Pipecat, Agora, Fishjam). [doc] So a bridge is needed; you must transcode G.711 8 kHz <-> PCM16 16/24 kHz (my inference; no official Google tutorial for G.711 found). LiveKit has a Gemini Live plugin and a Twilio Media Streams connector [doc] (https://docs.livekit.io/agents/models/realtime/plugins/gemini/, https://docs.livekit.io/telephony/connectors/twilio/ seen only via search snippet).
- DTMF and call transfer: [not found] in Google docs; they are handled by the bridge (LiveKit/Twilio/Pipecat) plus a function tool you define. LiveKit docs on this not fetched.

### 2.3 VAD / barge-in / function calling
- Automatic VAD default on; tunable start/end sensitivity, `prefix_padding_ms`, `silence_duration_ms` (docs recommend 500-800 ms); can disable and send `activityStart/End`. [doc] (https://aistudio.google.com/docs/live-api/capabilities)
- Barge-in: server cancels and discards ongoing generation, sends `interrupted`, reports cancelled function-call IDs; only content already sent to the client stays in history; client must clear playback queue. [doc]
- Function calling: you declare functions in session setup; API "doesn't support automatic tool response handling" - your code returns `FunctionResponse`. `gemini-3.8-live` sync and async; extended-thinking async only; 3.1-flash-live-preview sync only. [doc] (https://aistudio.google.com/docs/live-api/tools). Page makes no reliability statement for function calling [not found].
- Proactive audio permanently on for Gemini 3.8 models (docs say) - note for a receptionist, verify it does not speak unprompted. [doc]

### 2.4 Session limits
Audio-only sessions 15 min without compression; connection about 10 min with GoAway 60 s before end; session resumption and context-window compression extend it; context 128k; audio 25 tokens/s. Docs themselves say 10 min in one place and 15 min in another and do not reconcile. [doc] (https://docs.cloud.google.com/vertex-ai/generative-ai/docs/live-api/start-manage-session). Your 2-6 min calls fit, but implement GoAway/resumption anyway.

### 2.5 Pricing (arithmetic)
Gemini API, [pricing-page] (https://aistudio.google.com/docs/pricing):
- `gemini-3.8-live`: audio in $3.00/1M or $0.005/min; audio out $12.00/1M or $0.018/min; text in $0.75, text out $4.50. Check: 25 tok/s x 60 = 1,500 tok/min; 1,500 x $3/1M = $0.0045 (~$0.005); 1,500 x $12/1M = $0.018. Upper bound if both sides audio all minute: $0.005 + $0.018 = $0.023/min. 4-minute call about $0.09 max audio (plus text/instructions).
- `gemini-2.5-flash-native-audio-preview-12-2025`: audio in $3.00/1M, out $12.00/1M (same).
- Vertex Live pricing: [not found] (cloud.google.com and docs.cloud.google.com pricing pages returned truncated or 404 content).
- Free tier is listed for these models; unpaid services use your data for product improvement and human review - do not use. [doc] (https://aistudio.google.com/docs/terms)

### 2.6 Retention / regions
- Gemini API paid services: prompts/responses not used to improve products; logged "for a limited period of time" (undefined) for abuse detection; may be cached in any country where Google has facilities. [doc] (https://aistudio.google.com/docs/terms)
- Vertex: session resumption off by default; enabling caches data up to 24 h; for ZDR do not enable resumption. Implicit caching on by default (in-memory and durable, deleted within 24 h) and may need disabling for ZDR; page does not confirm how caching applies to Live. Global endpoint gives no data-residency guarantee; regional endpoints do. [doc] (https://docs.cloud.google.com/vertex-ai/generative-ai/docs/vertex-ai-zero-data-retention)
- Region list: both Vertex Live models appear in every endpoint table (global, us, eu multi-regions, many regions incl. us-central1, europe-west*, asia-*, australia-southeast1). Availability checkmarks did not survive extraction, so confirm per-model per-region on the page. [doc] (https://docs.cloud.google.com/gemini-enterprise-agent-platform/resources/locations)
- CMEK for Live only in `us` and `eu` multi-regions. [doc]

### 2.7 Latency (VENDOR-CLAIMED)
Google pages say only "low-latency"; no numbers [not found]. Independent academic figure: Full-Duplex-Bench-v3 reports Gemini Live 3.1 as fastest of those tested at 4.25 s (their end-to-end tool-task latency definition) [third-party, peer-preprint] (https://arxiv.org/abs/2604.04847).

### 2.8 Determinism / transcription limits
- Transcription is opt-in (`input_audio_transcription`, `output_audio_transcription`); input custom vocabulary up to 1,000 terms (about 100 recommended). Native audio models produce audio only; text exists only as transcription. [doc] No official statement on transcript accuracy or "cannot guarantee verbatim" found [not found], but by construction text is a by-product of audio generation.
- Gemini 3.8 async reasoning: `turnComplete: true` does not mean idle; check `interaction_status`. [doc]

### 2.9 Lock-in and testing
- Instructions and tool declarations are in your session setup (your code). Protocol is Google-specific; LiveKit/Pipecat plugins abstract it.
- Testing: WebSocket accepts text, audio, video input per overview; you can stream audio files; no official offline harness found. [doc]

---------------------------------------------------------------------------
## 3. Others (brief)

### Amazon Nova Sonic / Nova 2 Sonic
- Bidirectional streaming API via Bedrock; function calling; "robustness to background noise"; interruption handling; Nova 2 adds async tool handling, intelligent turn-taking, text+audio input; "Connection limit of 8 minutes" with renewal pattern. [doc] (https://docs.aws.amazon.com/nova/latest/userguide/speech.html, https://docs.aws.amazon.com/nova/latest/nova2-userguide/using-conversational-speech.html)
- Telephony/SIP/8 kHz/DTMF: [not found] on these pages. Pricing: page heading exists but no rate table extracted [not found] (https://aws.amazon.com/bedrock/pricing/). Latency: no figures [not found]. Regions: [not found].

### xAI Grok voice
- Realtime speech-to-speech `grok-voice-latest` (docs), pricing page lists `grok-voice-3.0` at $0.08/min ($4.80/h), current; `grok-voice-2.0` deprecated. `server_vad` supported; Twilio demo, LiveKit, Pipecat integrations listed; SIP not mentioned; ZDR statement present. [doc] (https://docs.x.ai/docs/guides/voice) [pricing-page] (https://docs.x.ai/docs/models). Custom function schema details [not found].

### Azure Voice Live
- Managed WebSocket API, compatible with Azure OpenAI Realtime events; wraps speech recognition, LLM (gpt-realtime-2.1, gpt-5.x, gpt-4.1, Phi) and TTS; adds noise suppression, echo cancellation, end-of-turn detection; tiered Pro/Standard/Lite pricing (rates not on page); token rates ~10 tok/s audio in, ~20 tok/s out for Azure OpenAI models. [doc] (https://learn.microsoft.com/en-us/azure/ai-services/speech-service/voice-live). Telephony/ACS integration: [not found] on that page. Note: you can choose an STT+LLM+TTS (cascaded) model there (e.g. gpt-4.1 + Azure TTS), so it spans both architectures.
- Azure-hosted Realtime via SIP: documented, regions East US 2, France Central, Sweden Central (see 1.2).

---------------------------------------------------------------------------
## 4. Comparison table

| Item | OpenAI Realtime (`gpt-realtime-2.1`) | OpenAI GPT-Live (`gpt-live-1`) | Gemini Live (`gemini-3.8-live`) | Grok voice 3.0 |
|---|---|---|---|---|
| Native SIP | Yes (accept/refer/hangup) | Yes (TLS+SRTP; DTMF send/receive; outbound) | No; needs bridge (LiveKit/Twilio/Pipecat/Voximplant) | Not mentioned; Twilio demo, LiveKit, Pipecat |
| G.711 | pcmu/pcma supported | pcmu/pcma 8 kHz; SIP negotiates | No; PCM16 16k in/24k out, transcode | mu-law mentioned for TTS only |
| DTMF | [not found] in primary Realtime SIP docs | Documented events | via bridge; [not found] in Google docs | [not found] |
| Transfer | SIP REFER endpoint | SIP REFER endpoint | via bridge | [not found] |
| Turn detection | server_vad, semantic_vad | model-decided, continuous | auto VAD, tunable, manual option | server_vad |
| Tool calling | session tools, your server | delegation (hosted) or client delegation | client returns FunctionResponse; sync/async | built-in web_search shown; custom [not found] |
| Price | audio $32 in/$64 out per 1M; ~$0.04-0.096/min est. | $0.05/min + backend | audio $3 in/$12 out per 1M; <= $0.023/min | $0.08/min |
| Vendor latency numbers | none | none | none | none found |
| ZDR | yes | yes | Vertex: yes if resumption off, caching caveat | stated under ZDR |
| Regions | US, EU residency; Azure regions | US, EU; SIP EU/India hosts | Vertex many regions; global endpoint no residency | [not found] |
| Session limit | n/a found | 2 h call | ~10-15 min per connection, resumable | [not found] |

---------------------------------------------------------------------------
## 5. Speech-to-speech vs cascaded STT->LLM->TTS (primary/peer-reviewed or official only)

(a) Naturalness. OpenAI's Realtime/Live pages describe speech-to-speech as "natural, expressive voice conversations with smooth interruption handling" [vendor-claimed] (GPT-Live model page). Microsoft says chaining "can lead to increased engineering complexity and end-user perceived latency" and speech-to-speech "ensures high-quality, natural communication" [vendor-claimed] (Voice Live overview). A survey reports cascaded systems do well on semantic understanding but lag on speaker-related and paralinguistic tasks [third-party survey, arXiv 2504.08528, from search snippet only, not opened]. No controlled naturalness comparison on 8 kHz phone audio found.
(b) Latency. In Full-Duplex-Bench-v3 (preprint, labelled work in progress) the cascaded baseline (Whisper -> GPT-4o -> TTS) was slowest at 10.12 s versus 4.25 s for Gemini Live 3.1; cascade had perfect turn-taking rate; GPT-Realtime led pass@1 at 0.600 [third-party preprint] (https://arxiv.org/abs/2604.04847). The cascade there was a naive baseline; well-tuned streaming cascades are not tested. OpenAI's own voice-agents guide says generating speech after an approved answer "adds a step" but does not quantify. [doc] (https://developers.openai.com/api/docs/guides/voice-agents)
(c) Controllability/auditability. OpenAI: chained pipeline offers "Inspect or transform intermediate text and replace each component independently" and the example of storing the transcript and running policy checks before the agent responds; speech-to-speech uses one model for the whole turn [doc] (voice-agents guide). GPT-Live docs concede no automatic checks before playback and no guaranteed verbatim speech (see 1.8). Realtime eval guide: transcripts are not ground truth for what was said. Gemini native audio: text only via transcription. => To gate text before it is spoken or to log exactly what was said, a cascade (or application-controlled TTS playback for fixed phrases) is the documented route.
Other evidence: "From Text to Voice" (arXiv 2605.15104) finds voice degrades tool-calling mostly via misunderstood argument values; text-to-voice gaps 1.8 to 4.8 points on Confetti for the models named; I could not confirm its cascade-vs-direct numbers [third-party preprint] (https://arxiv.org/abs/2605.15104). Implication for you: server-side validation of every tool argument (spelled names, phone numbers, addresses) is needed regardless of architecture.

---------------------------------------------------------------------------
## 6. Could not verify
- Primary OpenAI Realtime SIP guide (all URL variants 404); DTMF for Realtime (non-Live) SIP.
- Any vendor latency figure (none published on pages fetched). Live-call latency on 8 kHz noisy audio for any vendor.
- Whether OpenAI Realtime is being deprecated in favor of GPT-Live; GPT-Live region list beyond the SIP host names.
- Vertex Gemini Live pricing; Nova Sonic pricing, telephony, 8 kHz handling; Azure Voice Live telephony path and per-tier rates; xAI custom function calling and data residency.
- Gemini DTMF/transfer specifics via LiveKit/Twilio (not fetched).
- Per-region/model availability for Vertex Live (checkmarks lost in extraction).
- Real cost with context re-billing for Realtime (vendor gives no per-minute estimate).

## Sources (all fetched 2026-11-12)
- https://developers.openai.com/api/docs/guides/realtime
- https://developers.openai.com/api/docs/pricing
- https://developers.openai.com/api/docs/models/gpt-realtime-2.1
- https://developers.openai.com/api/docs/models/gpt-live-1
- https://developers.openai.com/api/docs/guides/realtime-vad
- https://developers.openai.com/api/docs/guides/realtime-conversations
- https://developers.openai.com/api/docs/guides/voice-sip.md
- https://developers.openai.com/api/docs/guides/voice-websockets?voice-api=realtime
- https://developers.openai.com/api/docs/guides/voice-webrtc
- https://developers.openai.com/api/docs/guides/voice-agents
- https://developers.openai.com/api/docs/guides/live
- https://developers.openai.com/api/docs/guides/live-delegation
- https://developers.openai.com/api/docs/guides/live-prompting
- https://developers.openai.com/api/docs/guides/live-migration
- https://developers.openai.com/api/docs/guides/voice-latency-cost?api=realtime
- https://developers.openai.com/api/docs/guides/your-data
- https://developers.openai.com/api/reference/cli/resources/realtime/subresources/calls/index.md
- https://developers.openai.com/cookbook/examples/realtime_eval_guide
- https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/realtime-audio-sip
- https://learn.microsoft.com/en-us/azure/ai-services/speech-service/voice-live
- https://aistudio.google.com/docs/live-api (formerly ai.google.dev/gemini-api/docs/live)
- https://aistudio.google.com/docs/live-api/capabilities
- https://aistudio.google.com/docs/live-api/tools
- https://aistudio.google.com/docs/pricing
- https://aistudio.google.com/docs/terms
- https://docs.cloud.google.com/vertex-ai/generative-ai/docs/live-api
- https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/live-api
- https://docs.cloud.google.com/vertex-ai/generative-ai/docs/live-api/start-manage-session
- https://docs.cloud.google.com/vertex-ai/generative-ai/docs/vertex-ai-zero-data-retention
- https://docs.cloud.google.com/gemini-enterprise-agent-platform/resources/locations
- https://docs.livekit.io/agents/models/realtime/plugins/gemini/
- https://docs.aws.amazon.com/nova/latest/userguide/speech.html
- https://docs.aws.amazon.com/nova/latest/nova2-userguide/using-conversational-speech.html
- https://aws.amazon.com/bedrock/pricing/ (no rate extracted)
- https://docs.x.ai/docs/guides/voice
- https://docs.x.ai/docs/models
- https://arxiv.org/abs/2604.04847
- https://arxiv.org/abs/2605.15104
- Search-only (snippets, not opened): https://community.openai.com/t/api-realtime-sip-refer-not-reaching-far-end/1396729, https://prod.agora.io/en/blog/openai-didnt-publish-gpt-lives-latency-so-we-measured-it, arXiv 2504.08528, https://docs.livekit.io/telephony/connectors/twilio/
