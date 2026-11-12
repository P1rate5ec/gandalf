# Voice-AI receptionist: open-source frameworks and cascaded component models

Research date: 2026-11-12. All "fetched" dates in Sources are 2026-11-12. Everything is what the primary page said on that date.

Evidence tags: [doc] vendor/project documentation; [pricing-page] vendor pricing page; [vendor-claimed] marketing/performance claim by the vendor, not independently verified; [benchmark] third-party or public benchmark; [not found] looked and could not find in a primary source (where I looked is stated); [repo] GitHub/PyPI/npm metadata; [assumption] mine, not sourced.

Caveat on method: pages were read through a summarizing fetch tool, and I re-read raw Markdown for the LiveKit and Pipecat docs with curl where it mattered. Pricing numbers below are as quoted by those fetches; re-verify any number before signing a contract.

---

## A. Frameworks

### A1. Side-by-side

| Item | LiveKit Agents (+ LiveKit server/SIP/Cloud) | Pipecat (+ Pipecat Cloud / Daily) |
|---|---|---|
| Current stable | Python `livekit-agents` 1.8.11, 2026-11-05 [repo: PyPI + GitHub release]; Node `@livekit/agents` 1.9.5, 2026-10-28 [repo: npm + GitHub]; LiveKit server v1.13.11, 2026-10-25 [repo]; LiveKit SIP tag v1.23.0 (no GitHub Release object listed; tag date not retrieved) [repo] | `pipecat-ai` 1.16.0, 2026-11-12 (released today) [repo: PyPI + GitHub]; previous 1.15.0 2026-10-29, 1.14.0 2026-10-24 [repo]; `pipecat-ai-flows` 1.4.0, 2026-07-05 [repo]; Smart Turn v3.2 model [repo README] |
| License | Apache-2.0 (agents, agents-js, server, SIP) [repo] | BSD-2-Clause (pipecat, flows, smart-turn) [repo] |
| Languages | Python (>=3.10, <3.15) and Node.js/TypeScript, both first-class [repo, doc]. Some features are Python-only: dynamic endpointing, returning transcript from `commit_user_turn()`, automatic client-side turn-taking setup [doc] | Python server framework (>=3.11; 3.11 to 3.14; 3.15 unsupported) [doc/repo README]. JS/TS exist as client SDKs; I found no Node server framework [not found in docs index/README] |
| Release cadence | Weekly-ish patch releases (1.8.9 on 10-24, 1.8.10 on 10-29, 1.8.11 on 11-05) [repo] | Roughly weekly minor releases (1.14.0, 1.15.0, 1.16.0 in 19 days) [repo]. Fast-moving: expect upgrade churn |
| Inbound SIP trunk | Native: LiveKit SIP service accepts inbound trunks + dispatch rules; each caller becomes a SIP participant in a room [doc]. Tested with Twilio, Telnyx, Plivo, Exotel, Wavix, Sinch, didlogic, DIDWW; "designed to work with all SIP providers" [doc] | Three modes: WebSocket (Twilio, Telnyx, Plivo, Exotel; "basic" call control, docs say no advanced transfers/reconnects), WebRTC (Daily), SIP (via Daily SIP, with Twilio/Telnyx/Plivo as carriers) [doc]. There is no self-hostable SIP server in the Pipecat docs; SIP goes through Daily's hosted service [doc: telephony overview] |
| DTMF receive | Supported (RFC 2833/4733). `ivr_detection=True` and a prebuilt `GetDtmf` task collect digits; accepts tones and spoken digits [doc] | `DTMFAggregator` turns keypad frames into LLM-readable text with a terminator digit (default `#`) and timeout [doc]. Frames arrive via the Twilio/Telnyx serializers or Daily |
| Call transfer | Cold: SIP REFER via `TransferSIPParticipant` (ends LiveKit side once provider reports success); warm: "agent-assisted transfer" with summary to human [doc]. Twilio trunk needs "Call Transfer (SIP REFER)" + "Enable PSTN Transfer" turned on; Plivo supports REFER by default [doc]. Some providers stop sending audio on REFER; media timeout 15 s default can fail a long ring [doc] | Over Twilio/Telnyx WebSocket: you set `auto_hang_up=False` and the carrier's own TwiML/Call-Control does the transfer; docs warn the call ends when TwiML runs out of verbs [doc]. SIP REFER only via Daily; Pipecat Cloud lists "SIP Refer (call transfer): $0.20 per event" [pricing-page] |
| Voicemail | Inbound voicemail fallback: no dedicated feature found; build it (record message tool, or transfer to a voicemail box) [not found: telephony llms.txt index]. Answering-machine detection exists but is for OUTBOUND calls [doc] | `VoicemailDetector` also classifies OUTBOUND calls only [doc]. Inbound voicemail fallback: build it yourself [not found] |
| Turn detection | Audio turn-detector model `v1` (served on LiveKit Inference) and `v1-mini` (runs locally on CPU, free); 14 languages (en, ar, de, es, fr, hi, id, it, ja, ko, nl, pt, tr, zh); runs on top of Silero VAD; older text-based multilingual detector also available [doc]. Fixed or (Python-only) dynamic min/max endpointing delay [doc]. Preemptive generation on by default [doc] | Default stop strategy: Smart Turn v3 (native audio model, ~8M params, int8 CPU build 8 MB; 23 languages; "as little as 10 ms on some CPUs, under 100 ms on most cloud instances" [vendor-claimed]; ~65 ms on a Pipecat Cloud 1x instance [vendor-claimed]) plus Silero VAD (local, one CPU thread) [doc, repo]. Alternatives: speech-timeout strategy, turn-completeness filter via LLM, Krisp VIVA turn model, STT-native turn detection (e.g. Deepgram Flux) [doc] |
| Barge-in / false interruption | VAD is the barge-in signal. Default: agent RESUMES where it left off after a false interruption (speech with no transcribed words), `false_interruption_timeout` 2.0 s; `min_duration`/`min_words` filters; "adaptive interruption handling" model separates backchannel from real interruptions (free on LiveKit Cloud-hosted agents; self-hosted: dev allowance then $0.50 per 1,000 turn-detection and $1.20 per 1,000 adaptive-interruption requests on Ship/Scale) [doc, pricing-page] | Interruption strategies: `MinWordsUserTurnStartStrategy(min_words=3)`, VAD strategy, Krisp VIVA interruption-prediction (backchannel vs real) [doc]. In-flight LLM/TTS output cancelled on interruption; frames can be marked non-interruptible [doc]. I did not find an equivalent "resume after false interruption" feature in the interruptions page [not found] |
| Noise cancellation for phone audio | Krisp (BVC, "VIVA", and a telephony-tuned `BVCTelephony`/`krisp.voice_isolation_telephony()`) and ai-coustics (QUAIL). Docs: enhanced NC "is available when you use LiveKit Cloud for realtime transport". So a fully self-hosted LiveKit server does NOT get Krisp from LiveKit; ai-coustics can be used with your own ai-coustics license key on a self-hosted SFU [doc]. LiveKit Cloud price: voice isolation 100 min free (Build), 1,000 (Ship), 10,000 (Scale), then $0.0012/min; Krisp background-NC price "not listed" on the pricing page [pricing-page]. Also trunk-level `krisp_enabled` attribute [doc] | Krisp VIVA SDK filter (voice isolation), turn, VAD (8 to 48 kHz), interruption prediction. Self-host needs a Krisp developer account, SDK download, and `KRISP_VIVA_API_KEY` [doc]. Pipecat Cloud: Krisp VIVA free for 0 to 10k active minutes/month, then $0.0015/min [pricing-page]. Krisp docs list `krisp-viva-tel` (telephony, up to 16 kHz) model [doc] |
| Function/tool calling | Native, Python and Node; tool-loop design guide; handoffs, tasks, prebuilt tools [doc] | Native via LLM service function calling; Pipecat Flows adds per-node functions and transitions [doc] |
| Deterministic state machine | Agent handoffs and tasks in code; no separate declarative flow engine found [doc index] | Pipecat Flows: conversation as graph of nodes, declarative `FlowConfig` or programmatic nodes, edge functions, context strategies (append/reset), state management. Now being folded into core as `pipecat.flows` (migration page exists); standalone package last release 2026-07-05 [doc, repo] |
| Test/eval without a phone | Unit tests in pytest/Vitest, text mode, `expect.next_event().is_message()/.judge(llm,...)`, mocking tools, turn-by-turn assertions [doc]. Agent Simulations: LLM simulated user + LLM judge, text by default, audio mode exercises full STT-LLM-TTS; BUT "Agent Simulations run on LiveKit Cloud", require a LiveKit Cloud project and CLI login, text generation of scenarios uploads your code to LiveKit Cloud; 15 per-run / 30 per-project concurrency [doc]. CLI agent debugger can drive a local agent in text or speech [doc]. Agent Console in browser [doc] | Pipecat Evals (open source, local): scripted scenarios (YAML: user turns, expected events, `eval:`, `text_contains`, `llm_marker`, latency budget) and simulated scenarios (persona + goal + judge), concurrent suites via `pipecat eval suite`, Python library API [doc]. Runs against the same agent pipeline; I did not verify whether audio-mode simulation exists [not found] |
| Per-turn latency metrics | `EOUMetrics.end_of_utterance_delay` (VAD end of speech to turn complete, includes `transcription_delay`), `transcription_delay`, `on_user_turn_completed_delay`; `LLMMetrics.ttft`; `TTSMetrics.ttfb`; STT metrics; per-message `llm_node_ttft`, `tts_node_ttfb` in session reports (pipeline mode only) [doc]. OpenTelemetry trace export; LiveKit Cloud "Agent Insights" (recordings, transcripts, traces, metrics) [doc] | `enable_metrics=True` gives TTFB and processing time per service (e.g. `CartesiaTTSService#0 TTFB`), `enable_usage_metrics=True` gives LLM/TTS usage [doc]. OpenTelemetry tracing page exists; observer pattern; Datadog, Arize, others [doc index]. I did not find a single named "end-of-utterance delay" metric equivalent; STT P99 latency figures are benchmarked in the `stt-benchmark` repo [doc] |
| Self-host | Run `livekit-server` + `livekit-sip` (needs Redis; ports 5060 and RTP 10000-20000 reachable from the internet; `use_external_ip`) via Docker Compose or native; agents run as containers in a worker pool, agent servers connect OUT over WebSocket so need no inbound ports [doc]. Page has no scaling/HA/TLS section [doc] | Run your own Python process (Docker, VM, etc.); VM-per-session pattern documented [doc]. Pipecat Enterprise: agents in your Kubernetes VPC with Pipecat Cloud as control plane [doc] |
| Vendor cloud | LiveKit Cloud: Build $0, Ship $50/mo, Scale $500/mo, Enterprise (see A2) [pricing-page] | Pipecat Cloud on Daily (see A2) [pricing-page] |

