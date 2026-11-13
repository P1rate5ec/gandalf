# Conversational naturalness of AI phone agents beyond the voice (state of practice, 2026-11-13)

Method note: research done 2026-11-13. Several search summaries were produced by a summarising layer, and I opened the primary pages where noted. Anything tagged [search-only] was seen only in a search result summary and was not opened. [vendor-stated] = the vendor's own claim, not independently verified. This file adds to, and does not repeat, the 2026-11-12 notes on frameworks/models and managed platforms (framework defaults, prices, STT/TTS price tables are there). Where I restate a setting it is because it bears on naturalness.

---

## Response latency

### Takeaway
Human turn gaps are around 200 ms, but callers tolerate roughly 0.8 s on a phone call; vendors' practical "natural" band is about 300-800 ms from end of speech to first audio, and typical measured cascades are 1-1.5 s at P50 with a long P95 tail. The LLM first token and end-of-turn wait are the big items; overlapping stages (preemptive generation), pre-rendered audio and spoken acknowledgements are the main levers.

### Cited Findings
- Human conversation: the 2009 ten-language study (Stivers et al.) found universal avoidance of overlap and minimal gaps; popular coverage gives about 200 ms, but a quoted analysis gives per-language medians from 0 ms (English, Japanese) to +300 ms (Danish, Lao) with an overall median of about +100 ms, so "200 ms" and "100 ms" are different statistics. Positive answers came faster than negative ones. — [Language Log summary of the paper](https://languagelog.ldc.upenn.edu/nll/?p=7997); [Scientific American](https://www.scientificamerican.com/article/universal-social-rules-underlie-languages/); [EMCA wiki](https://emcawiki.net/Stivers-etal2009) (full paper text not opened; per-language numbers are secondary)
- Deepgram's article cites typical gaps of 199 ms (Dutch) and 242 ms (English) from a 2023 cross-linguistic study, and says callers start noticing lag at about 800 ms round trip [vendor-stated, unsourced in the article]. It proposes under 800 ms p90 end-of-speech-to-first-audio for phone IVR [vendor-authored target]. — [Deepgram: why pauses read as hesitation](https://deepgram.com/blog/voice-ai-latency-why-pauses-read-as-hesitation)
- Same article: conventional pipelines 1,000-1,500 ms per turn (2024 estimate); a 2026 measured pipeline reached 755 ms time-to-first-audio with 296 ms LLM first token (third-party paper cited, not opened by me); Flux end-of-turn about 260 ms p50 at default settings [vendor-stated]. — same Deepgram page
- A hands-on measurement on LiveKit (23 simple turns, small sample): end-of-utterance delay P50 554 ms / P95 858 ms; LLM first token P50 566 ms / P95 2,246 ms; TTS first byte P50 243 ms / P95 296 ms; perceived latency P50 1,392 ms / P95 3,384 ms. On tool-call turns (13 turns) silence before the spoken acknowledgement was about 1.7 s P50 and before the final answer about 1.4 s. The author reports no measured savings from the fixes listed, only estimates (pre-rendered audio removes about 240 ms of TTS first byte per affected turn, derived from the baseline). — [Hugging Face voice-agent latency playbook](https://huggingface.co/blog/dvalle08/voice-agent-latency-playbook)
- Published budget examples (blog-level, differ widely): one splits 50-100 ms STT finalisation, 100-200 ms LLM first token, 50-80 ms TTS first byte, 20-50 ms WebRTC transport; another gives end-of-utterance 50-150 ms, ASR finalisation 50-150 ms, LLM first token 200-500 ms. GPT-4o was measured at about 820 ms p50 first token from cloud regions in a VerticalAPI benchmark cited by Deepgram. — [search-only: Tianpan 300 ms budget](https://tianpan.co/blog/2026-04-09-voice-ai-production-300ms-latency-budget); [Deepgram architecture guide](https://deepgram.com/blog/voice-agent-architecture-stt-llm-tts-pipeline-design). Treat as rough.
- Hamming's responsiveness bands (time from VAD end to first TTS byte at the device): under 300 ms instantaneous, 300-800 ms natural, 800-1,500 ms noticeable, over 1,500 ms breakdown; target under 800 ms [vendor-stated, no evidence base given]. — [Hamming 2026 guide](https://hamming.ai/blog/how-to-evaluate-voice-agents-2026)
- Endpointing latency bands: roughly 200-300 ms aggressive, 400-600 ms balanced, 700-1,000 ms conservative. — same Hamming page [vendor-stated]
- Preemptive/speculative generation: LiveKit enables it by default; `preemptive_tts` is off by default because it wastes compute on cancelled turns; defaults `max_speech_duration` 10 s, `max_retries` 3. — [LiveKit turn tuning docs](https://docs.livekit.io/agents/logic/turns/tuning.md)
- Deepgram Flux eager end-of-turn saves roughly 100-200 ms at the cost of 50-70% more LLM calls [vendor-stated]; `eager_eot_threshold` range 0.3-0.9, `eot_threshold` range 0.5-1.0 (default 0.7); eager event is cancelled by a TurnResumed event if the speaker continues. Telnyx's low-latency preset uses eager 0.4 / final 0.7 and warns of more false starts. — [Deepgram article](https://deepgram.com/blog/voice-ai-latency-why-pauses-read-as-hesitation); [Flux configuration docs via search](https://developers.deepgram.com/docs/flux/configuration); [Telnyx docs via search](https://developers.telnyx.com/docs/voice/stt/websocket-streaming/parameters/end-of-turn)
- Pipecat: VAD `stop_secs` default 0.2 s; Silero VAD local runs under 1 ms per 30 ms chunk; local VAD is about 150-200 ms faster than remote VAD (page's statement). — [Pipecat speech input docs](https://docs.pipecat.ai/pipecat/learn/speech-input.md)
- Fillers: a 2025 VR study (cited by Deepgram, not opened) reportedly found conversational fillers improve perceived response time without shortening processing, while wait indicators did not. Dasha says fillers make delays feel up to 40% shorter [vendor-stated]. Dasha recommends 5-8 varied filler phrases; Telnyx supports tiered fillers at 5/10/15 s; a filler must finish before the tool result or it gets cut off; a Retell forum report shows raw tool-call JSON being spoken before the filler fired (fix: separate tool-call deltas from text deltas in the stream handler). — [Deepgram](https://deepgram.com/blog/voice-ai-latency-why-pauses-read-as-hesitation); [Dasha fillers](https://blackbox.dasha.ai/docs/advanced-features/fillers); [Telnyx filler messages](https://developers.telnyx.com/docs/inference/ai-assistants/filler-messages); [Retell forum](https://community.retellai.com/t/llm-speaks-json-tool-payload-aloud-before-talk-while-waiting-activates/2366) (all search-only summaries)
- Pre-rendered audio and background audio during waits are suggested in the HF playbook; Retell offers "Talk While Waiting", typing sound and async tool execution. — [HF playbook](https://huggingface.co/blog/dvalle08/voice-agent-latency-playbook); managed-platforms note (2026-11-12)

### Inferences
- For a cascade on phone audio, a realistic target is P50 about 0.8-1.2 s with a P95 under 2 s; reaching the human 200-300 ms is not realistic for a cascade. The tail matters at least as much as the median.
- Cheap, reliable wins: pre-synthesise fixed lines (greeting, "one moment", "could you repeat that"), start a short acknowledgement while a tool runs, keep the first model reply to one short sentence, co-locate the agent near the STT/TTS regions and the carrier. Speculative generation is worth enabling only if the LLM call is cheap.
- Wait-time fillers should be tied to the specific tool (calendar check vs. lookup) and varied.

### Gaps
- No independent, dated, phone-audio latency benchmark of whole voice-agent stacks found; every stage figure is vendor-stated or from a small blog measurement.
- Region co-location savings: no sourced numbers found.
- Small-fast-model-for-first-words technique: no sourced evidence found.

---

## Turn-taking and end-of-turn detection

### Takeaway
2026 defaults are VAD plus a learned turn model (audio or semantic) rather than a bare silence timer; vendors publish few accuracy numbers, and none publish digit/address-specific numbers. Reading out numbers and addresses is the known weak spot, handled by longer maximum waits, entity-aware endpointing or a patient setting.

### Cited Findings
- LiveKit: recommended starting fixed endpointing min 0.5 s / max 3.0 s; with the audio turn detector defaults drop to 0.3 s / 2.5 s; Python-only "dynamic" mode adapts to pause patterns; if the hosted `v1` model gives no prediction within about 1 s the agent commits the turn anyway. Old text detector accuracy (English): 99.3% true positive, 87.0% true negative; its text overhead was 50-160 ms per turn. Audio detector: no accuracy numbers on the page, benchmark repo (eot-bench) referenced. Example on the page: text model committed at 2.76 s and 4.88 s mid-sentence, audio model waited to 6.41 s. No digit/address guidance on the page. — [LiveKit turn tuning](https://docs.livekit.io/agents/logic/turns/tuning.md); [LiveKit turn detector](https://docs.livekit.io/agents/logic/turns/turn-detector.md)
- Pipecat Smart Turn: default stop strategy; a third-party SDK summary quotes completion threshold default 0.5 and max-silence 2.0 s, and a conference talk cites 58.9% recall / 68.4% precision for an evaluation labelled Smart Turn v3 (not a guarantee for v3.2). — [search-only: soniqo guide and AI Engineer talk](https://soniqo.audio/guides/turn); [Pipecat docs](https://docs.pipecat.ai/pipecat/learn/speech-input.md)
- Pipecat speech-timeout alternative: `user_speech_timeout=0.6` used in the docs' example; by default every stop strategy must agree before a turn ends; `stop_mode=FIRST` ends on whichever decides first; docs recommend an upstream noise filter instead of raising VAD confidence/volume thresholds in noise; `start_secs` too high can miss "yes"/"no". — [Pipecat docs](https://docs.pipecat.ai/pipecat/learn/speech-input.md)
- AssemblyAI U3 Pro uses punctuation-aware end-of-turn after silence; per the 2026-11-12 note, entity-aware endpointing holds open for phone numbers and emails (min/max turn silence settings). — [AssemblyAI docs via earlier note and search](https://www.assemblyai.com/docs/voice-agents/u3pro-pipecat)
- Speechmatics recommends 0.5-0.8 s end-of-utterance silence for voice AI (earlier note).
- Vapi defaults: wait 0.4 s, heuristic endpointing 0.5 s after numbers / 0.1 s after punctuation / 1.5 s with none (earlier managed-platforms note) - i.e. a platform that explicitly waits longer after a number.
- ElevenLabs Agents: `turn_eagerness` eager/normal/patient and `turn_timeout` 1-30 s (earlier note).
- Krisp VIVA 2.0 (May 2026) adds Turn Prediction v3, which differentiates real interruptions from backchannel; Krisp states VAD misfires on background voices [vendor-stated]. — [BusinessWire](https://www.businesswire.com/news/home/20260506612131/en/Krisp-Launches-VIVA-2-0-Introducing-Voice-Infrastructure-for-Voice-AI-Agents) (search-only)
- Hamming: turn detection target under 400 ms, 400-600 ms warning [vendor-stated]. — [Hamming](https://hamming.ai/blog/how-to-evaluate-voice-agents-2026)

### Inferences
- No source compares learned turn models head to head on phone audio; do not assume one is best. Test on your own recorded calls containing addresses and phone numbers.
- Practical pattern for number capture: ask for a digit string in a mode where the agent waits longer (patient setting, higher min delay, or Vapi/AssemblyAI number-aware endpointing), echo back in chunks, and treat DTMF as fallback.

### Gaps
- No published error rates for turn models on digit strings or addresses (not found).
- Kyutai, Sesame, Krisp, AssemblyAI end-of-turn accuracy comparisons: not found in primary form; not opened.

---

## Interruptions (barge-in)

### Takeaway
Stopping speech fast on a real interruption while ignoring noise and "mm-hm" is the hardest tuning trade-off; the leading tools offer an audio backchannel classifier plus a resume-after-false-interruption behaviour, and noisy callers need background-voice cancellation tested on real calls.

### Cited Findings
- LiveKit recommended: interruption `min_duration` 0.5 s, `min_words` 0 (needs STT), mode `adaptive` if available else `vad`; `false_interruption_timeout` 2.0 s with `resume_false_interruption=True` so the agent resumes after a silent trigger. Adaptive handling is on by default in Python Agents 1.5.0+ on LiveKit Cloud; docs admit it can mistake a real interruption for a backchannel at the very start or end of an agent turn (`backchannel_boundary` setting). The blog gives no accuracy numbers. — [LiveKit tuning](https://docs.livekit.io/agents/logic/turns/tuning.md); [LiveKit blog via search](https://livekit.com/blog/adaptive-interruption-handling)
- HF playbook: raise interruption min words to 2-3 to filter single-word noises; too-low duration lets noise interrupt, too-high forces repeats. — [HF playbook](https://huggingface.co/blog/dvalle08/voice-agent-latency-playbook)
- Retell: `interruption_sensitivity` 0-1 (API default 1, dashboard default 0.9); if noise causes unwanted interruptions lower it, e.g. 0.9 to 0.8; very noisy settings make deliberate interruptions harder. Denoising modes: none / remove noise (default; leaves loud background speech) / noise plus background-speech cancellation (+$0.005/min, BVC strength default 0.8, lower to about 0.6 if quiet replies are suppressed). BVC risks: speakerphone or two equal-distance speakers, quiet or distant intended speaker, clean single-speaker audio (can drop short words), IVR/voicemail. Test on representative calls. — [Retell background-noise doc](https://docs.retellai.com/build/handle-background-noise.md)
- Hamming targets: speech suppressed within 200 ms of interruption onset; barge-in false positives and false negatives each under 5%; barge-in recovery above 90%, reprompt rate under 10% [vendor-stated]; check whether the agent acknowledges the interruption or restarts from the beginning. — [Hamming](https://hamming.ai/blog/how-to-evaluate-voice-agents-2026)
- Krisp claims background voices cause bots to miss real interruptions or hallucinate them, and telephony echo (agent audio looping back) can self-interrupt [vendor-stated]; a third-party blog says as little as 50 ms of TV chatter can trigger a false interruption and aggressive suppression can hurt recognition (low-quality source). — [BusinessWire](https://www.businesswire.com/news/home/20260506612131/en/Krisp-Launches-VIVA-2-0-Introducing-Voice-Infrastructure-for-Voice-AI-Agents); [CallSphere blog](https://callsphere.ai/blog/vw5e-webrtc-ai-noise-suppression-krisp-rnnoise-patterns-2026.md) (search-only)
- Deepgram says interruptions carry 40% of its Voice Agent Quality Index score [vendor-stated]. — [Deepgram](https://deepgram.com/blog/voice-ai-latency-why-pauses-read-as-hesitation)

### Inferences
- Resuming after a false trigger (rather than abandoning the sentence) is the single most useful guard against noisy-site callers; keep agent sentences short so that a cut-off loses little.
- After a real interruption, the agent should drop the old answer and respond to the new utterance, not replay.

### Gaps
- No public precision/recall for any backchannel-versus-interruption model (LiveKit, Krisp, Retell, Twilio) found.
- Coughs, TV and background voices: only vendor assertions found.

---

## Listening behaviour (backchannels)

### Takeaway
Evidence that agent backchannels improve experience is thin and mostly from robots and small studies or vendor marketing; implementation is mostly a setting plus the risk of stealing the turn.

### Cited Findings
- Retell offers `enable_backchannel` (default false), frequency 0.8 default and custom words; Vapi handles backchannel through stopSpeakingPlan (no toggle found); Bland says short acknowledgements do not interrupt; Twilio ConversationRelay has `ignoreBackchannel`. — earlier managed-platforms note; [Retell blog](https://retellai.com/blog/how-backchanneling-improves-user-experience-in-ai-powered-voice-agents) (marketing, no study data)
- A social-robot study reported participants preferred data-driven backchannels over rule-based or none; an EMNLP Findings 2024 paper (Todak) examined backchannel in a web agent and lowered backchannel volume to avoid interrupting; I did not see its results. — [NSF PAR](https://par.nsf.gov/servlets/purl/10503341); [ACL Anthology](https://aclanthology.org/2024.findings-emnlp.849.pdf) (search-only snippets)
- A 2026 speech-to-speech Turing study (28 humans, 9 systems, 2,968 judgments) found no system passed; bottleneck was paralinguistics, emotional expressivity and persona rather than understanding. Its abstract does not report backchannel or latency effects. — [arXiv 2602.24080](https://arxiv.org/abs/2602.24080)

### Inferences
- For a receptionist capturing details, sparse backchannels ("mm-hm" during long details) are plausible but unproven; the risk of mis-triggering a turn in a cascade is real. Treat as an A/B experiment, default off.

### Gaps
- No controlled study of backchannels in phone voice agents found; no implementation detail (how to emit audio without stealing the turn) found beyond platform toggles.

---

## Wording, prosody and text normalisation

### Takeaway
The best-documented guidance is to keep replies short, write numbers and symbols out as words, and give tools a strict format. Evidence on deliberate "um/uh" is mixed and mostly pre-2020 for synthetic speech.

### Cited Findings
- ElevenLabs prompting guide: TTS is best at alphabetical text; digits and symbols like "@" cause mispronunciation; example `john@gmail.com` becomes "john at gmail dot com"; two normalisation modes (LLM writes it out, or the platform normalises after generation); tool parameters should state formats, e.g. phone as digits only with an example; keep replies "under 3 sentences" unless asked; brief affirmations such as "I understand" and "Let me check that". The page does not cover punctuation/pauses, fillers, one question at a time, or repeating details back. — [ElevenLabs prompting guide](https://elevenlabs.io/docs/eleven-agents/best-practices/prompting-guide.md)
- Cartesia 2026 changelog: improved reading of dates, times and phone numbers and a `normalization` field (auto/off/locale); customers (Retell, Replicant) say Sonic reads phone numbers and codes well and Replicant had custom normalisers for emails and phone numbers [vendor/customer-stated]. — [Cartesia changelog 2026](https://docs.cartesia.ai/changelog/2026); [Cartesia/Retell story](https://cartesia.ai/customers/retell) (search-only)
- Earlier note: ElevenLabs Flash v2.5 does not normalise numbers by default; Cartesia and ElevenLabs support pronunciation dictionaries.
- Disfluency: Hassan, Lison and Halvorsen (arXiv 2412.12710) report inserting disfluencies into LLM output raised perceived spontaneity with slight cost to intelligibility, and all three TTS models tested produced artefacts; older work (Dall et al. 2014/2016; Szekely et al. 2019) found filled pauses help in natural speech, are rarely modelled well in synthetic speech and the benefit "was not clearly reproduced" in synthetic speech in 2014. — [arXiv 2412.12710](https://arxiv.org/html/2412.12710v2); [Dall, Wester, Corley 2014](https://www.cstr.ed.ac.uk/downloads/publications/2014/Dall_Wester_Corley_IS14.pdf); [Dall, Tomalin, Wester 2016](https://www.cstr.ed.ac.uk/downloads/publications/2016/Dall_Tomalin_Wester_SSW2016.pdf) (abstracts/snippets only)
- Retell/Telnyx/Dasha fillers: see latency section (varied, tool-specific).
- Drive-through data: repeat-order rate 34% AI vs 22% human-staffed (industry mystery-shop, cited by Deepgram) - a reminder that repetition and mis-hearing, not voice quality, drive complaints. — [Deepgram](https://deepgram.com/blog/voice-ai-latency-why-pauses-read-as-hesitation)

### Inferences
- Rely on the speech-to-text transcript pipeline, not the language model, to normalise: have the model emit spoken-form text ("two oh four, five five five, oh one two three") and verify with a test set of your real addresses, prices and times, since both the LLM and TTS normalisers can fail.
- Deliberate fillers: weak support; use at most a pre-recorded short acknowledgement, not synthesised "um" inside sentences.
- Ask one question at a time, vary acknowledgements and avoid parroting the caller: widely recommended but I found no primary data quantifying each.

### Gaps
- No source found quantifying benefit of SSML/emotion tags or pace-matching on phone callers.
- No primary evidence for "avoid repeating caller's words" or "one question at a time" (practitioner convention only).
- Hume, Sesame and Kyutai prosody/emotion controls not researched (not found).

---

## Audio quality (bandwidth, codecs, noise)

### Takeaway
Phone legs are normally 8 kHz G.711 narrowband and synthetic voices lose quality there; noisy callers benefit from denoising but background-voice cancellation can hurt, so test it. Direct data on TTS under phone codecs is very thin.

### Cited Findings
- Narrowband is 300-3,400 Hz (G.711), wideband 50-7,000 Hz; studies find wideband preferred; abrupt narrowband-to-wideband switching mid-call is itself perceived as an impairment; MOS from different bandwidths is not comparable; Cyara says PESQ covers narrowband only and recommends POLQA for wideband. — [NTIA ICASSP 2010](https://www.its.ntia.gov/publications/download/voran_icassp2010.pdf); [Cyara datasheet 2026](https://cyara.com/wp-content/uploads/2026/03/VoiceAssureTranscodingDatasheet2026.pdf); [eWeek](https://www.eweek.com/networking/hd-voip-requires-new-measurement-criteria/) (search-only)
- Vendor study on Indian languages (Caller Digital, 900 utterances, 45 speakers; vendor-run, not independent): TTS MOS premium neural 4.4 wideband vs 3.6 on G.711 (Hindi only, panel size not stated); an over-60 panel rated narrowband synthetic speech 0.5 MOS lower and asked for repetition 2.1 times more often; alphanumeric full-string recognition 88.7% wideband vs 68.3% G.711 vs 47.2% for G.711-to-AMR-NB tandem; phonetic prompting lifted G.711 to 89.1%. — [Caller Digital](https://caller.digital/blog/8khz-narrowband-telephony-asr-tts-benchmark-india-2026)
- Retell BVC and denoise guidance: see interruptions section. Krisp telephony model supports up to 16 kHz and needs the speaker near the mic (Telnyx doc, search-only). — [Telnyx release note](https://telnyx.com/release-notes/expanded-noise-suppression-ai-agents)
- Pipecat: for background voices or noise use an upstream filter (Krisp VIVA, ai-coustics, RNNoise) rather than loosening VAD thresholds. — [Pipecat docs](https://docs.pipecat.ai/pipecat/learn/speech-input.md)
- Telephony format facts (earlier note): Twilio/Telnyx streams are 8 kHz; TTS vendors offer mu-law 8000 output; Deepgram says use `container=none` to avoid clicks.

### Inferences
- Request 8 kHz mu-law straight from the TTS where possible and judge voices through the phone path, not on the vendor demo page, because ranking on wideband demos may not carry over.
- Office ambience / comfort noise to make silence feel less dead: the only related finding is the HF playbook's suggestion of background audio during waits; no perception study was found.

### Gaps
- Comfort noise and subtle ambience: no study found.
- Volume levelling and AGC for callers: no source found.
- Whether mobile callers' VoLTE/HD Voice (AMR-WB/EVS) legs survive through a US/Canada trunk to the agent: not found.

---

## Speech recognition for natural conversation

### Takeaway
Recognition errors on names, addresses and digit strings are the main non-voice cause of repeated questions; independent phone-audio benchmarks on these entity types do not exist, so build your own test set.

### Cited Findings
- Pipecat STT benchmark (September 2026, run by Daily; written up by Speechmatics, which has a model in it): 23 models; frontier semantic WER: Meta muse-voice-transcribe-1.0 0.83% (median time to final 392 ms, P95 1,292 ms), Speechmatics linden-1 1.05% (369/438), AssemblyAI universal-3-5-pro 1.22% (282/354), Soniox stt-rt-v5 1.27% (260/305), Deepgram nova-3-general 1.62% (247/298), Nemotron 1.95% (221/238). Audio is clean conversational English, no telephony or codecs; number formats ignored in scoring; P99 rests on about 10 utterances. Authors' point: a wrong address costs an extra turn that outweighs STT speed; errors that trigger actions matter more than overall WER. — [Hackernoon/Speechmatics write-up](https://hackernoon.com/pipecat-benchmarked-23-real-time-stt-models-for-voice-agents-there-isnt-one-winner)
- Telnyx (vendor run, Oct 2026, search summary, page 404 on re-fetch): on 8 kHz phone audio, spelled names and addresses gave 36-59 wrong words per 100 across streaming engines. — [search-only; Telnyx resource](https://telnyx.com/resources/telnyx-stt-vs-elevenlabs-scribe-benchmark) (could not re-open)
- Deepgram notes its benchmarks use 16 kHz read speech while contact centres run 8 kHz conversational audio (search summary). — [Deepgram benchmarks](https://www.deepgram.com/benchmarks)
- Caller Digital numbers on alphanumerics at G.711 (above). Keyterm/keyword boosting available: Deepgram keyterms, AssemblyAI keyterms up to 100 (earlier note).
- Earlier note: Artificial Analysis AA-WER includes a phone-number grouping rule but audio type unspecified.

### Inferences
- A repeat request ("could you spell that?") costs more naturalness than a 100 ms latency saving. Plan confirm-by-chunk and spell-back flows and compare candidate STTs on your own 8 kHz recordings of street names, local supplier names and digit strings, scoring entity-level exact match.

### Gaps
- No independent head-to-head of Deepgram/AssemblyAI/others on 8 kHz noisy phone entities; accent-specific data not found.

---

## Evidence on perception (what callers notice; hang-ups; uncanny failures)

### Takeaway
Large-scale data suggest voice choice barely moves hang-up rates; early-call factors (business name, greeting end, capability to book/transfer) matter more. Controlled research finds the human-likeness gap lies in paralinguistics, emotion and persona. Data on disclosure conflict.

### Cited Findings
- Upfirst (vendor) analysis of 450,702 inbound calls, 503 AI receptionists, published 2026-07-31 (secondary coverage only, original report not found): AI settings explain about 13% of hang-up variation; most hang-ups occur before the caller interacts with the AI; voice gender, greeting length and opening-question style showed no measurable difference once other factors were controlled; lower hang-ups associated with opening with the business name rather than the owner's absence, ending the greeting with a question, disclosing AI, noting calls may be recorded, and enabling booking/transfer/text. High raw hang-up often reflects the number's reputation. Correlational. — [NewsBytes](https://www.newsbytesapp.com/news/science/upfirst-report-finds-companies-fine-tune-ai-receptionists-to-cut-hang-ups/tldr); [LatestLY](https://www.latestly.com/agency-news/business-news-ai-customer-service-enters-next-phase-as-businesses-focus-on-optimisation-rather-than-adoption-report-7539584.html)
- Squadstack (vendor): 1,273 of 1,563 participants (81%) picked at least one AI call as human in a blind test of four recorded contact-centre calls (two AI, two human). — [SquadStack](https://www.squadstack.ai/blog/turing-test) (search-only, marketing)
- Academic S2S Turing test (Feb 2026): see backchannel section; no system passed; paralinguistics, emotion and persona were the bottleneck. — [arXiv 2602.24080](https://arxiv.org/abs/2602.24080)
- Deepgram's small developer survey: 61% of 40 reported flow issues; mid-50s quality scores at 3 s or more latency [vendor-stated]. — [Deepgram](https://deepgram.com/blog/voice-ai-latency-why-pauses-read-as-hesitation)
- Complaints named by practitioners: repetition and mumbled digits are where agents falter (JustCall, vendor, search-only); drive-through repeat orders 34% vs 22%.
- DigitalGenius (vendor, single unnamed customer, no numbers): shortening the opening message cut abandonment ("a dramatic drop"); page dates are inconsistent. — [DigitalGenius](https://www.digitalgenius.com/resources/blog/how-to-reduce-voice-ai-abandonment-with-one-simple-technique)
- Answering Service Care survey (2,000 US consumers): 22% would hang up immediately on AI; Invoca-linked 2026 report: 83% say AI should identify itself [both survey/vendor-stated, search-only]. — [CX Today](https://www.cxtoday.com/contact-center/why-ai-disclosure-could-make-or-break-customer-trust/)

### Inferences
- For a small business inbound line, content and capability (names, booking, handoff) likely dominate voice polish; this is consistent with the Upfirst correlations but is not causal proof.

### Gaps
- No peer-reviewed large-scale field study of inbound AI receptionists; no data on whether an offer of a human raises or lowers stay-on-line (only association in Upfirst for "transfers" enabled).

---

## Honesty and disclosure (US and Canada)

### Takeaway
Disclose at the start. Law on inbound AI receptionists is patchy: federal US rules found target AI voices on outbound calls; several states require clear disclosure when a bot might be mistaken for a person; Canada has no voice-specific rule found. Data on whether disclosure hurts are conflicting, with timing and wording mattering.

### Cited Findings
- FCC Declaratory Ruling (Feb 2024): AI-generated voices are "artificial or prerecorded voice" under the TCPA; this governs calls (consent, identification, opt-out for marketing), not a ban. It addresses outbound calling; I found no FCC rule on inbound AI receptionists. — [Orrick summary](https://www.orrick.com/insights/2024/02/Did-the-FCC-Really-Ban-AI-Generated-Voice-Calls-No-But-Restrictions-Apply); [Hunton](https://www.hunton.com/privacy-and-cybersecurity-law-blog/fcc-issues-declaratory-ruling-that-tcpa-applies-to-ai-generated-voice-calls) (2024 commentary; later changes not checked)
- California SB 1001 (2019 bot law): clear and conspicuous disclosure when a bot is used in a commercial transaction with intent to mislead about artificial identity; DLA Piper does not say it covers voice or give timing. California SB 243 (companion chatbots, effective 2026-01-01, private right of action) targets companion chatbots rather than business receptionists. Maine: clear and conspicuous disclosure if a bot may mislead consumers into thinking it is human, no proof of actual deception needed. New Jersey: disclosure at the start when bots communicate about sale/advertising of merchandise or real estate. Utah: sellers must disclose generative AI use if the consumer asks (unless already clearly disclosed); regulated professionals must disclose prominently at the start. Colorado AI Act: only for high-risk consequential decisions. — [DLA Piper, Jan 2026](https://www.dlapiper.com/insights/publications/2026/01/ai-disclosure-laws-on-chatbots-are-on-the-rise-key-takeaways-for-companies); [Multistate](https://www.multistate.ai/updates/vol-85-state-ai-chatbot-regulation-laws) (search-only)
- Unconfirmed: a guide claims California rewrites its bot section effective 2027-01-01 (SB 1119) and several states have 2027 effective dates; I could not confirm from a second source. — [Vaquill guide via search](https://www.vaquill.ai/blog/ai-chatbot-and-ai-disclosure-laws-by-state)
- Canada: Quebec Law 25 s.12.1 requires informing a person when a decision is made exclusively by automated processing (this is about decisions, not conversation); federal AI bills reported at second reading (secondary tracker, unverified); no CRTC/CASL rule on AI voice disclosure found. — [MNP Digital](https://mnpdigital.ca/insights/when-ai-listens-chatbots-conversations-and-privacy-data-collection-we-didnt-consent-to/); [Langlois](https://langlois.ca/en/?p=10539) (search-only, law-firm/advisory)
- Disclosure and engagement data conflict: Regal A/B tests (vendor) - delayed, softer disclosure after a greeting doubled calls that became meaningful conversations and were transferred (insurance qualification, outbound, absolute numbers not given); when disclosed only if asked, 2.7% of conversations in one education test included a question about being AI; announcing immediately led some to hang up sooner or answer robotically. Upfirst (inbound, observational) associates disclosure with about 20% lower hang-ups. — [Regal](https://regal.ai/blog/ai-agent-ethics-disclosure-timing); [NewsBytes on Upfirst](https://www.newsbytesapp.com/news/science/upfirst-report-finds-companies-fine-tune-ai-receptionists-to-cut-hang-ups/tldr)
- Regal suggested openings to test: "I'm Danny, a virtual agent on the support team - how are you?" and "Hi - I'm an AI-powered agent here to assist you." — [Regal](https://regal.ai/blog/ai-agent-ethics-disclosure-timing)

### Inferences
- The Regal tests are outbound sales; the inbound Upfirst data point the other way, so inbound disclosure is unlikely to hurt, and a short, friendly first-sentence disclosure ("virtual assistant for [business]") fits all of the above. Whether a natural voice is "worth less" after disclosure: no direct data found.
- Not legal advice; check state-specific rules and any provincial rules for the customer base.

### Gaps
- No primary statute text opened; Canada voice-specific disclosure law not found; no study isolating the value of a natural voice after disclosure.

---

## Testing naturalness

### Takeaway
Teams track conversation-level timing metrics (latency percentiles, overlap, interruption handling, silence gaps) with simulation and replay tools; MOS is rarely used for conversations, and thresholds are vendor-chosen rather than standard.

### Cited Findings
- Hamming: track P50/P95/P99 not averages (a 500 ms average can hide spikes past 3 s); interruption count per call and alert above 3, rate above 1 per call suggests timing problems; overlap rate under 3% of turns, awkward silences over 2 s under 5% of turns, turn-taking efficiency above 95% (from a second Hamming page); LLM-as-judge agreement with human reviewers about 90%+ [vendor-stated]; platform simulates interruptions, background noise at set SNR and accents; also names Maxim, Braintrust, Roark, Coval; DIY with OpenTelemetry and LLM-as-judge needs engineering and shows lower human agreement. MOS not mentioned. — [Hamming 2026 guide](https://hamming.ai/blog/how-to-evaluate-voice-agents-2026); [Hamming production](https://hamming.ai/blog/how-to-evaluate-ai-voice-agents-performance-in-production)
- CallMissed: perceived latency = last user word to first agent audio; p95 target about 1-1.5 s and trouble above 1.5-2 s; low WER does little for a laggy conversation. — [CallMissed](https://www.callmissed.com/blog/evaluating-voice-agents-beyond-word-error-rate) (search-only)
- Frameworks (earlier note): LiveKit exposes end-of-utterance delay, LLM TTFT and TTS TTFB metrics; Pipecat has TTFB metrics and open-source Evals; LiveKit Agent Simulations need LiveKit Cloud.
- Pipecat benchmark authors: use benchmarks to shortlist, own calls to decide; P99 from small samples is unreliable. — [Hackernoon](https://hackernoon.com/pipecat-benchmarked-23-real-time-stt-models-for-voice-agents-there-isnt-one-winner)
- Academic: the S2S Turing paper's 18-dimension human-likeness taxonomy and crowd annotation is a model for blind human evaluation; off-the-shelf AI judges were unreliable for Turing-test judgement. — [arXiv 2602.24080](https://arxiv.org/abs/2602.24080)

### Inferences
- A minimal programme: log per-turn response gap, interruption events and false-interruption resumes; run a small blind listening test of recorded test calls with a few real callers; track repeat-ask rate for names/addresses/digits and hang-up in the first 15 s as outcome metrics.

### Gaps
- No standard naturalness benchmark exists; MOS for full conversations (e.g. ITU P.805-style) not researched; independent evidence for vendor thresholds not found.

---

## Items not researched or not opened
- Kyutai (Moshi/Unmute), Sesame, Hume, PolyAI and Sierra engineering posts; full-duplex speech-to-speech as an alternative to cascades (one arXiv listing for NemotronLabs VoiceChat appeared in search, unopened).
- Stivers et al. 2009 and Sakuma et al. primary papers (only secondary summaries).
- Statute and FCC primary texts; CRTC guidance.
