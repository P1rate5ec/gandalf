# Speech-to-speech models and hybrid voice architectures for a phone receptionist (state as of 2026-11-13)

Method note: WebFetch returns a small-model extract of each page, and WebSearch returns model-written summaries of results. Numbers are as extracted. Items tagged [vendor-stated] come from the vendor; [third-party] from blogs or aggregators; [peer-preprint] from arXiv. Prior local notes (2026-11-12) already cover OpenAI Realtime/GPT-Live SIP, pricing, Gemini Live basics, Nova Sonic, Grok and platform pricing; this file adds only what is new, deeper or contradicting. About 20 tool calls were used, so some sub-questions are thin (marked Gaps).

## 1. Which architecture sounds most natural today: speech-to-speech, cascade or hybrid?

### Takeaway
No independent 2026 evaluation shows speech-to-speech (S2S) clearly beating a well-built cascade on human preference. The closest blind test (Artificial Analysis Speech Agent Arena, 2026-08-24) ranks a Gemini S2S model first, but a cascaded ElevenLabs Agents setup sits within roughly 7 Elo of GPT-Realtime (Aug 2025) and above GPT-Realtime-2 High, and it has far higher task success than the top-preference model. Preference tracks response speed more than architecture. Full-duplex benchmarks (turn-taking, interruption) favour the newest full-duplex S2S model (OpenAI GPT-Live-1), but these are vendor-reported.