### A2. Vendor cloud prices (as published)

LiveKit Cloud [pricing-page: livekit.com/pricing]:

| Plan | Fee | Agent session minutes included | Concurrent sessions | Deployments |
|---|---|---|---|---|
| Build | $0/mo | 1,000 | 5 | 1 |
| Ship | $50/mo | 5,000, then $0.01/min | 20 | 2 (+2 non-prod each) |
| Scale | $500/mo | 50,000, then $0.01/min | up to 600 | 4 |

- Agent session $0.01/min (this is the agent hosting charge; no separate hosting fee listed).
- Telephony: US local number 1 free then $1.00/mo; US local inbound $0.01/min after included (Build 50 min, Ship 100, Scale 1,000); US toll-free $2.00/mo and $0.02/min; "third-party SIP minutes" (your own Twilio/Telnyx trunk) 1,000 included on Build, 5,000 on Ship then $0.004/min, 50,000 on Scale then $0.003/min. No Canada-specific rates listed.
- LiveKit Inference, per minute: STT Deepgram Nova-3 $0.0048, Deepgram Flux $0.0065, AssemblyAI Universal-Streaming $0.0025, Cartesia Ink Whisper $0.0030, Inworld STT 1 $0.0025; TTS Deepgram Aura-2 $0.0180, Cartesia Sonic 3 $0.0300, Inworld Realtime TTS 2.0 Flash $0.0090, Rime Mist v3 $0.0180; LLM per-minute examples Gemma 4 31B $0.0014, GPT-5.6 Luna $0.0008, GPT-5.4 mini $0.0030, GPT-5.5 $0.0379. The page lists many more at /pricing/inference. Units for TTS "per minute" (of call vs of generated audio) are not defined on the page [not found].
- The page's own phone-call example totals $0.0479/min (session 0.0100, telephony 0.0100, LLM 0.0014, STT 0.0075, TTS 0.0090, observability 0.0100).
- Observability: Ship 500,000 events included then $0.00003 each; session recordings 5,000 min included then $0.005/min.
- Hosted turn detector `v1` is free for agents hosted on LiveKit Cloud; for self-hosted agents there is a monthly development allowance then per-request billing; production self-hosted agents default to local `v1-mini` [doc].

