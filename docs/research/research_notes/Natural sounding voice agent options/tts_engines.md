# TTS engines for a real-time AI phone receptionist (state as of 2026-11-13)

Scope note: builds on, and does not repeat, docs/research/2026-11-12-frameworks-and-models.md (which already has Cartesia Sonic 3.6, ElevenLabs Flash v2.5, Deepgram Aura-2, OpenAI TTS, Rime Mist v3 and Inworld pricing/mu-law rows, and the framework cost model). New here: leaderboards with dates, independent latency measurement, ElevenLabs v4 family, Hume shutdown, PlayHT status, framework provider lists, telephony/pronunciation caveats, cloning, open-weight models.

Method caveat: pages were read through a summarizing fetch tool (WebFetch) and search summaries; numbers are as returned. Several sources are vendor blogs (marked). Hosts and files from this machine were not used in any query. No sign-ups, keys or audio generation.

## 1. Which engines are serious candidates in late 2026

### Takeaway
The field has turned over since 2025. ElevenLabs Eleven v4 / v4 Turbo (Sept 2026) top the independent preference board; Cartesia Sonic 3.6, Inworld TTS-2, Google Gemini 3.8 Flash TTS, Fish Audio Drama 3, Alibaba Qwen-Audio-3.1 and Speechify Simba 3.5 form the second tier. Two names on the user's list are effectively out: PlayHT/PlayAI (shut down) and Hume Octave (reported API sunset on 2026-11-13, primary confirmation missing). Practical blind-test shortlist for phone use: ElevenLabs v4 Turbo, Cartesia Sonic 3.6, Inworld TTS-2 (and Flash), Rime Coda/Mist v3, Fish Audio S2.1/Drama 3, Google Gemini 3.8 Flash TTS, plus one cheap/fast control (Deepgram Aura-2 or Flux TTS).

