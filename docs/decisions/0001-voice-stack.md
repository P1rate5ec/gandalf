# ADR 0001 — Voice stack

Dated 2026-11-12. Status: **architecture decided; vendor selection pending a measured
bake-off that needs accounts (Bobby's approval)**.

Evidence: `docs/research/2026-11-12-*.md` (primary docs and pricing pages fetched
2026-11-12; every latency figure in them is vendor-claimed, none measured by us). No
provider credential exists on this machine, so no live or audio test has been run. Nothing
below calls any option "the most realistic"; that is what the bake-off is for.

## Options evaluated

| | A. Managed agent platform | B. Speech-to-speech model over SIP | C. Cascaded pipeline on an open framework | D. Carrier-hosted speech relay |
|---|---|---|---|---|
| Examples | Vapi, Retell, ElevenLabs Agents | OpenAI realtime / live models with native SIP; Gemini Live via a bridge | LiveKit Agents (Node and Python), Pipecat (Python) with separate STT, LLM, TTS | Twilio ConversationRelay |
| Who runs turn-taking and audio | Vendor | The model | Framework we run or rent; open turn-detection models | Carrier |
| Where our brain sits | Behind a "custom LLM" endpoint, with features lost per vendor | Prompt and tools only; the model words and speaks the reply itself | In-process as the LLM step | Behind a text WebSocket |
| Gate text before it is spoken (R-11) | Yes, in custom-LLM mode | **No.** The vendor's own docs say spoken output is not guaranteed to match text and pre-playback checks must be built into the audio path | Yes | Yes |
| Exact transcript of what was said | Vendor transcript | Approximate ("may contain mistakes") | Exact text sent to TTS, truncated on interruption | Exact text; interrupt event reports what was spoken |
| Interruption handling | Vendor-tuned, few knobs | Native full duplex | VAD plus turn model; LiveKit resumes after a false interruption; many knobs | Configurable sensitivity; fewer knobs |
| Phone noise handling | Vendor | Model | Telephony-tuned noise cancellation (cloud transport or a licence) | Carrier STT |
| Telephony, DTMF, transfer | Built in | Native SIP, REFER; DTMF documented on one model family only | SIP trunk in, DTMF, REFER transfer (LiveKit); Pipecat's real SIP goes through its cloud | Native; transfer by TwiML |
| Per-turn latency metrics exposed | Dashboard | Little | End-of-utterance delay, model first token, TTS first byte | Little |
| All-in list cost per minute (research arithmetic) | about $0.11 | about $0.05 to $0.10 | about $0.03 to $0.06 | about $0.10 |
| Lock-in | High: agent config and call flow live with the vendor; frequent deprecations noted | Medium: prompt and tools are ours, voice behaviour is the model's | Low: each of telephony, STT, LLM, TTS swaps alone | Low to medium: carrier-bound, brain is ours |
| Operations | Lowest | Low | Highest if self-hosted; moderate on the framework's cloud | Low |
| Local testing without a phone | Vendor simulators (some lost in custom-LLM mode) | Text or audio over WebSocket | Text-mode tests run offline; our simulator drives the same brain | Our simulator drives the same brain |

Cost context at the assumed volume (A-01, about 1,200 to 4,200 minutes a month): every
option lands between roughly $40 and $460 a month. Cost does not decide this.

## Decision 1 (made): the brain speaks text and sits behind one transport seam

The receptionist's dialogue, tools, guards and records are our code and exchange text and
events with a `VoiceTransport`. Chosen for controllability and auditability, not for voice
quality:

- R-11 (no unbacked price is ever spoken) and AC-9 (the transcript is correct) need text
  that can be checked before it becomes audio. Option B cannot give that today by its own
  vendor's account.
- It keeps the vendor choice reversible and lets the whole receptionist be tested with no
  account at all, which is the only work possible right now.

Rejected: building the receptionist inside a managed platform's dashboard (A as primary),
because the business rules would live in a vendor and the public/owner separation,
negotiation policy and audit trail could not be enforced by us. Rejected as primary: B,
for the reason above. B stays in the bake-off as the naturalness reference, so the cost of
this decision is measured rather than assumed.

## Decision 2 (recommended, awaiting approval and measurement): candidates for staging

1. **Primary candidate: C with LiveKit Agents (Node), a telephony-tuned streaming STT and a
   low-latency TTS, SIP trunk from a carrier.** Reasons: same language as the brain, so
   it runs in-process; the richest turn-taking controls and the only documented
   false-interruption recovery; per-turn metrics that make AC-2 measurable; cheapest per
   minute; every component swappable. Cost: more moving parts. Start on the framework's
   hosted cloud for staging (noise cancellation and the full turn model are cloud-only),
   keep self-hosting as an exit.
2. **Comparator: D, Twilio ConversationRelay.** Its message shape maps almost one-to-one
   onto `CallSession` (text in, text out, interrupt with spoken prefix, DTMF, handoff by
   TwiML), so the adapter is small and there is no media server. Fewer turn-taking knobs
   and no published latency.
3. **Reference only: B**, same scripts, to hear and time what a speech-to-speech model does.

## Bake-off protocol (Phase 1b, before any vendor is called better)

- Same ten scripted calls per candidate from a real mobile phone, half with recorded
  job-site noise: greeting, interruption mid-sentence, long pause, address with
  correction, phone number read-back, product price, emergency phrase, transfer, silence,
  hang-up mid-booking.
- Measured from call recordings and transport metrics, not impressions: time from end of
  caller speech to first assistant audio (p50, p95), time for assistant audio to stop
  after barge-in, count of false interruptions and of talk-over, word errors on a fixed
  list of names, street names and digit strings, task completion against the fixture's
  end-state assertions.
- Naturalness: Bobby ranks blind recordings, forced order, with the reason written down
  (TRACE). That ranking, with the measurements, selects the vendor.
- Pass bar proposed for AC-2: p95 response under 1.5 s and assistant audio stops within
  0.5 s of barge-in. To be confirmed against the first measurements.

## The existing cellphone number (Q-13, Q-14): findings that change the plan

- **Forward on no-answer** keeps the owner as first responder but callers wait the
  carrier's 5 to 30 second ring timer before the receptionist answers, and it displaces
  the carrier's own voicemail (one carrier documents that it does not work while
  voicemail is active).