Pipecat Cloud / Daily [pricing-page: daily.co/pricing/pipecat-cloud]:
- Agent hosting, per minute: agent-1x (0.5 vCPU, 1 GB) Active $0.01, Reserved $0.0005; agent-2x $0.02 / $0.001; agent-3x $0.03 / $0.0015. Reserved bills until you turn the reserved agent off.
- Telephony: PSTN dial-in/out $0.018/min (SIP included); SIP dial-in/out $0.003 to $0.02/min; SIP Refer $0.20 per event; WebSocket transport billed by your telephony provider.
- Krisp VIVA free to 10k min/mo then $0.0015/min. Recording audio $0.005/min.
- The page listed no minimums and no phone-number price. The "free tier" line was ambiguous in the fetch.

### A3. Documented limitations and cautions

LiveKit:
- Fully-featured noise cancellation (Krisp/ai-coustics via LiveKit) and the hosted turn-detector `v1` and adaptive interruption model are tied to LiveKit Cloud; self-hosting falls back to `v1-mini` and loses Krisp [doc: turn-detector, noise-cancellation].
- Agent Simulations require LiveKit Cloud [doc]. Unit tests do not (pytest/Vitest, text mode with any LLM plugin) [doc].
- Turn detector covers 14 languages; others need VAD-only [doc].
- `v1-mini` runs on the agent host CPU; docs advise compute-optimized (not burstable) instances to avoid inference timeouts [doc].
- Self-hosted SIP: signaling and a 10,000-wide RTP port range must be reachable from the internet; the page has no HA/scale guidance [doc].
- Telephony docs say provider compatibility is only tested for a listed set [doc].

Pipecat:
- WebSocket telephony: no advanced call-center features (transfers, reconnects) per docs; transfers rely on carrier controls; hang-up behavior must be disabled manually for transfers [doc].
- SIP path depends on Daily-hosted SIP/PSTN [doc].
- Server is Python only [doc/repo]. Python 3.15 unsupported [doc].
- Fast release cadence; `pipecat-ai-flows` is being migrated into core [doc]; pin versions.
- Twilio/Telnyx streams are 8 kHz 16-bit PCM; docs tell you to set audio in/out to 8000 Hz to avoid resampling [doc].

Neither framework documents inbound voicemail fallback; both only document outbound voicemail/AMD [doc].

### A4. Observations relevant to "swappable adapters"
- Both frameworks expose STT, LLM, TTS as pluggable services, and both support plain Python function tools, so server-side validation lives in your own tool code regardless of choice [doc].
- LiveKit's telephony is a separate SIP service (carrier-agnostic via trunks). Pipecat's carrier coupling is per-serializer (`TwilioFrameSerializer`, `TelnyxFrameSerializer`), which makes carrier swaps a code change [doc].

---

## B. Component models

### B1. Streaming STT

| Vendor / model | Price | 8 kHz / mu-law | Keyterms | End-of-turn | Retention | Notes |
|---|---|---|---|---|---|---|
| Deepgram Flux (`flux-general-en`, `flux-general-multi` 10 langs) | Streaming $0.0077/min PAYG, $0.0065 Growth (English) [pricing-page]. Via LiveKit Inference $0.0065 [pricing-page] | Raw `mulaw`/`alaw`/`linear16` at 8000 Hz supported [doc] | Keyterm Prompting works on Nova-3 and Flux; update mid-stream via Configure; add-on $0.0013/min PAYG ($0.0012 Growth) [doc, pricing-page]. Docs: up to 100 terms, but limit stated as 500 tokens; best practice 20-50 terms [doc] | Model-native: `eot_threshold` (0.5-1.0, default 0.7), `eager_eot_threshold` (0.3-0.9, default off; can raise LLM calls 50-70%), `eot_timeout_ms` (500-60000, default 5000). "~260 ms" end-of-turn [vendor-claimed] | `mip_opt_out=true` to exclude from model improvement; opted-out data "retained only for the duration necessary to process the request"; default participation not stated; no retention periods listed [doc] | Concurrency 150 PAYG, 225 Growth [pricing-page] |
| Deepgram Nova-3 | $0.0077/min PAYG, $0.0065 Growth [pricing-page]; LiveKit Inference $0.0048 [pricing-page] | Same | Same keyterm support | None (use Smart Turn / VAD) | Same | Vendor claim: median streaming WER 6.84% vs 14.92% next-best, 2,703 files/81.69 h across ten domains including Phone Call, competitor set not disclosed [vendor-claimed]. No telephony-only or noise-only numbers given [not found] |
| Deepgram Nova-2 phonecall | $0.35/hr (~$0.0058/min) [pricing-page, FAQ only] | English only (`nova-2-phonecall`) [doc] | Keywords feature, not keyterms [doc] | none | same | Docs do not state streaming support for the phonecall variants [not found] |
| AssemblyAI Universal-3.6 Pro Realtime (`universal-3-6-pro`, "recommended for voice agents", 32 langs) | $0.45/hr = $0.0075/min [pricing-page] | `pcm_mulaw` raw encoding accepted; sample_rate 8000-96000 [doc: WebSocket spec] | Included, up to 100 terms, updatable mid-stream [pricing-page, doc] | Punctuation/entity-aware: `min_turn_silence` and `max_turn_silence` (ms), entity-aware endpointing on by default (phone numbers, emails held open); `vad_threshold` default 0.2 [doc] | If opted out of model training: zero retention of audio and transcripts for streaming; metadata kept for logging/billing [doc] | "Voice Focus" noise suppression (near-field/far-field) available [doc]; whether it is priced separately: [not found] |
| AssemblyAI Universal-Streaming (English/Multilingual 6 langs) | $0.15/hr = $0.0025/min; keyterms +$0.04/hr on English, included on Multilingual; billed on WebSocket session duration incl. idle time [pricing-page] | same as above | up to 100 terms | confidence-threshold turn detection | same | $50 free credit; 100 new streams/min PAYG [pricing-page]. Self-hosted streaming exists but requires $50,000 upfront commitment [doc] |
| Speechmatics Real-time | Standard $0.45/hr, Enhanced $0.80/hr list [pricing-page] | Encodings/sample rates not on the end-of-turn page [not found: looked at /speech-to-text/realtime/end-of-turn] | Custom dictionary "Available", marked included [pricing-page] | `end_of_utterance_silence_trigger` 0-2 s, docs recommend 0.5-0.8 s for voice AI; `ForceEndOfUtterance` [doc] | Real-time inputs/outputs "never stored" unless you opt into model-training program (opt-in discount 33%) [pricing-page] | Free: $100 credit, 2 concurrent sessions [pricing-page] |
| OpenAI transcription | `gpt-4o-transcribe` $0.006/min, `gpt-4o-mini-transcribe` $0.003/min, `gpt-transcribe` $0.0045/min, `gpt-realtime-whisper` / `gpt-live-transcribe` $0.017/min [pricing-page] | not checked | not checked | Realtime-API turn detection: not checked | not checked | I did not open the transcription or realtime docs, so 8 kHz, keyterm (prompt) and retention behavior are [not found] for OpenAI |
| Google Cloud STT v2 | Standard recognition $0.016/min for first 500,000 min/month, falling to $0.004/min above 2M min; "with data logging" first 60 min free then $0.016/min; "without data logging" $0.024/min after 60 free min [pricing-page]. Whether the table is streaming-only was not separately confirmed | not checked (`phone_call` model exists in the standard list) [pricing-page] | not checked | not checked | Data-logging toggle changes price [pricing-page] | Not studied in depth |