### Cited Findings
- ElevenLabs current model lineup: Eleven v4 (`eleven_v4`, no latency claim, 90+ languages, 10,000-char limit, not recommended for agents), Eleven v4 Turbo (`eleven_v4_turbo`, ~100 ms median vendor-stated, audio tags, recommended for "most expressive agent delivery"), Eleven v3 (5,000-char limit), v3 Conversational (`eleven_v3_conversational`, ~165 ms median vendor-stated), Multilingual v2, Flash v2.5 (~100 ms, 32 languages, 40,000-char limit, cost-effective real-time), Flash v2 (~135 ms, English only). Turbo v2/v2.5 deprecated in favor of Flash. — [ElevenLabs models doc](https://elevenlabs.io/docs/overview/models)
- LiveKit Inference TTS (managed) as of 2026-11: AssemblyAI TTS 1, Cartesia Sonic 3 / 3.5 / 3.6, Deepgram Aura-2 and Flux TTS, Fish Audio Drama 3 / S2 Pro / S2.1 Pro, Google Gemini 3.8 Flash and Flash-Lite TTS, Gradium, Inworld Realtime TTS 2.0 and 2.0 Flash, Rime Coda and Mist v3, xAI TTS. Plugins (own API key): Amazon Polly, Azure AI Speech, Azure OpenAI, ElevenLabs, Google Cloud, Gemini, Hume, Kokoro, LMNT, MiniMax, Mistral, Murf, Neuphonic, Nvidia, OpenAI, Resemble, Smallest AI, Speechify, Speechmatics, Soniox and others (about 40). Node.js plugins exist only for a subset (AssemblyAI, Cartesia, Deepgram, ElevenLabs, Inworld, Mistral, Neuphonic, OpenAI, Resemble, Rime, Sarvam, Soniox). — [LiveKit TTS models](https://docs.livekit.io/agents/models/tts/)
- Pipecat TTS named on its TTS page: WebSocket-based Cartesia, ElevenLabs, Rime (recommended for lowest latency); HTTP-based OpenAI, Azure, Google, Speechify; plus Deepgram Aura-2, Inworld, AWS Polly, NVIDIA (page defers the full list to a supported-services reference). — [Pipecat TTS](https://docs.pipecat.ai/pipecat/learn/text-to-speech)
- Vapi supports 15 voice providers: Vapi voices, Azure, Cartesia, Deepgram, ElevenLabs, Hume, Inworld, LMNT, MiniMax, Neuphonic, OpenAI, Rime AI, Smallest AI, WellSaid, xAI. — [Vapi voice providers](https://docs.vapi.ai/providers/voice/overview)
- Twilio ConversationRelay TTS providers: Google, Amazon Polly, ElevenLabs (ElevenLabs default; model chosen by suffix on voice ID: `-v4`, `-v4_turbo`, `-v3`, `-v3_conversational`, `flash_v2_5` etc.). Speed setting applies only to older ElevenLabs models; for v3/v4 it must be omitted or 1.0. Page says v4 "reduces median inference latency to about 100ms" (vendor-stated). — [Twilio ConversationRelay voice configuration](https://www.twilio.com/docs/voice/conversationrelay/voice-configuration)
- Retell: pricing pages list TTS at $0.015/min for Retell platform voices, MiniMax and Fish; ElevenLabs $0.040/min; Cartesia/OpenAI reportedly in the $0.015 tier per secondary sources; one Retell page says TTS $0.015 to $0.10/min depending on voice, so sources conflict; infra $0.055/min flat. Non-English localized pricing pages were what was found. — [Retell pricing (nl)](https://www.retellai.com/nl/pricing), [Retell pricing (ja)](https://www.retellai.com/ja/pricing), [Retell pricing (sv)](https://www.retellai.com/sv/pricing), [KrispCall summary](https://krispcall.com/general/retell-ai-pricing/)
- PlayHT / PlayAI: Bloomberg reported Meta's acquisition 2025-07-11 (Meta confirmed next day); API shut down 2025-07-26, sign-ups ended Aug 2025, platform terminated 2025-12-31 with accounts, clones and keys deleted. Sources are secondary and some are competitor marketing; no primary Meta statement found. DROP from list. — [Murf transition guide](https://murf.ai/blog/play-ai-transition-guide), [texttolab](https://texttolab.com/blog/play-ht-shutdown-alternatives), [cognitivefuture](https://cognitivefuture.ai/elevenlabs-vs-playht-alternatives/)
- Hume Octave / EVI: a competitor page (Fish Audio) says Hume ends access to its TTS and EVI APIs on 2026-11-13 12:01 a.m. EST and then deletes account data, citing Hume's changelog anchor "tts-evi-sunset-10-2-2026". A search summary says Hume's developer docs state the same. I could not open the changelog entry itself (the fetched changelog page showed only Audio Decisions content) and Hume's llms.txt index listed only Audio Decisions and Expression Measurement. Vapi still lists `hume` as a provider. Treat as probable shutdown, UNVERIFIED at primary source; confirm before any Hume testing. Octave 2 had been launched with "under 200 ms" vendor claim. — [Fish Audio page](https://fish.audio/hume-tts-alternative), [Hume dev changelog URL cited](https://dev.hume.ai/voice/changelog), [Hume llms.txt](https://dev.hume.ai/llms.txt), [Octave 2 launch](https://hume.ai/blog/octave-2-launch)
- Rime: Coda (flagship, May 2026; LLM backbone with speech engine trained on full-duplex conversational data; model latency "sub-100ms" vendor-stated; 10 languages per a vendor-comparison page; Coda v2 checkpoint updated 2026-10-28) and Mist v3 (March 2026; English, French, German, Spanish; 78 voices; "typical TTFB well below 100 ms" vendor-stated). Streaming docs list G.711 mu-law and a telephony/IVR section. Coda uses a custom lexicon sent per request; `phonemizeBetweenBrackets` is not honored by Coda or non-English Mist v3. — [Rime docs](https://docs.rime.ai/docs/models), [Rime changelog](https://docs.rime.ai/docs/changelog)
- Amazon: Polly Generative engine added 10 voices in 8 locales and a Bidirectional Streaming API on 2026-03-20. Nova 2 Sonic (speech-to-speech, not text-to-speech: it generates its own text) got Polly-compatible voices and improved turn-taking on 8 kHz telephony in March 2026, plus a May 2026 quality refresh. Integrates with Amazon Connect, Vonage, Twilio, Audiocodes. Regions: us-east-1, us-west-2, ap-northeast-1, eu-north-1. Voice names not found. — [Polly March 2026](https://aws.amazon.com/about-aws/whats-new/2026/03/amazon-polly-expands-TTS-new-voices-and-bidirectional-streaming), [Nova 2 release notes](https://docs.aws.amazon.com/nova/latest/nova2-userguide/release-notes.html)
- Microsoft Azure: Dragon HD Omni (unified, 700+ voices, style control, automatic style prediction), older Dragon HD, Dragon HD Flash (preview; text limited to zh-CN and en-US). HD voices list 8 kHz as a supported synthesis rate. Neural HD moved to v2.5 in production March 2026. No 2026 price or measured latency found (only a June 2025 reseller note of $0.000045/char). — [Microsoft HD voices doc mirror](https://docs.azure.cn/en-us/ai-services/speech-service/high-definition-voices), [Telnyx release note](https://telnyx.com/release-notes/azure-neural-hd-voices-telnyx-tts)
- Sesame: open-weight CSM-1B (Apache 2.0, March 2025); the larger model behind its demo voices was not open-sourced as of May 2026 and no public API found (one late-2026 comparison article); third-party hosting of CSM-1B on OpenRouter listed from 2026-04-23. Not a production candidate. — [OpenRouter CSM-1B](https://openrouter.ai/sesame/csm-1b), [R&D World](https://www.rdworldonline.com/a-quick-demo-of-sesame-ais-open-source-conversational-speech-model/)
- Open-weight options (all from SEO-grade roundups, unverified): Kokoro 82M (Apache 2.0, CPU-viable, no cloning), Orpheus (Llama 3.2 license, ~200 ms claim, ~100 ms with input streaming), Chatterbox-Turbo 350M (MIT, built-in streaming claim), Voxtral TTS (Mistral, March 2026; license conflicting: one source says CC BY-NC 4.0, i.e. no commercial use), Fish Audio S2 Pro open weights require paid license for commercial use, CosyVoice2 (150 ms first-packet claim). — [findskill roundup](https://findskill.ai/blog/best-open-source-tts-2026/), [pinggy roundup](https://pinggy.io/amp/blog/best_open_source_self_hosted_text_to_speech_models/), [Dograh](https://www.dograh.com/feeds/blog/open-source-tts-comparison)
- Fish Audio S2.1 Pro: $15 per 1M UTF-8 bytes (docs), "<150 ms first audio" vendor-stated, OpenRouter shows 0.13 s P50 for S2 Pro; a free tier exists without SLA. — [Fish pricing docs](https://docs.fish.audio/developer-platform/models-pricing/pricing-and-rate-limits), [OpenRouter S2 Pro](https://openrouter.ai/fish-audio/s2-pro)
- MiniMax Speech 2.8 HD: appears on leaderboards (below) and in Vapi/LiveKit provider lists; no pricing, latency or telephony details found beyond Vapi Humanness Index latency 325 ms (vendor-run index).

### Inferences
- "Dead" for this project: PlayHT/PlayAI (confirmed shut), Hume (likely, per single competitor-cited changelog), Sesame (no API), Eleven Turbo v2/v2.5 (deprecated).
- Twilio ConversationRelay offers only Google, Amazon, ElevenLabs; so Cartesia/Inworld/Rime/Fish need a LiveKit, Pipecat, Vapi or own pipeline.

### Gaps
- Hume primary-source confirmation; OpenAI's current realtime voices naturalness (prior note says TTS models shut down 2027-01-06, no 8 kHz mu-law); Google Gemini 3.8 TTS telephony output format and price; Azure 2026 pricing; MiniMax price and telephony; voice names for Nova 2 Sonic.

## 2. Naturalness evidence (independent vs vendor)

### Takeaway
Artificial Analysis Speech Arena (provider-voice board, fetched 2026-11-13): Eleven v4 and v4 Turbo lead at 1340/1339, a clear gap of about 40 Elo over Qwen-Audio-3.1-TTS-Plus (1300), Cartesia Sonic 3.6 and Speechify Simba 3.5 (1294). Rankings churn monthly, so check the live board on test day. Vapi's separate (vendor-run, "independent of product") Humanness Index uses voice cloning and also ranks Eleven v3 first.

### Cited Findings
- Artificial Analysis Speech Arena, provider-voice leaderboard, read 2026-11-13 (blind votes; rank range reflects overlapping confidence intervals; release dates as listed). Elo: 1 Eleven v4 1340 (Sept 2026); 2 Eleven v4 Turbo 1339 (Sept 2026); 3 Qwen-Audio-3.1-TTS-Plus 1300; 4 Cartesia Sonic 3.6 1294 (Aug 2026); 5 Speechify Simba 3.5 1294 (Nov 2026); 6 Google Gemini 3.8 Flash TTS 1284; 7 Fish Audio Drama 3 1275 (Oct 2026); 8 Smallest.ai Lightning V3.1 Pro 1273; 9 Inworld Realtime TTS-2 1268 (Aug 2026); 10 Qwen-Audio-3.0-TTS-Plus 1264; 11 Gemini 3.8 Flash-Lite TTS 1260; 12 Simba 3.2 1250; 13 Fish Drama 3 Preview 1239; 14 Breeze TTS 2 1229; 15 StepAudio 2.5 1215; 16 AssemblyAI-TTS-1 1215; 17 Inworld TTS-2 Flash 1215; 18 ElevenLabs v3 Conversational 1214; 19 Gemini 3.1 Flash TTS 1213; 20 Mistral Voxtral 3 TTS 1213; 22 Cartesia Sonic 3.5 1195; 23 Eleven v3 1189; 24 Fish S2.1 Pro 1185; 26 Soniox TTS Real-Time v2 1181; 28 MiniMax Speech 2.8 HD 1175; 29 Murf Falcon 2.1 1175. — [Artificial Analysis provider-voice leaderboard](https://artificialanalysis.ai/text-to-speech/leaderboard/provider-voice)
- The main AA page states highest quality is Eleven v4 (1340), cheapest Kokoro 82M via Replicate $0.65/1M chars, and that Flash v2.5 ranks 51st (per Coval, below). It lists 110 models on the page and does not give a "last updated" date. — [Artificial Analysis TTS](https://artificialanalysis.ai/text-to-speech)
- Earlier AA snapshots from search summaries (undated/mixed): Sept 2026 Cartesia Sonic 3.6 was reported first of 92 at 1,282 (Gradium-authored citation) and Speechify's 2026-09-23 snapshot had Simba 3.2 fifth at 1,237; June 3, 2026 AA article said Alibaba Fun-Realtime-TTS took #1 at that time. Shows the top spot changed hands at least three times in five months. — [AA article June 2026](https://artificialanalysis.ai/articles/fun-realtime-tts-new-text-to-speech-model-topping-artificial-analysis-leaderboard), [Speechify Simba page](https://speechify.ai/blog/simba-3-tops-artificial-analysis-tts-leaderboard)
- Vapi Humanness Index (vendor-run but states independence from Vapi product; undated; provisional; ~14,000 votes, 25 models, 12 providers; voice-cloning-capable models only; one cloned voice on every model; 100 = real human): Eleven v3 98 (758 ms), Simba 3.2 97 (428 ms), xAI Grok TTS 93 (460 ms), MiniMax Speech 2.8 93 (325 ms), MiniMax Speech 2 HD 90, Orpheus (open source) 88, Grok TTS Streaming 88 (285 ms), Fish S2.1-Pro 84 (141 ms), Inworld TTS-1.5-max 80 (337 ms), ElevenLabs Turbo v2 77 (302 ms). Latency method unstated. Does not include v4 or Sonic 3.6 in the visible rows; no telephony testing. — [Vapi Humanness Index](https://humannessindex.vapi.ai/)
- Coval (vendor of voice-agent testing; published 2026-10-28) runs its own "Voice Arena" with blind votes (voices with 20+ votes) and cites AA as a second ranking; it does not give vote tables in the fetched text. — [Coval](https://www.coval.ai/blog/best-text-to-speech-providers-in-2026-how-to-choose-%28and-why-vendor-benchmarks-lie%29/)
- Hugging Face TTS Arena V2: could not retrieve methodology or current standings (prior note, 2026-11-12). Not found for 2026 independent academic listening studies.

### Inferences
- All arena scores use clean (wideband) audio; none of the sources report preference on 8 kHz mu-law phone audio. Rank order on a phone may differ; this is exactly what a blind test over a real phone path should check.
- Eleven v4 (non-Turbo) is rated top but ElevenLabs does not recommend it for agents and AA-vendor measurement shows 612 ms TTFB (see section 3); v4 Turbo is the realistic version and scores nearly the same (1339).

### Gaps
- No leaderboard dated before 2026-11-13 with full table beyond the above; no phone-bandwidth preference data; HF TTS Arena current state not retrieved.

## 3. Real-time fitness: latency, streaming, timestamps, stability

### Takeaway
Only one independent-style measurement of end-to-end time-to-first-audio was found (Coval, 30 days to 2026-10-28, includes network and leading silence, from AWS us-east-1). Vendor TTFB claims are not comparable. Inworld TTS-2 Flash and Eleven v4 Turbo are fastest of the high-quality group; Cartesia Sonic 3.6 loses time to leading silence.

### Cited Findings
- Coval measured time-to-first-audio (average / p95 ms; text sent to first audible sound, includes network and leading silence; us-east-1 test servers): Inworld TTS-2 Flash 81 / 102 (silence 5 ms); Speechify Simba 3.2 122 / 161; Inworld TTS-2 166 / 196; ElevenLabs Eleven v4 Turbo 194 / 242 (silence 60 ms); Flash v2.5 198 / 259; Murf Falcon 2 200 / 362; Deepgram Flux TTS 203 / 267; Cartesia Sonic 3.6 292 / 374 (silence 135 ms); Deepgram Aura-2 299 / 526 (silence 189 ms; via Cloudflare 551 / 994); Google Chirp 3 HD 588 avg (silence 402 ms). Also sub-100 ms: Fluxions vui 43, Gradium TTS Beta 64, Qwen3 TTS Fast 68. WER on generated audio for 25 of 32 models 1.5% to 2.1%. — [Coval](https://www.coval.ai/blog/best-text-to-speech-providers-in-2026-how-to-choose-%28and-why-vendor-benchmarks-lie%29/)
- AssemblyAI (vendor, launching its own TTS; published 2026-11-03) median TTFB in its lab: AssemblyAI-TTS-1 47 ms, ElevenLabs Flash v2.5 119, Cartesia Sonic 3.6 143, Inworld TTS-2 Flash 244, Inworld TTS-2 280, ElevenLabs v4 612. Conflicts with Coval on Inworld Flash (244 vs 81) and the Gradium (vendor) ordering (Inworld TTS-2 166, Fish S2.1 Pro 291, Eleven v3 Conversational 329, Cartesia Sonic 3.6 454). Vendors' numbers disagree by 2x to 3x, so treat all as directional. — [AssemblyAI blog](https://www.assemblyai.com/blog/best-tts-api-voice-agents), [Gradium via search summary](https://gradium.ai/content/tts-latency-benchmark-2026)
- Vendor-stated figures: ElevenLabs Flash v2.5 and v4 Turbo ~100 ms, v3 Conversational ~165 ms (excluding network); Cartesia Sonic "under 90 ms" (prior note); Rime Coda sub-100 ms model latency; Fish <150 ms; Hume Octave 2 <200 ms. — [ElevenLabs models](https://elevenlabs.io/docs/overview/models), [Rime changelog](https://docs.rime.ai/docs/changelog)
- Concurrency without a monthly plan (Coval): Deepgram 45, Inworld 5, ElevenLabs 4, Cartesia 2. Paid: Inworld 50 (Builder) and 500 (Growth), Deepgram 60 (Growth), ElevenLabs 30 for Turbo models (Scale and Business), Cartesia 15 (Scale). — [Coval](https://www.coval.ai/blog/best-text-to-speech-providers-in-2026-how-to-choose-%28and-why-vendor-benchmarks-lie%29/)
- Streaming input: ElevenLabs has a WebSocket streaming-input endpoint (docs page for details was blocked with 403; character timestamps/alignment not confirmed this round). Cartesia WebSocket cancels by `context_id` (prior note). Amazon Polly Generative added bidirectional streaming (text in, audio out concurrently) on 2026-03-20. Pipecat recommends WebSocket TTS (Cartesia, ElevenLabs, Rime) for lowest latency. — [Polly](https://aws.amazon.com/about-aws/whats-new/2026/03/amazon-polly-expands-TTS-new-voices-and-bidirectional-streaming), [Pipecat TTS](https://docs.pipecat.ai/pipecat/learn/text-to-speech)
- Stability: Cartesia's Sonic 3.5 update targeted long-session voice drift, a recurring complaint on the earlier model (per Coval guide via search summary). A Retell community thread reports entire sentences skipped, confirmed on MiniMax, Cartesia and ElevenLabs via Retell but not on ElevenLabs' own platform. A Cartesia incident page exists on a status aggregator (not read). — [Retell community](https://community.retellai.com/t/elevenlabs-skipping-entire-sentences/3590), [pingoru Cartesia incident](https://pingoru.io/providers/cartesia/incidents/114814)

### Inferences
- Because the app must speak server text verbatim, "skipped sentences" risk is the most important stability defect: add an automated check (transcribe the audio of each prompt in test and compare) and keep scripted confirmations short.

### Gaps
- Word/character timestamps per vendor (ElevenLabs alignment, Cartesia word timestamps, Inworld, Rime, Fish): not confirmed from primary docs this round (Cartesia model page and ElevenLabs stream-input page did not yield it). Independent long-session stability data: not found. Fish/MiniMax/Google streaming-input capability: not found.

## 4. Telephone audio

### Takeaway
Most serious engines emit 8 kHz mu-law natively (ElevenLabs, Cartesia, Deepgram, Inworld, Rime, AssemblyAI, Polly); OpenAI does not (24 kHz PCM only). No evidence found of preference testing on 8 kHz audio or of telephony-tuned voices, and carrier HD voice delivery was not researched.

### Cited Findings
- Native 8 kHz mu-law/A-law output: AssemblyAI (pcm_mulaw/pcm_alaw), ElevenLabs, Cartesia (pcm_mulaw), Deepgram (mulaw/alaw), Inworld (MULAW/ALAW), Rime (audio/x-mulaw); Coval says all five of its picks output mu-law 8 kHz natively as does Polly; OpenAI has no mu-law, rawest is 24 kHz PCM requiring resample and encoding. Deepgram REST defaults to wav container (header produces clicks); set container none. Mu-law bytes should be paced at 8,000 bytes/s if the transport does not do so. — [Coval](https://www.coval.ai/blog/best-text-to-speech-providers-in-2026-how-to-choose-%28and-why-vendor-benchmarks-lie%29/), [AssemblyAI blog](https://www.assemblyai.com/blog/best-tts-api-voice-agents)
- Azure HD voices support 8 kHz synthesis (not confirmed for every voice). — [Azure HD voices doc mirror](https://docs.azure.cn/en-us/ai-services/speech-service/high-definition-voices)
- Rime markets itself for IVR and telephony; Nova 2 Sonic improved 8 kHz telephony turn-taking (March 2026). — [Rime docs](https://docs.rime.ai/docs/models), [Nova 2 release notes](https://docs.aws.amazon.com/nova/latest/nova2-userguide/release-notes.html)
- Twilio Media Streams require `audio/x-mulaw` 8000 Hz base64 with no header. — [Coval](https://www.coval.ai/blog/best-text-to-speech-providers-in-2026-how-to-choose-%28and-why-vendor-benchmarks-lie%29/)

### Inferences
- Mu-law 8 kHz removes upper-band detail that leaderboards (wideband) reward, so the gap between top models likely narrows on a phone; clarity of consonants, consistent level and no leading silence may matter more than expressiveness. (Inference, not sourced.)

### Gaps
- HD Voice (wideband AMR-WB/G.722) delivery to callers via common carriers and Twilio/Telnyx: not researched this round. Telephony-tuned voices: only Rime's marketing claim. Any listening study on 8 kHz: not found.

## 5. Control for a business agent

### Takeaway
Verbatim reading of prices, times, phone numbers and emails is the main risk. ElevenLabs' lowest-latency setting disables text normalization; the practical pattern is to normalize numbers server-side into spoken words (or digit groups) before TTS and verify by transcription, using pronunciation dictionaries only for names.

### Cited Findings
- ElevenLabs: Flash v2.5 does not normalize numbers by default; recommends Multilingual v2 for phone numbers; its docs warn the aggressive latency setting "can mispronounce eg numbers and dates" (via Coval); audio tags only on v4 Turbo and v3 Conversational; speed only on older models, not v3/v4 (per Twilio doc). — [ElevenLabs models](https://elevenlabs.io/docs/overview/models), [Coval](https://www.coval.ai/blog/best-text-to-speech-providers-in-2026-how-to-choose-%28and-why-vendor-benchmarks-lie%29/), [Twilio](https://www.twilio.com/docs/voice/conversationrelay/voice-configuration)
- Cartesia Sonic 3.6: 44 languages, regional locale codes (e.g. en-GB), text normalization follows locale and a separate `normalization` setting controls dates, times and numbers, expressiveness inferred from transcript "without SSML tags", disfluencies like "uhm" produce natural pacing; pronunciation dictionaries (prior note). — [Cartesia models](https://docs.cartesia.ai/build-with-cartesia/tts-models/latest)
- Rime Coda: custom lexicon per request; Mist v3: phoneme respelling in `{}`. — [Rime docs](https://docs.rime.ai/docs/models)
- Hard-case benchmark by Gradium (vendor; August 2026): pass rate Gradium 81.0%, Cartesia Sonic 3.6 75.1%, Eleven v3 Conversational 65.4%; French phone numbers read correctly 93% for Gradium vs 51-58% for ElevenLabs and Inworld. Self-reported. — [Gradium WER benchmark](https://gradium.ai/content/tts-wer-benchmark-2026), [Gradium number guide](https://gradium.ai/content/how-to-make-tts-pronounce-numbers-dates-currencies-phone-numbers)
- Coval argues low WER does not guarantee that key facts (digits, amounts) are conveyed, and recommends testing on your own content. Deepgram published articles on a "playground vs API pronunciation gap" and common TTS pronunciation errors (competitor-authored, not read in depth). — [Coval](https://www.coval.ai/blog/best-text-to-speech-providers-in-2026-how-to-choose-%28and-why-vendor-benchmarks-lie%29/), [Deepgram pronunciation gap](https://deepgram.com/blog/tts-playground-vs-api-pronunciation-gap.md)
- AA also publishes a pronunciation-robustness score (codes, emails, numbers, dates) per model (prior note); values not extracted this round.

### Inferences
- Same text same sound: not found documented for any vendor; assume non-deterministic for expressive models; to test, synthesize each scripted line several times.

### Gaps
- Caribbean English accent availability: only Rime Mist v3 voice "mari" (Caribbean Latina) found; no dedicated Caribbean-English voices verified for any engine. Laughs/breaths tag syntax per vendor (beyond ElevenLabs audio tags), emotion control for Cartesia/Inworld/Rime: not found. AA pronunciation scores: not extracted.

## 6. Custom and cloned voices

### Takeaway
Instant cloning needs a short sample and a consent attestation; professional cloning adds identity verification (the speaker recording a statement). Cloned-voice data may persist even under zero-retention mode, per conflicting secondary sources.

### Cited Findings
- ElevenLabs: PVC requires verifying you own the voice; IVC only confirming consent and rights; API requires a consent attestation for every clone; ElevenLabs docs say "for now" only your own voice can be cloned; third-party licensing guides say free plan is non-commercial and paid plans include a commercial license, and PVC from Creator tier (not confirmed on official pricing page). — [ElevenLabs instant vs professional](https://elevenlabs.io/blog/instant-vs-professional-voice-cloning), [ElevenLabs PVC docs](https://elevenlabs.io/docs/eleven-creative/voices/voice-cloning/professional-voice-cloning/llms.txt), [licenseorg guide](https://licenseorg.com/blog/elevenlabs-licensing-guide-ai-voices)
- ElevenLabs zero-retention: `enable_logging=false` per request, enterprise (prior note); sources disagree whether cloned voice models fall inside it. — [Deepgram ElevenLabs security review](https://deepgram.com/learn/elevenlabs-security-review-enterprise-guide) (competitor-authored)
- Cartesia: instant cloning supported (including new Sonic 3.6 languages); professional voice clones made on older models work on Sonic 3.6. — [Cartesia models](https://docs.cartesia.ai/build-with-cartesia/tts-models/latest)
- Vapi Humanness Index only includes cloning-capable models and finds results driven by the model, not source voice. — [Vapi](https://humannessindex.vapi.ai/)

### Gaps
- Per-vendor consent/verification terms for Cartesia, Inworld, Rime, Fish, Google, Azure (Azure custom neural voice is typically gated; not verified here); minimum sample lengths; commercial phone-use license language; whether a custom brand voice can be exported (not found).

## 7. Pricing, free tiers, retention

### Takeaway
Prior note covers Cartesia, ElevenLabs, Deepgram, OpenAI, Rime and Inworld list prices; added here are Fish, AssemblyAI, Hume (conflicting), Retell/LiveKit per-minute effects.

### Cited Findings
- AssemblyAI-TTS-1 $15/1M chars; Deepgram Flux TTS $0.0450/1K chars PAYG; Inworld TTS-2 $25/1M, Flash $15/1M; Rime Mist v3 $0.030/min Flex, Coda v2 $0.050/min Flex; ElevenLabs v4 Turbo $0.04/1K chars, v4 $0.08/1K (vendor price as of 2026-10-28, per AssemblyAI blog, a competitor). — [AssemblyAI blog](https://www.assemblyai.com/blog/best-tts-api-voice-agents)
- Fish Audio $15 per 1M UTF-8 bytes (s2-pro, S2.1 Pro). — [Fish docs](https://docs.fish.audio/developer-platform/models-pricing/pricing-and-rate-limits)
- LiveKit Inference per-minute TTS from prior note: Sonic 3 $0.030, Aura-2 $0.018, Inworld Flash $0.009, Rime Mist v3 $0.018 (pricing page). Retell: ElevenLabs $0.040/min vs $0.015 for platform/MiniMax/Fish voices (see section 1 caveat).
- Retention: Deepgram `mip_opt_out`, ElevenLabs zero-retention enterprise-only (prior note). No retention terms found this round for Inworld, Rime, Fish, Cartesia, Google, Azure (Speech has its own docs; not read).

### Gaps
- Hume pricing (conflicting: $0.063, $0.078 per 1K; moot if sunset). Free tiers beyond prior note. Google Gemini TTS price. Azure price. MiniMax price.

## 8. Which are proven in production phone agents / integration summary

### Cited Findings
- Natively usable without custom work: LiveKit Inference (Cartesia, Deepgram, Fish, Gemini, Inworld, Rime, AssemblyAI, xAI; ElevenLabs only via plugin per a Gradium summary), Pipecat (Cartesia, ElevenLabs, Rime, Deepgram, Inworld, Azure, Google, OpenAI, Polly), Vapi (15 providers above), Retell (ElevenLabs, Cartesia, MiniMax, Fish, OpenAI, platform voices), Twilio ConversationRelay (Google, Amazon, ElevenLabs only). — sources in section 1.
- Which vendors "power well-regarded production phone agents": no independent source found naming deployments; vendor claims not collected.

### Gaps
- Named production references per vendor: not found.

## 9. Known weaknesses (reported)

### Cited Findings
- ElevenLabs: numbers/dates mispronounced at lowest latency settings (docs, via Coval); numbers read in English inside German (GitHub issue, via Deepgram); sentences skipped via Retell; v4 slow (612 ms in AssemblyAI lab, not recommended for agents by ElevenLabs); lowest concurrency without plan (4); Flash v2.5 ranks 51st on AA (Coval). — [Coval](https://www.coval.ai/blog/best-text-to-speech-providers-in-2026-how-to-choose-%28and-why-vendor-benchmarks-lie%29/), [Retell community](https://community.retellai.com/t/elevenlabs-skipping-entire-sentences/3590), [Deepgram limitations](https://deepgram.com/learn/using-elevenlabs-multilingual-voice-agents-limitations)
- Cartesia: 135 ms leading silence, concurrency 2 without plan; dropped word and Roman numerals misread on Sonic 2.0 (Paper2Audio review); earlier long-session drift, targeted in 3.5. — [Paper2Audio](https://paper2audio.com/posts/review-of-text-to-speech-models-for-reading-research-papers)
- Deepgram Aura-2: slowest/least consistent of Coval's five picks (189 ms silence; Cloudflare routing doubles latency). Google Chirp 3 HD: 588 ms average, 402 ms silence. Speechify Simba 3.2: English only; Murf Falcon 2: "<100 ms" claim vs 200/362 ms measured. Inworld TTS-2 Flash: fewer languages than TTS-2. — [Coval](https://www.coval.ai/blog/best-text-to-speech-providers-in-2026-how-to-choose-%28and-why-vendor-benchmarks-lie%29/)
- Rime: voice availability differs per model (67 Mist v2 voices not on v3). — [Rime docs](https://docs.rime.ai/docs/models)
- Voxtral TTS licensing conflict; Orpheus Llama-3.2 attribution license; Fish S2 open weights need paid commercial license. — roundups in section 1.

### Gaps
- GitHub issue trackers and forums for Inworld, Rime, Fish, Google, Azure: not searched; developer reports on Inworld rate limits/voice drift: not found.

## Cross-cutting notes for the report writer
- Strongest independent sources: Artificial Analysis Speech Arena (blind votes, 2026-11-13). Moderately independent: Coval (testing vendor, measures latency with transparent method, 2026-10-28). Vendor-authored: AssemblyAI (2026-11-03), Gradium, Fish, Speechify, Smallest.ai and Inworld blogs; Vapi Humanness Index is vendor-run (Vapi sells a voice platform) though it says independent.
- Suggested blind-test panel: Eleven v4 Turbo, Cartesia Sonic 3.6, Inworld TTS-2, Rime Coda, Fish S2.1 Pro or Drama 3, Gemini 3.8 Flash TTS; control: Deepgram Aura-2. Run all through the same 8 kHz mu-law phone path and include price/phone number/email/address lines, not conversational chit-chat only.