### Cited Findings
- Speech Agent Arena (Artificial Analysis, 2026-08-24): paid screened participants hold live conversations with two hidden systems and pick one; Elo from pairwise votes; 15 agentic and 20 non-agentic scenarios. Preference Elo: Gemini 3.1 Flash Live Preview Minimal 1,046; same model High 1,014; GPT-Realtime-1.5 1,000; GPT Realtime (Aug 2025) 944; ElevenLabs Agents (cascaded: Scribe v2 Realtime, GPT-4o Mini, Eleven v3) 937; GPT-Realtime-2 High 914; Qwen Audio 3.0 Realtime Plus 699. — [Artificial Analysis](https://artificialanalysis.ai/articles/announcing-the-speech-agent-arena)
- Same arena: Task Success Rate (agentic only) Gemini 3.1 Flash Live Minimal 74.6% (top Elo, lowest listed); GPT Realtime Aug 2025 89.4%; ElevenLabs cascaded 90.5%; GPT-Realtime-2 High 89.8%; GPT-Realtime-2.1 High 91.5%; Grok Voice Think Fast 2.0 High 94.7%. Preference rose as time-to-first-audio fell (Gemini Minimal 0.96 s; GPT-Realtime-2 High 1.14 s; Qwen 1.54 s). Reviewers said preferred models responded fast, sounded more natural, had fewer audio artifacts; the article notes some conversations sounded successful although the required tool call failed. — [Artificial Analysis](https://artificialanalysis.ai/articles/announcing-the-speech-agent-arena)
- Scale AI Voice Showdown (published 2026-03-20, data to 2026-03-18): blind arena on real human speech, 60+ languages, under 5% of prompts get a second model. Speech-in/speech-out standings: Gemini 2.5 Flash Audio 1060, GPT-4o Audio 1059, Grok Voice 1024, Qwen 3 Omni 1000, GPT Realtime 962, GPT Realtime 1.5 920. GPT Realtime 1.5 replied in English to non-English prompts about 20% of the time and its losses were 51% audio understanding. Interruptions and overlapping speech not yet measured; a Full Duplex mode "in development". — [VentureBeat](https://venturebeat.com/data/scale-ai-launches-voice-showdown-the-first-real-world-benchmark-for-voice-ai)
- Full-Duplex-Bench-v3 (April 2026, NTU and NVIDIA, work in progress, tool use under real disfluent speech): six configurations (GPT-Realtime, Gemini Live 2.5, Gemini Live 3.1, Grok, Ultravox v0.7, and a cascade Whisper -> GPT-4o -> TTS). GPT-Realtime best Pass@1 0.600; Gemini Live 3.1 fastest 4.25 s; cascade slowest at 10.12 s but a perfect turn-take rate; self-correction handling and multi-step reasoning were the most consistent failures. No system led on everything. — [arXiv 2604.04847](https://arxiv.org/abs/2604.04847)
- OpenAI-published figures relayed by a voice-agent vendor blog (Famulor, undated; source GPT-Live-1 announcement, I did not open OpenAI's page): GPT-Live-1 vs GPT-Realtime-2.1 vs GPT-Realtime-2: Tau3-Voice Pass@1 86.2% / 45.7% / 42.4%; Full Duplex Bench v1.5 interactivity 80.1 / 45.4 / 47.8; v1 turn-taking latency 0.798 s / 1.410 s / 1.630 s; FDB v3 tool calling 87% / 60% / 58%. Note GPT-Live's number used a hosted backend model ("Astra", medium). [vendor-stated, relayed by third party] — [Famulor](https://www.famulor.io/blog/famulor-full-duplex-gpt-live-voice-ai-benchmarks)
- Independent GPT-Live-1 test on the ChatGPT iPhone app (2026-07-09; one device, n=30 per condition, artificial-mouth playback): median response latency 205 ms faster than Advanced Voice; rejected 30 of 30 background-speech false interruptions (Advanced stopped for 20); but 498 ms slower to go silent when truly interrupted; at 10% packet loss lost 314 ms (Advanced 2,448 ms); answered background voices in 4 of 30 windows. Not telephony, not API. — [Agora blog](https://prod.agora.io/en/blog/openai-didnt-publish-gpt-lives-latency-so-we-measured-it)
- Sierra tau-voice (2026-05-01): realtime models went from about 30% pass@1 (gpt-realtime-1.0, Aug 2025) to about 67% (xAI grok-voice-think-fast-1.0, Apr 2026); text reasoning ceiling about 85%; GPT-4.1 text baseline 54%; voice retains roughly 79% of text capability. All providers scored lower under accents, noise, telephony compression and dropped frames. Sierra says cascades are supported by the framework but no head-to-head published. Benchmark is English only and does not score speech quality. — [Sierra](https://sierra.ai/blog/tau-voice-benchmarking-real-time-voice-agents-on-real-world-tasks)
- A text-to-speech-only listening test (Askable VOICE-H, July 2026): listeners preferred emotional fit over realism and marked down over-theatrical voices; human speech ranked second behind a Gemini voice. Tests TTS voices, not full agents. [third-party news summary, not opened] — [eCommerceNews](https://e-commerce.news/story/ai-voices-beat-humans-on-emotion-in-askable-benchmark)
- Full-duplex open models: NVIDIA PersonaPlex-7B-v1 (2026-01-15) and OpenBMB MiniCPM-o 4.5; Kyutai Moshi (July 2024) has no announced direct successor found; Kyutai's 2026 lineup is Unmute (adds voice to any text LLM), Kyutai TTS, Pocket TTS, Hibiki(-Zero). [third-party] — [Coval/Kyutai](https://www.coval.dev/blog/the-future-of-speech-to-speech-ai-inside-gradium-and-kyutai-s-approach-to-full-duplex-conversation)

### Inferences
- "Most natural" depends on what is measured: top blind-test preference (Gemini S2S) correlates with speed and low artefacts, not with S2S per se, and it came with the worst task success among listed models. A cascade with a good expressive TTS is within the noise of mid-ranked S2S models in the only blind agent arena found.
- None of the independent tests is on 8 kHz phone audio, so none settles the phone-receptionist case.
- Backchannels and laughter: no independent benchmark found that isolates them; they appear only as vendor features (see ElevenLabs expressive mode, section 6).

### Gaps
- No blind phone-audio (8 kHz) comparison of S2S vs cascade found. No benchmark isolating backchannel or laughter quality found. Artificial Analysis table has missing cells; I could not see the full leaderboard. Scale's Full Duplex mode results not found. Standing of GPT-Live-1 in the arenas not found.

## 2. Current realtime models: availability, phone support, tools, languages, price, latency (new vs prior notes)

### Takeaway
The market has moved to reasoning-capable realtime models and a "voice front-end plus delegated backend" split (GPT-Live). Prior notes cover OpenAI, Gemini, Nova, Grok pricing and SIP; additions here are measured latency, task success, Hume, Sesame, Ultravox, Nova pricing estimate and ElevenLabs Realtime.

### Cited Findings
- Coval 30-day voice-to-voice latency (last run 2026-08-27): GPT Realtime 2 1,332 ms, Gemini 3.1 Flash Live Preview 1,340 ms; instruction adherence 50% and 56% respectively. Methodology differs from OpenAI's. [third-party, via Famulor] — [Famulor](https://www.famulor.io/blog/famulor-full-duplex-gpt-live-voice-ai-benchmarks)
- Cost per hour of input audio in the arena: Gemini 3.1 Flash Live Minimal $1.50; GPT-Realtime-2.1 High $10.75; Grok Voice Think Fast 2.0 $4.80 (equals $0.08/min). — [Artificial Analysis](https://artificialanalysis.ai/articles/announcing-the-speech-agent-arena)
- Dialpad paper (May 2026): converting text tool benchmarks to speech lowers scores by 1.8 to 4.8 points on Confetti; Gemini-3.1-Flash-Live best on Confetti (70.4), GPT-Realtime-1.5 best on When2Call (71.9); degradations mostly misheard argument values. — [arXiv 2605.15104 (via search summary)](https://arxiv.org/html/2605.15104)
- Amazon Nova 2 Sonic: token-priced on Bedrock, $3.00 per 1M speech input and $12.00 per 1M output per one developer summary (read 2026-10-20); about $0.015/min is a third-party estimate; one listing shows $4/$15 (conflict, check AWS). Integrates with Amazon Connect, Vonage, Twilio, AudioCodes per AWS. Connect per-minute charges not found. — [AWS announcement](https://aws.amazon.com/about-aws/whats-new/2025/12/amazon-nova-2-sonic-real-time-conversational-ai); [techplained](https://www.techplained.com/amazon-nova-2)
- Hume EVI: phone calling is inbound only, via your own Twilio number and a webhook; third-party trackers list EVI 3 overage $0.07/min (Starter) falling to $0.04 (Business) and EVI 4 Mini about half; one tracker says the public pricing page was removed Oct 2026; unverified against Hume. — [Hume docs](https://dev.hume.ai/docs/empathic-voice-interface-evi/phone-calling); [usagepricing](https://www.usagepricing.com/blueprint/activity/hume-ai-2026-10-15-pricing-page-removed)
- Sesame: only the open-weight CSM-1B (text-to-speech checkpoint) is reachable by API (OpenRouter listing, $7 per 1M characters, released there 2026-04-23); no public API for the app's conversational model found; a claim of an updated CSM on 2026-10-06 is single-sourced. — [OpenRouter](https://openrouter.ai/sesame/csm-1b); [Orca comparison](https://www.orcarouter.ai/blog/rime-prism-vs-sesame-preview)
- Ultravox (v0.7 benchmarked): open model takes speech and text and outputs text; the hosted service adds speech synthesis, tools and telephony; about $0.05/min model layer per aggregators; unconfirmed claim it was acquired by Inworld. [third-party] — [Ultravox site](https://www.ultravox.ai); [rywalker](https://rywalker.com/research/ultravox)
- ElevenLabs "Eleven Realtime v1 Mini / Max" are models used when an agent's Voice mode is "Realtime"; Mini default "lowest latency and cost", Max "reasons before it responds"; tools and knowledge base work as in Custom mode; not usable with a custom LLM or Bedrock; Mini unavailable under Zero Retention or HIPAA; transfers only between Realtime agents; rollout gradual per workspace; language list and transcript fidelity not on the page. — [ElevenLabs docs](https://elevenlabs.io/docs/eleven-agents/customization/realtime-models.md)
- Kyutai Moshi and Meta/Microsoft: no production telephony-ready API found for Moshi; Microsoft offering is Azure Voice Live (in prior notes). No Meta realtime voice API found. — see Gaps.

### Inferences
- Gemini 3.1 Flash Live is the cheapest strong S2S candidate (about $1.50/h input audio) but has no native SIP (prior notes) and the lowest arena task success; GPT-Realtime-2.1 and Grok Voice have the highest listed task success.
- Sesame and Moshi are not usable for a phone receptionist by API today.

### Gaps
- Per-minute prices for Hume (current), Vertex Gemini Live, Nova on Connect, ElevenLabs token costs per call. Languages per model not collected. Meta offerings not found. Microsoft beyond Voice Live not searched.

## 3. Verbatim control: can the app make the model say an exact string, and is the transcript exact?

### Takeaway
Still true as of late 2026: no major native S2S model guarantees exact spoken output. OpenAI says so for GPT-Live in plain words; LiveKit says realtime models have no say-from-script method and full-duplex models cannot speak a script word for word; community reports show even "repeat this phrase" instructions regressed on gpt-realtime-1.5. The documented remedy is a separate TTS for exact lines (half-cascade or application-controlled playback).

### Cited Findings
- OpenAI GPT-Live: `session.commentary.append` text is "trained to paraphrase"; for exact wording use application-controlled playback; an acknowledgement does not confirm speech or playback; "transcripts may contain mistakes"; send a booking confirmation only after the backend succeeds, and check both that the action completed and that the expected spoken result was played because "the backend can finish while the spoken answer is interrupted". — [OpenAI live-delegation](https://developers.openai.com/api/docs/guides/live-delegation) (also in prior note section 1.8)
- LiveKit docs: "Realtime models don't offer a method to directly generate speech from a text script, such as with the `say` method"; `generate_reply(instructions=...)` output "isn't guaranteed to precisely follow any provided script"; full-duplex models "can't speak a script word for word, so scripted speech needs a separate TTS." — [LiveKit realtime docs](https://docs.livekit.io/agents/models/realtime/)
- LiveKit documents the "realtime hybrid" (half-cascade): the realtime model runs with text-only response modality and a configured TTS speaks; the model "still hears prosody and emotional cues in user speech"; tradeoff is operating both a realtime model and a TTS, closer to a pipeline. — [LiveKit realtime docs](https://docs.livekit.io/agents/models/realtime/)
- OpenAI API allows one output modality per response (["text"] or ["audio"]), so a hybrid is text response plus separate TTS. [third-party summary of Pipecat reference] — [Pipecat OpenAI reference](https://docs.pipecat.ai/api-reference/server/services/s2s/openai.md)
- Community report: a `response.create` instruction to repeat a phrase worked on gpt-realtime but was ignored on gpt-realtime-1.5; workaround session.update then blank response.create; another report of extra unwanted speech with "say only Hello". Not official, anecdotal. — [OpenAI community](https://community.openai.com/t/repeat-phrase-instructions-broken-in-gpt-realtime-1-5/1379147)
- Gemini native-audio: audio-only output; text exists only via opt-in transcription (prior notes); a Google forum thread requests hybrid text plus audio output, suggesting it was not available. [third-party forum] — [Google AI forum](https://discuss.ai.google.dev/t/live-text-modality-for-stt/118142)
- ElevenLabs Agents: `first_message` is the verbatim opening line (API reference); a March 2026 changelog describes a workflow node whose "say" payload has a `literal` (static text) variant versus a `prompt` (LLM-generated) variant. Whether transcripts store exactly what was synthesized: not found. — [ElevenLabs API reference/changelog via search](https://elevenlabs.io/docs/changelog/2026/3/2/llms.txt)
- ElevenLabs custom LLM page: server must return SSE from `/v1/chat/completions` or `/v1/responses`; supports streaming filler chunk ending in "... "; no method to force exact text, no statement on transcripts or what was actually spoken when interrupted. — [ElevenLabs custom LLM](https://elevenlabs.io/docs/eleven-agents/customization/llm/custom-llm)
- Observability guidance: transcripts alone hide sequence; keep timestamps for speech, turn commitment, tool calls, synthesis, playback and interruption; match spoken status to actual state ("I'm checking" vs "It's booked"). — [AAIF Voice Agents Forum, 2026-10-29](https://aaif.io/blog/where-voice-agents-fail-in-production-part-2-tools-recovery-and-observability)
- Hume `assistant_input` / say-exact in EVI, Grok, Nova Sonic, Moshi: not found (Hume overview fetch returned the wrong product page).

### Inferences
- For prices, times, read-backs and outcome lines, the only documented guaranteed route is text -> TTS under application control; a native S2S voice must be paired with a TTS in a similar voice, or the S2S model must be bypassed for those lines.
- The earlier cascade decision's premise (vendor says output not guaranteed to match supplied text) still holds and is now corroborated by a framework (LiveKit) as well.

### Gaps
- Whether any vendor exposes pre-playback text for S2S audio (none found). Nova Sonic, Grok, Hume say-exact behaviour not verified.

## 4. Hybrid designs in production: who does it, what goes wrong

### Takeaway
Three hybrid patterns exist: (a) half-cascade (S2S model listens, text out, separate TTS speaks), (b) cascade with the TTS vendor's own turn-taking and expressiveness (ElevenLabs Agents), (c) thinker/talker (GPT-Live delegates reasoning/tools to a backend model while a voice model speaks). I found vendor documentation for all three but little named-company evidence of success or of failure modes; mismatch and double-speak risks are inferences.

### Cited Findings
- Half-cascade documented by LiveKit (above); Ultravox is structurally a half-cascade (speech in, text out, TTS added by hosted service). — [LiveKit](https://docs.livekit.io/agents/models/realtime/); [Ultravox](https://www.ultravox.ai)
- Industry articles describe hybrids sitting between the two; "half-cascade" listens natively and replies as text through a separate TTS; one source says cascade can say legal lines word for word; another says S2S entity accuracy (names, numbers, codes) is measurably worse than dedicated STT. [vendor blogs, directional] — [JustCall](https://justcall.io/blog/speech-to-speech-vs-cascaded-voice-agents.html); [Deepgram](https://deepgram.com/blog/speech-to-speech-vs-cascade-voice-agent-architecture.md)
- GPT-Live is a thinker/talker split: voice model speaks and fills ("let me check that") while a backend model (GPT-5.5 in the Agora test) works; first audible response arrives early while the substantive answer is delayed; holding a backend result does not pause speech, so checks must be built into the audio path (prior note 1.8). — [Agora blog](https://prod.agora.io/en/blog/openai-didnt-publish-gpt-lives-latency-so-we-measured-it)
- ElevenLabs Agents' arena entry is a cascade (Scribe v2 Realtime + GPT-4o Mini + Eleven v3) with its own turn-taking model; v3 Conversational reportedly launched in ElevenAgents Feb 2026 with turn-taking on by default and Expressive Mode tags ([laughs], [sighs]); tags affect about 4 to 5 words; v3 Conversational does not preserve professional voice clones well; more than 70 languages vs about 32 for Flash. [third-party and non-English docs pages; ElevenLabs blog URL 404] — [ElevenLabs expressive mode (ja)](https://elevenlabs.io/docs/ja/eleven-agents/customization/voice/expressive-mode)
- Framework tool behaviour on interruption: LiveKit tool code keeps running by default after an interruption; Pipecat cancels in-flight function calls by default; neither guarantees the external operation is stopped. — [AAIF](https://aaif.io/blog/where-voice-agents-fail-in-production-part-2-tools-recovery-and-observability)
- Pipecat and LiveKit both integrate Ultravox, Gemini Live, OpenAI Realtime; Pipecat-specific "say" mechanism for realtime models: not verified. — [Pipecat/Ultravox](https://www.ultravox.ai/blog/introducing-the-ultravox-integration-for-pipecat)

### Inferences
- Voice mismatch: an S2S model's built-in voices differ from any external TTS, so mixing both in one call changes timbre unless the entire call uses the TTS (half-cascade) — hence half-cascade, not "S2S for chat, TTS for exact lines", is the only no-mismatch hybrid. This is my reasoning, not sourced.
- Double-speak and latency jumps are plausible when an S2S model and a TTS both speak around a tool call; no source reported them directly.

### Gaps
- No named company reported publicly as running S2S-for-chat plus TTS-for-exact-lines. No Vapi/Retell mixed-mode evidence beyond prior notes (Vapi disables classic tool messages on GPT-Live). Retell lists GPT Realtime, Grok Voice, GPT-Live as selectable (prior notes).

## 5. Tool-heavy use: reliability and failure modes

### Takeaway
Tool calling in voice is measurably worse than text and improving fast; failure modes are misheard arguments, late or lost tool calls on interruption, and the model claiming success without a tool call. Leading guidance is server-side validation, idempotency and state-based spoken status. No source from a leading agent company says S2S is safe for transactional calls without such guards.

### Cited Findings
- Sierra: voice models now retain about 79% of text pass@1 on tau-voice; all providers degrade under noise and telephony compression. — [Sierra](https://sierra.ai/blog/tau-voice-benchmarking-real-time-voice-agents-on-real-world-tasks)
- Dialpad paper: text-to-voice gap 1.8 to 4.8 points; mostly misunderstood argument values. — [arXiv 2605.15104](https://arxiv.org/html/2605.15104)
- FDB-v3: GPT-Realtime pass@1 0.600 under disfluent speech; self-corrections are the dominant failure. — [arXiv 2604.04847](https://arxiv.org/abs/2604.04847)
- A guide describes a simulated call where an agent said "I've updated your shipping address" without calling the tool. [vendor marketing] — [Suprmind](https://suprmind.ai/hub/insights/voice-ai-hallucinations.md)
- AAIF: a timeout is not proof nothing happened; use stable operation IDs, deduplication, reconciliation with the system of record; track running/succeeded/failed/unknown states; a confirmed Friday 15:30 must not authorize a changed time; tau-Elicitation scripted sequence of spelling, read-back, correction, confirmation raised task success to 37-54% from 14-41% but added 21-28 s per call (benchmark-specific). — [AAIF](https://aaif.io/blog/where-voice-agents-fail-in-production-part-2-tools-recovery-and-observability)
- Arena: top-preference model had the lowest task success; some conversations sounded successful while the tool call failed. — [Artificial Analysis](https://artificialanalysis.ai/articles/announcing-the-speech-agent-arena)
- OpenAI GPT-Live docs: interruption does not cancel backend work (prior note). 

### Inferences
- The "read-back then confirm" flow this project already uses matches the only mitigation with measured benefit found, at a latency cost.
- Because the model can sound successful without succeeding, outcome lines must be server-triggered from verified tool results, which again points to application-controlled TTS.

### Gaps
- No quoted statement from a named leading agent company (Sierra, Decagon, etc.) on production use of S2S for transactional calls beyond the Sierra benchmark post. No measured production failure rate for late or invented tool results.

## 6. Telephone specifics

### Takeaway
All evidence shows degradation under 8 kHz G.711, noise and packet loss; no head-to-head S2S vs cascade on phone audio exists. Prior notes cover SIP, DTMF and transfer for OpenAI; additions below.

### Cited Findings
- 8 kHz narrowband caps content near 4 kHz and loses sibilant energy; G.711 adds quantization noise and mismatch for models trained on clean audio. 16 of 19 STT models had higher WER on 8 real phone recordings than on clean clips (Cekura). [vendor blogs] — [Gladia](https://www.gladia.io/blog/telephony-audio-robustness-why-8khz-narrowband-calls-break-generic-stt); [Cekura](https://www.cekura.ai/discover/background-noise-testing-voice-agents)
- Sierra tau-voice applies G.711 mu-law at 8 kHz, noise and dropped frames and finds every provider worse than clean; size of drop varies. — [Sierra](https://sierra.ai/blog/tau-voice-benchmarking-real-time-voice-agents-on-real-world-tasks)
- A March 2026 benchmark cited by JustCall: S2S agents completed only 26% to 38% of tasks with background noise and varied accents (original source not opened). [third-party] — [JustCall](https://justcall.io/blog/speech-to-speech-vs-cascaded-voice-agents.html)
- ElevenLabs: native Twilio and SIP trunking (codecs G.722/PCMU/PCMA), DTMF out-of-band capture, transfer cold and warm (prior notes). Hume: inbound-only via Twilio webhook. Nova 2 Sonic integrates with Connect, Vonage, Twilio, AudioCodes.
- GPT-Live under 10% packet loss lost only 314 ms vs 2,448 ms for older Advanced Voice (app, not phone). — [Agora](https://prod.agora.io/en/blog/openai-didnt-publish-gpt-lives-latency-so-we-measured-it)

### Gaps
- Gemini and Grok DTMF/transfer, ElevenLabs/Gemini SIP cost beyond list, Nova on 8 kHz: not found. TTS output quality at 8 kHz (any vendor): not found.

## 7. ElevenLabs: whole agent platform vs voice-only inside another stack

### Takeaway
ElevenAgents (platform) is per-minute $0.08 plus LLM at cost, with its own turn-taking model and v3 Conversational voice; custom LLM mode lets you supply text via an OpenAI-compatible SSE endpoint while ElevenLabs handles speech and turn-taking, but the docs do not say how exact text, transcripts of spoken words, or interruption truncation are handled. Using ElevenLabs only as TTS gives exact-string control but means you own turn-taking and interruption.

### Cited Findings
- Price: about $0.08 per platform minute on paid tiers (earlier $0.10; reported 20% cut 2026-05-07); LLM billed at cost; burst above concurrency $0.16/min; telephony extra. [third-party, plus prior note pricing page] — [ElevenLabs pricing guide](https://elevenlabs.io/blog/ai-voice-agent-pricing-guide); [Coval](https://www.coval.ai/blog/elevenlabs-review-2026-voice-cloning-and-synthesis-capabilities-explained)
- Realtime Mini/Max pay platform rate plus tokens (Mini $0.20 in / $6.00 out per 1M; Max $1.80 / $9.00 per prior note); incompatible with custom LLM. — [ElevenLabs docs](https://elevenlabs.io/docs/eleven-agents/customization/realtime-models.md)
- Custom LLM: see section 3. Needs function calling for system tools (end call, transfer, skip turn, voicemail detection, language detection). — [ElevenLabs custom LLM](https://elevenlabs.io/docs/eleven-agents/customization/llm/custom-llm)
- TTS latency (third-party): Flash v2.5 about 75 ms inference excluding network; Eleven v3 Conversational about 280 ms; v3 supports expressive tags. Numbers [third-party/vendor-sourced]. — [ProPakistani](https://propakistani.pk/2026/09/29/elevenlabs-unveils-its-fastest-most-expressive-voice-ai-models-yet/amp/)
- Long silences over ten seconds reduce turn-taking and STT inference until voice returns. — [rywalker/ElevenLabs search summary](https://rywalker.com/research/elevenlabs-conversational-ai)
- Arena: ElevenLabs cascaded agent 937 Elo, 90.5% task success (above). — [Artificial Analysis](https://artificialanalysis.ai/articles/announcing-the-speech-agent-arena)

### Inferences
- Platform with literal workflow nodes is the closest ready-made hybrid to "LLM decides, server speaks exact lines" within ElevenLabs, but verification of the literal node's behaviour with custom LLM and of transcript fidelity is required before relying on it.
- TTS-only use (e.g., via Twilio ConversationRelay, which uses ElevenLabs TTS by default per prior note) keeps full verbatim control and exact logs but forgoes ElevenLabs turn-taking and expressive-conversation features.

### Gaps
- ElevenLabs official blog on interaction models returned 404; v3 Conversational GA date conflicting (Feb vs March 2026). Whether custom-LLM text is logged as spoken, and what is recorded on barge-in, not found. Tool-webhook timeouts unchanged from prior notes.

## Sources used (fetched or searched 2026-11-13)
- https://artificialanalysis.ai/articles/announcing-the-speech-agent-arena
- https://venturebeat.com/data/scale-ai-launches-voice-showdown-the-first-real-world-benchmark-for-voice-ai
- https://arxiv.org/abs/2604.04847
- https://www.famulor.io/blog/famulor-full-duplex-gpt-live-voice-ai-benchmarks
- https://prod.agora.io/en/blog/openai-didnt-publish-gpt-lives-latency-so-we-measured-it
- https://sierra.ai/blog/tau-voice-benchmarking-real-time-voice-agents-on-real-world-tasks
- https://aaif.io/blog/where-voice-agents-fail-in-production-part-2-tools-recovery-and-observability
- https://docs.livekit.io/agents/models/realtime/
- https://developers.openai.com/api/docs/guides/live-delegation
- https://elevenlabs.io/docs/eleven-agents/customization/realtime-models.md
- https://elevenlabs.io/docs/eleven-agents/customization/llm/custom-llm
- https://elevenlabs.io/docs/ja/eleven-agents/customization/voice/expressive-mode
- https://community.openai.com/t/repeat-phrase-instructions-broken-in-gpt-realtime-1-5/1379147
- Search-summary only (not opened): arXiv 2605.15104, Hume phone docs, usagepricing Hume pages, OpenRouter Sesame, Ultravox directories, Kyutai/Coval, Nova pricing summaries, JustCall, Deepgram, Suprmind, Gladia, Cekura, ElevenLabs pricing guide, Pipecat docs