Phone-call and noise claims, all [vendor-claimed]: Deepgram says Nova-3 stays accurate with distance, overlap, background noise, "Phone Call" is one of ten test domains; AssemblyAI says Voice Focus suppresses background noise and publishes English WER means of 6.3% (Universal-3.5 Pro) vs 8.6% (Universal Streaming) on public sets like CommonVoice, Earnings21, LibriSpeech (March 2026), and itself warns "public benchmarks can be misleading due to overfitting" and recommends your own evaluation [doc]. None of these are 8 kHz noisy construction-site audio.

Noise-suppression vendor numbers inside LiveKit docs (also [vendor-claimed]): on one gym-membership sample with Deepgram Nova-3, WER Krisp VIVA 11.8%, ai-coustics QUAIL_VF_S 7.1%, QUAIL_VF_L 14.3% [doc]. It is one sample; do not generalize.

### B2. Low-latency TTS

| Vendor / model | Time-to-first-audio claim | 8 kHz mu-law output | Pronunciation control | Price | Retention |
|---|---|---|---|---|---|
| Cartesia Sonic 3.6 (`sonic-3.6`, GA; snapshot `sonic-3.6-2026-08-27`; 44 languages) | "first audio in under 90ms" on cartesia.ai/sonic [vendor-claimed]; models doc gives no latency figure [not found] | WebSocket `output_format`: container `raw`, encoding `pcm_mulaw`/`pcm_alaw`/`pcm_s16le`/`pcm_f32le`, sample_rate includes 8000 [doc] | `pronunciation_dict_id` on requests; "Custom Pronunciation Dictionaries" with IPA-style examples [doc, vendor page]. Cancel by `context_id` for barge-in [doc] | 1 credit per character, ~750-800 credits per minute of audio. Plans: Pro $5 (100K credits), Startup $49 (1.25M), Scale $299 (8M); overage Pro $65, Startup $45, Scale $38 per 1M chars. Voice-agent product $0.03/min; telephony $0.014/min with Cartesia number [pricing-page]. Via LiveKit Inference: Sonic 3 $0.0300/min (Build/Ship), $0.0225 (Scale) [pricing-page] | Not stated on pricing page; SOC 2 Type II mentioned [pricing-page]. Retention terms [not found] |
| ElevenLabs Flash v2.5 (`eleven_flash_v2_5`) | "~100ms median" excluding network [vendor-claimed]; v3 Conversational "~165ms" [vendor-claimed]; v3 (non-conversational) not published; Eleven v4 Turbo "~100ms" [vendor-claimed] [doc] | `ulaw_8000`, `alaw_8000`, `pcm_8000` output formats [doc] | `pronunciation_dictionary_locators` (up to 3 per request) [doc]. Flash v2.5 does not normalize numbers by default (phone numbers, dates read poorly); normalize in your LLM or enterprise `apply_text_normalization=on` [doc] | API: Flash/Turbo $0.04, v2 Multilingual and v3 $0.08 per 1K characters (page labeling confused "per minute"); plans Starter $6, Creator $22, Pro $99, Scale $299, Business $990 [pricing-page]. Scribe v2 Realtime STT $0.22/hr [pricing-page] | `enable_logging=false` zero-retention mode, enterprise customers only [doc] |
| Deepgram Aura-2 | No latency claim on pages I read [not found: docs/tts-models] | `mulaw` and `alaw` at 8000 (default) or 16000; `linear16` 8000-48000; use `container=none` to avoid clicks on telephony [doc] | Custom pronunciation: [not found] | $0.030 per 1K chars PAYG, $0.027 Growth [pricing-page]; LiveKit Inference $0.0180/min [pricing-page] | Same Deepgram policy as STT (MIP opt-out) [doc]. Languages: en, es, de, fr, nl, it, ja; ~90 voices (my count from tables) [doc] |
| OpenAI TTS | No figures [doc]. `tts-1`, `tts-1-hd`, `gpt-4o-mini-tts` shut down 2027-01-06; recommended replacement is Realtime API `gpt-realtime-2.1-mini` [doc] | `/v1/audio/speech` formats: mp3, opus, aac, flac, wav, pcm (24 kHz); g711 not mentioned [doc] | Only prompt-style `instructions`, no dictionary [doc] | `gpt-4o-mini-tts` $0.60/M text input + $12/M audio output; `tts-1` $15/M chars; `gpt-realtime-2.1-mini` audio $10 in / $20 out per M tokens; `gpt-live-1` $0.05/min [pricing-page] | Not stated on the page [not found] |
| Rime Mist v3 | "lowest time to first audio" with no number [vendor-claimed, unquantified] | WebSocket page lists `mulaw` but default rate 24000 and no 8000 mention [doc: partial]; quickstart does not mention 8 kHz [not found] | Custom phoneme respelling in `{}` with `phonemizeBetweenBrackets`, English Mist v3 only [doc] | Mist v3 $0.030/min Flex, $0.024 Scale (~1,000 chars/min); Free: $50/month usage; Scale plan $100/mo with 20% off [pricing-page]; LiveKit Inference $0.0180/min [pricing-page] | [not found] |
| Inworld Realtime TTS-2 / TTS-2 Flash | "tens of milliseconds" to first audio [vendor-claimed, no benchmark] | [not found in docs/tts/tts] | IPA/phoneme control [not found] | Flash $15 (On-Demand), $10, $9, $8, $7 per 1M chars by plan; TTS-2 $25 to $12.50; free tier includes 70 min TTS and 400 min STT; STT-1 $0.15/hr on-demand [pricing-page] | [not found] |