- **Forward all calls** gives a prompt answer, but then the receptionist cannot transfer
  a caller back to that same cell number (it would forward again). The owner needs a
  second line, or transfers go to the owner endpoint or app.
- **Porting** the number to the carrier gives full control and clean transfers, and is the
  least reversible.
- The original caller's number is not guaranteed to survive forwarding on every carrier;
  it must be tested on the client's carrier before launch.

Recommendation: start with forward-all to a new receptionist number during agreed hours
(reversible from the handset in seconds), a second inexpensive line for the owner as
transfer target, and decide on porting after a month of real calls. None of this happens
without the client's and Bobby's approval.

## Per-unit costs recorded (list prices, fetched 2026-11-12, to re-confirm before signing up)

| Item | Unit price | Cheapest known alternative |
|---|---|---|
| Carrier inbound minute, US local | about $0.0085 | SIP minutes on the framework cloud's included allowance |
| Phone number | about $1.00 to $1.15 a month | — |
| Streaming STT | $0.0025 to $0.0065 a minute | lowest listed tier |
| TTS | $0.009 to $0.03 a minute | lowest listed tier, subject to the listening test |
| Framework cloud agent session | $0.01 a minute, free plan for development | self-host on a small VM |
| Carrier speech relay (D) | $0.07 a minute | option C |
| Managed platform fee (A) | $0.05 to $0.08 a minute plus models | option C |
| Language model | about $0.001 to $0.02 a minute by model | smaller model, subject to evaluation |

## What would reverse this

- The bake-off shows cascaded turn-taking is clearly worse to callers than B and tuning
  does not close the gap: move to a hybrid (speech-to-speech voice, tools and facts still
  server-gated, post-call transcript audit) and accept a weaker R-11.
- A vendor ships verifiable pre-playback text gating for speech-to-speech.
- Volume or staffing makes running a framework not worth it: move to A in custom-LLM mode;
  the brain does not change.