### B3. Independent / reproducible benchmark sources (use cautiously)

| Source | URL | What it measures | Limits relevant to us |
|---|---|---|---|
| Artificial Analysis Speech-to-Text (AA-WER v2) [benchmark] | https://artificialanalysis.ai/speech-to-text | WER index weighted AA-AgentTalk 50% (proprietary held-out, 469 clips, ~250 min, voice-agent style single requests), VoxPopuli-Cleaned 25%, Earnings22-Cleaned 25%; also speed factor and price. Whisper-style normalizer plus phone-number-grouping rules [benchmark: methodology page] | Page does not say AgentTalk audio is telephone or its sample rate/noise. Non-streaming ranking. Top entries at fetch time: Fun-Realtime-ASR-preview 1.7%, Scribe v3 1.9%, MAI-Transcribe-2 2.0% |
| Artificial Analysis Text-to-Speech | https://artificialanalysis.ai/text-to-speech | Speech Arena preference Elo, pronunciation-robustness score (codes, emails, numbers, dates, units), price per 1M chars, throughput (chars/s) | Does NOT report time-to-first-audio; throughput is not latency. One voice per model for pronunciation scores. Eleven v4 top Elo 1338 at fetch time |
| Hugging Face Open ASR Leaderboard | https://huggingface.co/spaces/hf-audio/open_asr_leaderboard (code: https://github.com/huggingface/open_asr_leaderboard) | WER and RTFx on public English short-form, long-form (Earnings21/22, CORAAL), multilingual sets, reproducible via HF Jobs; private-set evaluation after submission [benchmark: repo README] | No 8 kHz telephony noise set identified in the README; mostly open weights, API-model evaluation has a separate path |
| TTS Arena V2 (HF Space) | https://huggingface.co/spaces/TTS-AGI/TTS-Arena-V2 | Intended: blind preference votes | The fetched page carried no methodology text, so I cannot describe it beyond "community preference arena" [not found] |
| Pipecat `stt-benchmark` | https://github.com/pipecat-ai/stt-benchmark | Referenced in Pipecat docs as source of STT P99 latency values measured at VAD `stop_secs=0.2` [doc] | I did not open the repo; unverified |

Net: I found no public benchmark that measures STT on 8 kHz noisy PSTN construction-site audio, nor a vendor-neutral TTS time-to-first-audio benchmark. Plan to build your own small test set (recorded or synthetic 8 kHz mu-law with noise, your street and product names) and run the candidate STTs against it.

---

## C. Telephony carriers and keeping the existing mobile number

### C1. Twilio vs Telnyx (US/Canada)

| Item | Twilio | Telnyx |
|---|---|---|
| Inbound per-minute, SIP trunk, US local | $0.0034 (origination) [pricing-page: SIP trunking] | "Starting at $0.0032" [pricing-page] |
| Inbound per-minute, programmable voice, US local | $0.0085 [pricing-page: voice US] | Voice API fee $0.002 on top of SIP trunk inbound $0.0032 (page's example) = $0.0052 [pricing-page: call-control] |
| Inbound toll-free | SIP trunk $0.0130 (US) [pricing-page]; programmable-voice US toll-free rate not captured [not found]; Canada PV $0.0220 | SIP trunk from $0.015 [pricing-page] |
| Number monthly | US local $1.15, toll-free $2.15; Canada local $1.15, toll-free $2.15 [pricing-page] | From $1.00 US local/toll-free; Canada number price [not found: telnyx.com/pricing/numbers] |
| Canada inbound per-minute | Programmable voice local $0.0085, toll-free $0.0220 [pricing-page]; SIP-trunk Canada rate [not found] | [not found] on pages read |
| Media streams over WebSocket | `<Stream>` Media Streams $0.0044/min [pricing-page: voice US]; Pipecat docs: 8 kHz, 16-bit | Media Streaming over WebSockets $0.0035/min; media forking $0.0025 [pricing-page: call-control]; Pipecat serializer sample uses `inbound_encoding="PCMU"` [doc] |
| SIP trunk to LiveKit | Step-by-step guide [doc: LiveKit twilio provider page]; Twilio trunk needs "Call Transfer (SIP REFER)" enabled for transfers [doc] | Step-by-step guide using FQDN connection [doc: LiveKit telnyx page] |
| SIP trunk to Pipecat | Via Daily SIP ("Daily + Twilio SIP") [doc] | Via Daily SIP [doc] |
| Call transfer fee | "Refer from Twilio" $0.10 per refer on the voice page [pricing-page; inferred, page does not use the word transfer]; SIP-trunk page lists no REFER fee | Call transfer $0.10 per invocation [pricing-page: call-control]; SIP-trunk page lists none |
| Recording | $0.0025/min + $0.0005/min per month storage; transcription $0.05/min [pricing-page] | $0.002/min, storage $0 [pricing-page] |
| Minimums | Volume discounts through sales [pricing-page] | PAYG no minimum; Growth plan $2,000/mo minimum for 15% off [pricing-page] |
| Regional | US and Canada pricing pages exist [pricing-page] | Canada [not found] on the pages read |

Note for the arithmetic: LiveKit wants a SIP trunk (cheaper at $0.0034 or $0.0032) and Pipecat's WebSocket route wants programmable voice/call control plus stream fees ($0.0129 Twilio, $0.0087 Telnyx, both US).

### C2. Keeping the existing mobile number without porting: conditional call forwarding

How it works (standardized): 3GPP TS 22.082 defines four forwarding services: CFU (unconditional), CFB (busy), CFNRy (no reply), CFNRc (not reachable). CFNRy fires only after a no-reply timer, 5 to 30 s in 5 s steps; CFU overrides CFB; registration is refused if barring of all incoming calls is on; activation uses the MMI codes of TS 22.030 [doc: ETSI TS 122 082, via search summary; I did not open the full PDF]. You activate from the phone by dialing codes; no API.

Carrier documentation found:
- Verizon (US): `*72` + 10-digit number forwards all calls; `*71` + number forwards only unanswered calls; `*73` cancels. Destination must be a 10-digit US number; international not allowed; setup is done from the handset; forwarded calls are billed as if answered on the mobile; page says nothing on ring delay, caller ID or voicemail interplay [doc: verizon.com call-forwarding FAQs].
- AT&T (US): wireless page says unconditional is `*21*` + number + `#`, cancel `#21#`. Activation codes for busy/no-answer on consumer wireless were not given; business guides conflict (`*62`, `*92`, `*90`). `*61*` and `*67*` are status checks, not activation [doc via search: att.com; the specific wireless page returned 404, so treat as partial].
- T-Mobile (US): no-reply forwarding `**61*` + number + `#` (the search summary showed `61*`; the standard form is `**61*`), cancel `##61#`; ring-time setting 5 to 30 s via `**61*<number>**<seconds>#`; `##004#` resets busy/unreachable/no-reply; destination must be a US number [doc via search: t-mobile.com self-service short codes; page itself returned 403 to direct fetch]. A community post reports a default of 20 s; unofficial.
- Rogers (Canada): busy `*67*<10-digit>#`, no reply `*61*<10-digit>#`; Rogers states conditional forwarding will not work when voicemail is activated [doc via search: rogers.com]. TELUS: `*61*` no reply, `*67*` busy, `#67#` off; a TELUS forum thread reports conditional codes silently failing [doc/forum via search]. Koodo codes `*#61#` etc. are status/disable [doc via search].

Limitations that matter for design:
1. Voicemail conflict: carrier voicemail normally sits on the same no-answer/busy forwarding slot. Setting forwarding on no-answer to the AI number replaces voicemail for those calls; Rogers explicitly says conditional forwarding does not work while its voicemail is activated [doc]. The AI line must therefore provide the voicemail fallback itself. Test per carrier.
2. Ring timer is carrier-controlled: 5 to 30 s in the standard [doc]. A 4-ring default is typical but carrier-specific; the person's phone ring time determines how long the caller waits before the AI answers.
3. Caller ID: with `<Dial>`-style forwarding Twilio passes the original caller as caller ID by default [doc via search: Twilio docs]. For forwarded INBOUND calls, Twilio exposes `ForwardedFrom`, but "Not all carriers support passing this information," so it may be absent, and the app must not depend on it [doc: Twilio voice request parameters]. I did not find equivalent LiveKit documentation of diversion headers: the dispatch-rule page names only `sip.trunkPhoneNumber`, and says nothing on Diversion/forwarded-from [not found]. Consequence: the AI may not be able to tell it was reached via forwarding vs a direct call to the AI number; the original caller's number is usually preserved on forwarded calls, but verify per carrier with a test call.
4. Destination restrictions: US carriers require a US (10-digit) destination; international numbers not allowed [doc: Verizon, T-Mobile]. Canada: forwarding to a US number is a cross-border question, check with carrier [not found].
5. Billing: forwarded calls billed to the subscriber as if answered (Verizon) [doc], so the business's mobile plan minutes are consumed in addition to the AI carrier's inbound minutes.
6. Setup and management happen from the handset; Twilio's Lookup API can only inspect unconditional forwarding for major UK carriers, so you cannot programmatically verify US conditional-forwarding state [doc via search: Twilio Lookup Call Forwarding].
7. Reliability: a TELUS forum thread describes conditional codes silently stopping [forum].
8. Alternative: port the number to Twilio/Telnyx for full control; I did not research port timelines or fees (Telnyx porting fee [not found]).

---

## D. All-in cost per minute (one sensible cascade, US, USD)

### D0. Configuration and assumptions

Stack: carrier (Twilio or Telnyx) + framework hosting + Deepgram Flux STT with keyterms + small fast LLM + TTS (Cartesia Sonic; Inworld Flash as cheaper variant).
Per-call-minute convention: STT billed on the whole call duration (continuous stream); TTS billed on characters actually spoken.
[assumption] Agent speaks 50% of the call time. [assumption] 775 characters per minute of Cartesia audio (midpoint of the vendor's 750-800 credits/min) [pricing-page]; ~1,000 chars/min for Inworld [pricing-page]. [assumption] LLM cost uses LiveKit's published per-minute estimate for GPT-5.4 mini ($0.0030/min), whose token assumptions are not stated [pricing-page]; your real number depends on prompt size and tool calls and must be measured. Self-hosting server cost uses a placeholder of $20-40/month for a small VM [assumption, not researched or cited; replace with a real quote].
Volume scenarios: low 10 calls/day x 2 min x 30 days = 600 min/mo; mid 35 x 4 x 30 = 4,200; high 60 x 6 x 30 = 10,800. Concurrency is a few calls, below all plan limits.

### D1. Vendor cloud: LiveKit Cloud (Ship) + Twilio SIP trunk + LiveKit Inference

Per minute at list overage rates [pricing-page]:
- agent session $0.0100 + LiveKit third-party SIP $0.0040 + Twilio SIP origination $0.0034 + STT Flux via Inference $0.0065 + LLM $0.0030 + TTS Cartesia Sonic 3 via Inference $0.0300 = **$0.0569/min**.
- With TTS = Inworld Realtime TTS 2.0 Flash via Inference $0.0090: 0.0100+0.0040+0.0034+0.0065+0.0030+0.0090 = **$0.0359/min**.
- Keyterms: Inference Flux price shown without a keyterm add-on; whether keyterms cost extra there is [not found].

Monthly (Ship $50 base, includes 5,000 session minutes and 5,000 third-party SIP minutes; plus $1.15 Twilio number):
- Mid, 4,200 min: 50 + 4,200 x (0.0034 + 0.0065 + 0.0030 + 0.0300) + 1.15 = $231.33, i.e. $0.055/min; with Inworld TTS $143.13, $0.034/min.
- High, 10,800 min: session and SIP overage 5,800 x ($0.01 + $0.004) = $81.20 on top; total $595.67 ($0.055/min); Inworld variant $368.87 ($0.034/min).
- Low, 600 min: Build plan (free) fits (1,000 session min, 5 concurrent, 1 deployment, no non-production deployment): 600 x 0.0429 + 1.15 = $26.89, i.e. $0.045/min (plan limits make a staging deployment impossible on Build; Ship at $50 would give $76.89 total, $0.128/min).

### D2. Self-hosted framework: Pipecat on a small VM + Telnyx WebSocket + direct vendors

Per minute [pricing-pages]:
- Telnyx inbound SIP trunk $0.0032 + Voice API $0.002 + media streaming $0.0035 = $0.0087.
- Deepgram Flux PAYG $0.0077 + keyterm add-on $0.0013 = $0.0090 (Growth: 0.0065 + 0.0012 = 0.0077).
- LLM $0.0030 (assumption above).
- TTS Cartesia at Startup overage $45/1M chars: 45e-6 x 775 chars x 0.5 speech share = $0.0174.
- Sum = 0.0087 + 0.0090 + 0.0030 + 0.0174 = **$0.0381/min** before hosting. With 100% speech share (upper bound): $0.0556.
- Hosting: $20-40/month [assumption] adds $0.034 to $0.067/min at 600 min, $0.005 to $0.010 at 4,200, $0.002 to $0.004 at 10,800.
- Totals incl. $1 number: low 600 min $43.9 to $63.9 ($0.073 to $0.107/min); mid 4,200 min $181 to $201 ($0.043 to $0.048/min); high 10,800 min $433 to $453 ($0.040 to $0.042/min).
- Same stack with Twilio programmable voice + Media Streams: $0.0129 carrier, total $0.0423/min before hosting.
- Same stack with Inworld Flash On-Demand $15/1M chars: TTS ~$0.0075/min, subtract ~$0.0099 from the totals.

### D3. Self-hosted LiveKit (server + SIP + agents) on your own VM
- No per-minute framework charge (Apache-2.0). Carrier cost is a plain SIP trunk (Twilio $0.0034 or Telnyx $0.0032 per min, inbound local, US) [pricing-page].
- Per minute excluding hosting = 0.0034 + 0.0090 (Deepgram direct incl. keyterms) + 0.0030 + 0.0174 = **$0.0328/min** (Telnyx: $0.0326).
- Not included on self-host: LiveKit-managed Krisp/ai-coustics noise cancellation (Cloud only; ai-coustics usable with own key), hosted turn-detector `v1` (falls back to local `v1-mini`), LiveKit Agent Simulations (Cloud only) [doc]. If you wanted Krisp via LiveKit Cloud's NC while self-hosting agents, the docs say audio must transit LiveKit Cloud [doc].
- Plus your own VM and ops time [assumption: $20-40/month].

### D4. Vendor cloud: Pipecat Cloud
- Agent hosting: agent-1x Active $0.01/min. Plus Telnyx WS carrier $0.0087, STT $0.0090, LLM $0.0030, TTS $0.0174 = **$0.0481/min**.
- Reserved agent to avoid cold starts: $0.0005/min x 60 x 24 x 30 = $21.60/month per reserved 1x agent [pricing-page arithmetic].
- Using Daily PSTN dial-in instead of Telnyx: $0.018/min carrier (SIP included) [pricing-page], giving $0.0574/min, with Daily-provided SIP REFER at $0.20 per transfer.
- Krisp VIVA free to 10k min/mo then $0.0015/min [pricing-page].

### D5. Summary

| Config | $/min before fixed fees | Fixed monthly | Mid-volume (4,200 min) all-in |
|---|---|---|---|
| LiveKit Cloud Ship + Twilio SIP + Cartesia | 0.0569 (at overage), 0.0429 with included minutes | $50 + $1.15 | $231 ($0.055/min) |
| LiveKit Cloud Ship + Twilio SIP + Inworld Flash TTS | 0.0359 (0.0219 with included minutes) | $51.15 | $143 ($0.034/min) |
| Self-host Pipecat + Telnyx WS + Deepgram + Cartesia | 0.0381 | $21-41 | $181-201 ($0.043-0.048/min) |
| Self-host LiveKit + SIP trunk + Deepgram + Cartesia | 0.0328 | $21-41 [assumption] | about $159-179 |
| Pipecat Cloud + Telnyx WS | 0.0481 | $1, plus $21.60 if 1 reserved agent | $203 to $225 |

The largest line items are TTS (about 30 to 55% of per-minute cost) and STT; carrier and framework fees are each under 25%. Differences between hosting models are small compared with the TTS vendor choice and the LLM token budget, which I did not measure. Excluded from all arithmetic: recording, taxes, regulatory fees, SMS, Canadian rates, call-transfer fees, observability, LLM caching, per-call tool/API costs, any Cartesia/Deepgram plan fees beyond what is stated.

---

## Sources (all fetched 2026-11-12)

Frameworks, repos:
- https://github.com/livekit/agents, https://github.com/livekit/agents-js, https://github.com/livekit/livekit, https://github.com/livekit/sip (via GitHub API: releases, tags, license)
- https://github.com/pipecat-ai/pipecat, https://github.com/pipecat-ai/pipecat-flows, https://github.com/pipecat-ai/smart-turn (GitHub API + raw README)
- https://pypi.org/pypi/livekit-agents/json, https://pypi.org/pypi/pipecat-ai/json, https://pypi.org/pypi/pipecat-ai-flows/json; https://www.npmjs.com/package/@livekit/agents (via `npm view`)

LiveKit docs/pricing:
- https://livekit.com/pricing (redirected from livekit.io/pricing)
- https://docs.livekit.io/llms.txt and section indexes: /testing/llms.txt, /telephony/llms.txt, /agents/llms.txt, /deploy/llms.txt
- https://docs.livekit.io/agents/start/telephony/ ; https://docs.livekit.io/agents/logic/turns/ ; https://docs.livekit.io/agents/logic/turns/turn-detector.md ; https://docs.livekit.io/agents/logic/turns/tuning.md
- https://docs.livekit.io/testing/unit-tests.md ; https://docs.livekit.io/testing/simulations.md ; https://docs.livekit.io/testing/observability/data.md
- https://docs.livekit.io/telephony/features/dtmf.md ; https://docs.livekit.io/telephony/features/transfers/cold.md ; https://docs.livekit.io/telephony/features/answering-machine-detection.md ; https://docs.livekit.io/telephony/start/providers/telnyx.md ; https://docs.livekit.io/telephony/start/providers/twilio.md ; https://docs.livekit.io/telephony/accepting-calls/dispatch-rule.md
- https://docs.livekit.io/transport/media/noise-cancellation.md ; https://docs.livekit.io/transport/self-hosting/sip-server/ ; https://docs.livekit.io/deploy/custom/deployments.md

Pipecat docs/pricing:
- https://docs.pipecat.ai/llms.txt ; https://docs.pipecat.ai/pipecat/learn/speech-input.md ; /pipecat/fundamentals/metrics.md ; /pipecat/fundamentals/interruptions.md ; /pipecat/fundamentals/voicemail.md ; /pipecat/telephony/overview.md ; /pipecat/telephony/twilio-websockets.md ; /pipecat/telephony/telnyx-websockets.md ; /pipecat/evals/overview.md ; /pipecat/flows/introduction.md ; /pipecat/features/krisp-viva.md ; /overview/cloud.md ; /api-reference/server/utilities/dtmf-aggregator.md
- https://www.daily.co/pricing/pipecat-cloud/

STT:
- https://deepgram.com/pricing ; https://developers.deepgram.com/docs/flux/quickstart ; /docs/models-languages-overview ; /docs/keyterm ; /docs/the-deepgram-model-improvement-partnership-program ; https://deepgram.com/learn/introducing-nova-3-speech-to-text-api
- https://www.assemblyai.com/pricing ; https://www.assemblyai.com/docs/streaming/universal-streaming ; /docs/streaming/turn-detection.md ; /docs/data-retention-and-model-training.md ; /docs/streaming/benchmarks.md ; /docs/streaming/voice-focus.md ; /docs/streaming/self-hosted-streaming.md ; /docs/streaming/api-spec/streaming-websocket.md ; /docs/llms.txt
- https://www.speechmatics.com/pricing ; https://docs.speechmatics.com/speech-to-text/realtime/end-of-turn
- https://developers.openai.com/api/docs/pricing (redirected from platform.openai.com/docs/pricing)
- https://cloud.google.com/speech-to-text/pricing (parsed from raw HTML)

TTS:
- https://cartesia.ai/pricing ; https://cartesia.ai/sonic ; https://docs.cartesia.ai/build-with-cartesia/tts-models/latest ; https://docs.cartesia.ai/api-reference/tts/websocket
- https://elevenlabs.io/pricing/api ; https://elevenlabs.io/docs/overview/models ; https://elevenlabs.io/docs/api-reference/text-to-speech/convert
- https://developers.deepgram.com/docs/tts-models ; /docs/tts-media-output-settings
- https://developers.openai.com/api/docs/guides/text-to-speech
- https://rime.ai/pricing ; https://docs.rime.ai/api-reference/endpoint/websockets-json ; https://docs.rime.ai/api-reference/quickstart
- https://inworld.ai/pricing ; https://docs.inworld.ai/tts/tts

Benchmarks:
- https://artificialanalysis.ai/speech-to-text ; https://artificialanalysis.ai/speech-to-text/methodology ; https://artificialanalysis.ai/text-to-speech
- https://huggingface.co/spaces/hf-audio/open_asr_leaderboard ; https://raw.githubusercontent.com/huggingface/open_asr_leaderboard/main/README.md ; https://huggingface.co/spaces/TTS-AGI/TTS-Arena-V2 (no methodology text retrievable)

Carriers and forwarding:
- https://www.twilio.com/en-us/sip-trunking/pricing/us ; https://www.twilio.com/en-us/voice/pricing/us ; https://www.twilio.com/en-us/voice/pricing/ca ; https://www.twilio.com/docs/voice/twiml (ForwardedFrom parameter)
- https://telnyx.com/pricing/elastic-sip ; https://telnyx.com/pricing/call-control ; https://telnyx.com/pricing/numbers
- https://www.verizon.com/support/call-forwarding-faqs/
- AT&T: https://www.att.com/support/article/wireless/KM1008672/ returned 404; AT&T content came from web search result summaries (att.com wireless support, att.com/ecms feature_access_codes.pdf) and was NOT opened directly
- T-Mobile: https://www.t-mobile.com/support/plans-features/call-forwarding returned 403; content from search summary of https://www.t-mobile.com/support/plans-features/self-service-short-codes (not opened directly)
- Rogers https://www.rogers.com/support/mobility/use-call-forwarding and TELUS https://conseils.telus.com/en/support/article/call-forward-mobile (via search summaries, not opened directly)
- ETSI TS 122 082: https://www.etsi.org/deliver/etsi_ts/122000_122099/122082/19.00.00_60/ts_122082v190000p.pdf (via search summary, not opened)
- Twilio forwarding/caller-ID behavior: https://www.twilio.com/docs/studio/tutorials/how-to-forward-calls and https://www.twilio.com/docs/lookup/v2-api/call-forwarding (via search summaries)

## What I could not verify (consolidated)
- Inbound voicemail fallback as a built-in feature in either framework (only outbound AMD/voicemail detection found).
- Pipecat equivalent of LiveKit's "resume after false interruption"; Pipecat Evals audio mode; a Node server option for Pipecat.
- LiveKit SIP release date; whether LiveKit Inference Flux price includes keyterms; whether LiveKit's per-minute TTS unit is call-minute or audio-minute.
- OpenAI transcription 8 kHz/keyterm/retention behavior; Google STT streaming specifics, 8 kHz, retention; Speechmatics 8 kHz encodings.
- TTS time-to-first-audio under 8 kHz: only vendor marketing figures (Cartesia under 90 ms, ElevenLabs ~100 ms, Inworld "tens of ms"); Deepgram Aura-2 and Rime gave no number; retention terms for Cartesia, Rime, Inworld, OpenAI TTS.
- Canada: Telnyx Canada rates/numbers; Twilio SIP-trunk Canada inbound rate.
- Exact current AT&T consumer-wireless busy/no-answer codes, T-Mobile exact code form (search summary lost an asterisk), and whether conditional forwarding preserves original caller ID on each Canadian/US carrier; ring-time defaults per carrier.
- Any public benchmark of STT on 8 kHz noisy phone audio; TTS Arena methodology.
- VM hosting cost (placeholder only); real LLM cost per minute (LiveKit's estimate only).
