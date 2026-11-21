# A phone voice that sounds real: what decides it, and what this design is missing

Research date: 2026-11-21. Every web source was accessed on 2026-11-21 and is listed at the end
with its type. Nothing here was measured by us: no vendor account exists, no call has been placed,
and every figure is the source's own. Tags used in the text:

- **[doc]** vendor documentation, fetched.
- **[vendor]** a vendor's own measurement or claim, fetched.
- **[paper]** a preprint or peer-reviewed paper, abstract or summary page fetched.
- **[independent]** a benchmark not run by a seller of the thing measured, fetched.
- **[search]** seen only as a search-result summary, page not opened. Treat as a lead, not a fact.
- **[inference]** my reasoning from the sources or from this repository's code.
- **[not verified]** looked for and not found, or not looked up.

This builds on `docs/research/reports/Natural sounding voice agent options.md` (2026-11-13), which
already covers the text-to-speech leaderboard, prices, the speech-to-speech arenas and the first
pass on latency. It is not repeated. This report adds: turn-taking benchmarks published since,
the entity-recognition evidence, Caribbean English, conversation craft, the "code must speak this
sentence exactly" problem, and a gap list checked against the code as it stands on this branch.

## The short version

1. A caller decides "robot" from timing and from being misheard, not from timbre. The three
   failures that do it are: being cut off while reading out a number, a silent second or two
   before an answer, and the agent stopping (or not stopping) at the wrong moment.
2. The most useful 2026 finding for this project: digit and address errors on the phone are
   mostly an end-of-turn problem, not a recognition problem. The turn closes in the pause
   between digit groups and the tail is lost. The fix is per-question listening behaviour, and
   this project's brain already knows which question it just asked. Nothing carries that
   knowledge to the transport today.
3. The cascade behind a text seam is still the right architecture for an agent that must speak
   checked text. The framework vendor whose stack the decision record names now says so in its
   own documentation, and no speech-to-speech vendor has shipped exact speech.
4. The project's own protocol makes natural turn-taking harder than usual in one place: a
   read-back counts only when reported "played in full". One "mm-hm" from the caller during a
   read-back, treated as an interruption, voids it. That interaction is not designed yet.
5. Several code-spoken lines read like a phone menu ("Say yes or press 1, or say no or press 2"),
   and money, percentages and times are emitted in written form ("1,249.50 EUR", "8.25%",
   "10:30 AM") for a speech engine to guess at. Both are fixable now, without any account.

## 1. Turn-taking

### What people do

Gaps between turns in human conversation are of the order of 200 ms, while planning a spoken
reply takes over 600 ms; people manage it by predicting the end of the other's turn and planning
early (Levinson and Torreira 2015) [search, primary paper not opened]. TurnBench (August 2026,
30 hours of hand-labelled two-person English conversation) measured listeners beginning a turn
transfer a median of 151 ms before the other speaker finished [paper]. No machine in that
benchmark matched it. A machine that waits for silence and then starts thinking is structurally
late; the only question is by how much.

### End-of-turn detection: measured numbers

TurnBench compared 14 systems on recall (did it notice the turn ended), false-positive rate (did
it cut in during a mid-turn pause) and latency [paper]:

| System | End-of-turn recall / false positives | Median latency |
|---|---|---|
| Silence threshold (a realtime vendor's server VAD) | 0.955 / 0.525 | 282 ms |
| Same vendor's "semantic" mode | 0.303 / 0.018 | 793 ms |
| Smart Turn v3 (open, audio-based) | 0.752 / 0.047 | 1,017 ms |
| Voice activity projection (research model) | 0.845 / 0.055 | 368 ms |
| A full-duplex speech model (end of turn only) | 0.657 / 0.022 | 1,234 ms |

Reading: a silence threshold cuts in on about half of mid-turn pauses. "Semantic" is not a
guarantee: one widely used semantic mode almost never cuts in but misses 70% of real turn ends
within the scoring window, which a caller hears as a long dead pause. The paper's conclusion is
that no system is fast, selective and high-recall at once. The corpus is studio audio; it has no
phone audio and no digit strings.

LiveKit's audio-based turn detector v1 (June 2026) is scored on the vendor's own open benchmark
(eot-bench, real user turns, 14 languages): 9.9% false cut-offs at a 300 ms budget and 4.5% at
600 ms, against 12.9% and 9.9% for Deepgram Flux; 543 ms mean latency at a 5% false cut-off rate
[vendor]. The benchmark suite and data are open, so it can be re-run. The post says nothing about
8 kHz audio or dictation. The full model runs only on the vendor's cloud; a smaller open-weight
"v1-mini" runs locally on CPU with no published numbers. The older text-based detector is
deprecated [doc]. Default endpointing delays with the audio model: 0.3 s minimum, 2.5 s maximum
[doc]. The same documentation gives the one sentence that matters most here: "Seven" completes
"How many guests?" and only begins "What's your phone number?" [doc].

A streaming recogniser with built-in turn detection (Deepgram Flux) exposes an end-of-turn
confidence threshold (0.5 to 1.0), an optional eager threshold (0.3 to 0.9) that fires early so
the model can start speculatively, and a hard timeout of 5,000 ms by default [doc via search;
the defaults differ between wrappers, so read the vendor page before relying on them].

### Pauses while a caller thinks or reads a number

AssemblyAI (2026-11-19) attributes digit and alphanumeric errors on voice agents mainly to
endpointing: pauses between spoken digit groups are longer than conversational pauses, a partial
string reads as a finished thought, and "the telltale sign is a correct beginning with a missing
tail" [vendor]. Its mitigations are all per-question:

- send the agent's last question to the recogniser as context (their figure: 8.9% fewer word
  errors, 16.4% with a context prompt; place names 30.7% fewer errors, names 21.8%) [vendor];
- raise the minimum and maximum turn silence while a value is being captured (for example to
  1,000 ms and 2,400 ms) and restore them afterwards [vendor];
- swap the keyword list by conversation stage (up to 100 terms) [vendor];
- force the end of turn once the value is complete [vendor].

A contact-centre vendor publishes the same idea as product behaviour: 0.65 s of silence ends a
turn after a confirmation question, up to 1.6 s after an explanation, and completion is judged
against the question asked (a partial number is unfinished) [vendor]. Earlier notes recorded that
one managed platform waits 0.5 s after a number, 0.1 s after punctuation and 1.5 s with none.

No vendor publishes error rates for turn detection on digit strings or addresses, on phone audio.
That has to be measured on our own calls [not verified anywhere].

### Barge-in, false interruptions and backchannels

A study of a large deployed phone system (cited as Alibaba, KDD 2022) found 89% of detected
interruptions were not real: listening noises, background sound, echo of the system's own voice,
or an early turn [vendor citing a paper; the paper was not opened]. So the default behaviour,
"stop when any speech energy arrives", is wrong nine times in ten on a phone.

What exists in late 2026:

- **A classifier after voice activity detection.** LiveKit's adaptive interruption handling
  decides from acoustics whether speech during agent output is a real barge-in or a backchannel,
  before any transcript. It publishes no accuracy figure. Documented weak spot: in the first and
  last second of an agent turn it can mistake a real interruption for a backchannel, so it falls
  back to plain voice activity there (`backchannel_boundary`, default 1.0 s each side, Python
  only). Free on the vendor's cloud; metered elsewhere; falls back to plain detection when the
  service is unreachable [doc].
- **A confidence threshold before barge-in fires** on a carrier's assistant product (range 0 to
  1, default off, 0.4 suggested) [search].
- **An intent model.** One vendor's test on generated calls where the caller said nothing that
  needed an answer: a word list stopped the agent 94.5% of the time, an intent model 2.9%
  [vendor].
- **Protected utterances.** The same vendor's published policy: emergency instructions, required
  disclosures and key messages are not interruptible; the agent keeps talking and keeps the
  caller's words for afterwards. When unsure, finish the sentence [vendor].
- **Resume after a false interruption.** Documented on LiveKit (2.0 s timeout, then the agent
  resumes its sentence; recorded in the earlier notes).
- **Removing background voices before detection.** A noise-suppression vendor claims 3.5 times
  fewer false voice triggers [search]; a recogniser vendor advises feeding cleaned audio to
  detection and the original audio to transcription, and only if tuning is not enough [search].

Post-interruption recovery is now treated as its own evaluation axis (IHBench, June 2026): not
whether the agent stopped, but whether the workflow is in a correct state afterwards [search].
The practitioner list of what goes wrong (AAIF, 2026-10-27): replying during a thinking pause,
talking over a correction, confirming before the outside system has answered, saving unplayed
text into history, acting on a superseded proposal, echo, and averages hiding the slow tail
[independent]. This project's `/spoken` prefix rule already solves "unplayed text in history";
few stacks do.

Should the agent itself say "mm-hm"? No controlled phone study supports it (earlier notes), and
fillers spoken by an agent overlapped the user 47.9% of the time for one system in a 2026
benchmark [search of Full-Duplex-Bench-v3]. Keep it off.

## 2. Latency

### What a caller perceives

- Human gaps: about 200 ms (above). No agent reaches this; the realistic aim is "a person who
  took a breath", not "instant".
- The telephone network's own planning rule (ITU-T G.114, 2003, in force): keep one-way
  transmission delay under 400 ms; under 150 ms most uses are unaffected [search of the ITU
  summary]. This is network delay, and it is added on top of everything the agent does. A mobile
  caller already has a few hundred milliseconds of it in each direction.
- A carrier's published budget for a cascade (dated November 2025): speech-to-text 350 ms target
  and 500 upper limit; model first token 375 and 750; text-to-speech first byte 100 and 250;
  **mouth-to-ear turn gap 1,115 ms target, 1,400 ms upper limit**; platform-only 885 and 1,100
  [vendor]. That is a seller's own target and it is above one second.
- Controlled studies exist only for multi-second delays: in a 2025 study with model-driven
  virtual agents, delay became markedly less bearable beyond 4 s and natural fillers improved
  perceived response time; a separate study found agents using fillers were judged less
  intelligent [search]. There is no sourced millisecond threshold for phone agents; the "800 ms"
  figure in circulation is a vendor assertion (earlier notes).

### What is achievable now

| Measurement | Figure | Type |
|---|---|---|
| Three managed platforms, 500 production calls each, end of caller speech to start of agent speech (March 2026) | medians 680 to 850 ms, p95 920 to 1,180 ms | [search] third-party study, not opened |
| A carrier's relay product, internal benchmark | p50 491 ms, p95 713 ms | [vendor] scope not disclosed |
| Caller-side measurement over real phone calls, five platforms (August 2026) | best median 1,296 ms | [search] cited by the winner; repository returned 404 |
| An evaluation vendor's benchmark of eight provider-chosen stacks | mean turn 1.27 to 3.08 s | [search] |
| Small hands-on cascade (earlier notes) | perceived p50 1,392 ms, p95 3,384 ms; about 1.7 s of silence on tool turns | [independent, n=23] |
| Speech-to-speech models, 30-day monitor (earlier notes) | about 1.33 s voice to voice | [search] |
| Newest full-duplex model, vendor figure (earlier notes) | 0.798 s | [vendor via third party] |

Reading [inference]: server-side figures of 500 to 850 ms and caller-side figures of 1.1 to 1.4 s
describe the same systems; the difference is the phone network. A tuned cascade and a
speech-to-speech model are within a few hundred milliseconds of each other at the median. The
cascade's weakness is the tail (a slow first token) and tool turns, not the median. The decision
record's addendum target of 0.8 s median is reachable only if it is defined server-side; measured
at the caller's ear, a carrier's own target is 1.1 s. Define which one the bar means before
measuring.

### Techniques and their risks

| Technique | Gain | Risk | Fit here |
|---|---|---|---|
| Streaming every stage; speak the first sentence as soon as it is checked | the baseline; without it nothing else matters | none | done in the brain (`say` events are flushed as produced) |
| Persistent connections, components in one region near the carrier's media edge | tens of ms per hop; cuts the tail | lock-in to a region | transport and hosting decision |
| Matching audio format end to end (8 kHz mu-law from the speech engine) | avoids silent resampling | none | transport configuration |
| Speculative ("preemptive", "eager") generation: start the model on a likely end of turn | 100 to 200 ms [vendor]; on by default in one framework | 50 to 70% more model calls [vendor]; **a tool call started speculatively is a side effect on a turn the caller had not finished** | allowed only if the brain can run a speculative turn with tools held; today one `/input` is one committed turn, so leave it off |
| Pre-rendered audio for fixed lines | removes model and synthesis time for greeting, read-back frames, outcomes | timbre or loudness mismatch if rendered with different settings (section 3) | natural fit: many lines are code-spoken |
| A short spoken acknowledgement before a tool call | covers 1 to 2 s of silence | overlap with the caller (47.9% for one system); judged less intelligent when overused; "one moment" followed by a refusal sounds false | must be a code-owned line, tool-specific, said only once the turn is committed, and only when the wait passes a threshold |
| Shorter replies and a faster model for the first sentence | first token dominates the variance | quality | evaluation decides |
| Prompt caching | lower first-token time on a long fixed prompt | none | the prompt is already built to be identical each turn |

One property of this design costs time and should be measured rather than assumed [inference
from `src/receptionist/lookahead.ts` and the kernel design, section 5.3]: a sentence the model
writes before a tool call is dropped, by design. So on any tool turn the caller hears nothing
until the tool has run and a second model call has produced a sentence, or the tool result's own
`speak` text arrives. That is two model first-token times plus the tool. The council review of
2026-11-15 already named this ("dead air ... allow a short filler line owned by code"); no such
line exists in `src/` yet.

## 3. The voice itself

### On a phone line

Inbound calls from the public network should be assumed to arrive as 8 kHz G.711; wideband
codecs are transcoded at carrier edges and carriers commonly refuse them [search, mostly old
sources; confirm with the chosen carrier]. So the earlier report's advice stands: judge voices
only through the real phone path, and prefer consonant clarity, steady level and no leading
silence over expressiveness.

### Saying numbers, money, dates, names and places

The consistent advice from speech vendors is to send words, not symbols: alphabetic text reads
best, "@" and digits cause errors, the fastest models skip number normalisation, and
normalisation is locale-dependent (earlier report). Phone-number style is contested: digit by
digit with a pause between groups (two platforms), or in pairs (one platform, citing uneven
pauses and cut-offs); one support product shipped "slower read-backs for confirmations" as a
feature in August 2026; and a user reports that pause punctuation is honoured by some voices and
ignored by others [search]. So the pause marks in a read-back must be tested per voice.

Names and place names need a pronunciation lexicon. Engines differ: alias (respelling) entries
and IPA entries on some, a per-request lexicon on others, no custom lexicon on at least one large
cloud voice, English-only phoneme tags on another [search; one doc]. An alias list ("say X as Y")
is the portable form; keep it in our own configuration and compile it per engine.

### One persona, and code-spoken sentences that do not sound like a different speaker

No source studies the "exact sentence in the middle of a natural conversation" problem directly
[not verified]. What the sources do establish:

- Synthesising text in separate requests gives "abrupt changes in prosody from one chunk to
  another"; one vendor's fix (conditioning on up to three earlier request ids) requires the
  earlier audio to have finished, is unavailable on its newest model, and so does not suit live
  streaming [search of the doc]. Other engines keep prosody through one persistent connection
  with a context id per utterance [search].
- A speech model cannot be made to read a script; a framework's own comparison lists scripted
  speech as "No" for both kinds of realtime model and "Yes" for a cascade [doc].
- Mixing a speech-to-speech voice for chat with a separate engine for exact lines would change
  the speaker mid-call (earlier report, an inference there too).

What follows [inference]: the robot-switching-voices effect has four causes, and each is ours to
control in a cascade.

1. **Different audio source.** A pre-rendered clip made with another model version, speed or
   output format will not match live speech. Render every clip with the production voice, model,
   settings and 8 kHz format, key the cache on all of them, and re-render when any changes.
2. **Different register.** Model sentences are conversational; code sentences are written like
   forms. This is a writing problem (section 5), not a synthesis problem.
3. **A seam in the prosody.** A model sentence and a code sentence in the same turn should go
   through the same synthesis context in order, so the engine carries intonation across. If the
   code sentence is a cached clip, put it at the start of a turn or after a natural pause, not
   glued to the end of a live sentence.
4. **A seam in the timing.** A cached clip starts instantly; a live sentence starts after
   several hundred milliseconds. An instant reply to a complicated question sounds canned. Give
   cached lines the same small onset delay as live ones.

### Disfluency, emotion and expressiveness

Inserting "um" into synthesised speech raised perceived spontaneity and cost intelligibility, and
produced artefacts in all three engines tested; a 2026 listening study found people preferred
emotional fit over realism and marked down theatrical delivery (both in the earlier report). For a
receptionist: no scripted "um", no laugh tags, a calm steady register, and the one expressive
change worth having is slower and lower for bad news and for read-backs.

### Caribbean English, creoles and code-switching

Evidence is thin and it all points one way.

- A regional university's speech challenge (late 2025; 28,000 thirty-second clips of Caribbean
  broadcast speech, hand transcribed) opens with the statement that mainstream recognisers
  "regularly fail for Caribbean accents". It publishes no baseline error rate [independent, no
  numbers].
- A 2025 paper proposing an emergency-call design for Caribbean-accented speech calls the
  degradation on non-standard English "systematic" and treats low recognition confidence as a
  signal to route to a person. It reports no measurements [paper].
- On Jamaican Patois (a creole, not accented English) the best general model scored about 0.89
  word error rate against about 0.05 on standard English, on music audio, one study [search].
- General accent studies: non-American accents cost 2 to 12 points of word error rate depending
  on the system (2022); a 2020 study found 0.35 against 0.19 by speaker group on commercial
  engines [vendor summary of papers]. Realtime voice agents lose task success under accents,
  noise and phone compression on every provider tested (two 2026 benchmarks, section 8).
- Code-switching research covers a few large language pairs; nothing was found on English with
  a Caribbean creole in any commercial engine [not verified].
- Voices: only marketing pages were found for Caribbean-accented synthetic voices, one vendor
  argues generic "Caribbean" voices blend several islands into an accent from nowhere, and no
  engine was confirmed to offer a locale-tagged voice for any Caribbean country [search].

What follows [inference]: (a) do not pick a recogniser from a leaderboard; the test set must be
recordings of the actual caller population, scored on names, numbers and place names, split by
speaker. (b) Expect standard-register Caribbean English to work acceptably and basilectal creole
to fail; the design answer to failure is the one this project already has, a fast and graceful
route to a callback or a person, triggered earlier. (c) A fake local accent is a larger risk than
a neutral one; if a local voice is wanted, a consented clone of a real local speaker is the route,
and that is an owner decision with a consent form. (d) Local place names, surnames and product
names go into both the recogniser's keyword list and the voice's lexicon, from one configured
list. (e) Phone-number grouping, date order, clock style and the spoken name of the currency are
locale settings; "dollars" is ambiguous wherever a local dollar and the US dollar are both in
use, so the spoken form must name the currency [general knowledge, not sourced].

## 4. Listening

### Names, numbers, emails and addresses

VoiceCodeBench (hosted by an independent evaluation company, updated 2026-09-24; 300 human
recordings, 1,482 entities, raw audio with no hints, audio conditions not stated) [independent]:

- phone numbers 96.7 to 100% for the top four recognisers, dates about 100%, person names 94 to
  100%, reference codes 93 to 95%;
- **email addresses 66 to 80%, postal addresses 55 to 70%** for the same four;
- the best model got every entity in a recording right only 67.67% of the time; streaming
  general-purpose models sit between 46% and 59%.

Vendor figures on a shared open benchmark put phone-number error between 2% and 10% and overall
entity error between 13% and 50% depending on the recogniser [vendor, comparing itself]. The one
independent benchmark and the vendor's own disagree sharply about that same vendor (lowest of
twenty on one, best on the other, different model versions), which is the usual reason to test
on our own audio. A carrier's test on 8 kHz spelled names and addresses reported 36 to 59 wrong
words per 100 (earlier report, vendor-run).

So [inference]: digits and dates are nearly solved when the turn is not cut short; emails and
street addresses are not solved by any engine, on clean audio, before phone compression, noise
or accent. An agent that asks for an email by voice will be wrong about one time in four. The
human answer is to not ask: confirm by text message to the number just verified, and treat an
address as "enough for the team to find you", read back in the caller's own words.

### Noise

A construction caller brings wind, engines, tools and other voices. The levers, in the order the
sources suggest: a recogniser trained for phone audio; voice-activity threshold tuning;
background-voice removal ahead of detection only (keeping the original for transcription); one
managed platform sells this as a $0.005 per minute option and warns it can drop short words on
clean audio (earlier notes). One vendor reports 37% fewer recognition errors on its noisiest test
calls with a separation model [vendor]. A telephony-tuned noise model is cloud-only on the
framework the decision record names (ADR 0001).

### Keyword boosting and context

Two recognisers document up to 100 boosted terms, changeable mid-stream at no charge on one;
arbitrary codes cannot be listed but surnames, towns and product names can [vendor]. Passing the
agent's last question as context is the cheaper and larger win (figures in section 1).

### Confirming without sounding like a machine

What people do (receptionist training material, section 5): repeat a number back in groups,
check the spelling of a name, and confirm one thing at a time. What agent vendors add: confirm
more aggressively on a phone than on a web widget because mobile audio drops consonants; collect
one item, confirm it, move on [search]. A fully scripted spell, read back, correct and confirm
sequence raised task success in one benchmark and added 21 to 28 seconds per call (earlier
report). So confirm what matters (the callback number, the appointment) explicitly and everything
else implicitly ("Okay, Marcia, and what's the job?"), and never read back a value the caller
gave clearly and the system does not need exactly.

## 5. Conversation craft

### What good receptionists do

From training guides (a public health service's reception guide, a university module, answering
services; all practitioner advice, no measured outcomes) [search]:

- greet with the business name and an offer of help, warmly; the delivery matters more than the
  script;
- let the caller finish; then restate the concern so they know they were heard;
- with an angry caller, do not mirror the tone; stay calm and clear, which tends to settle them;
- take a message as a checklist: name with spelling checked, number repeated back with area
  code, reason in a sentence, time;
- before a transfer say why, to whom, and ask; a warm transfer briefs the colleague first;
- never leave a silent hold unannounced;
- close by saying what will happen next, and do it.

The one large field dataset on agent greetings (450,702 calls, earlier report, vendor-run,
correlational) agrees on the opening: business name first, end the greeting on a question,
disclose, offer booking or a person.

### How agents encode it

Prompting guides from model and platform vendors converge on: a named personality and tone; a
variety rule, because a model repeats sample phrases almost word for word; examples of the
register wanted; short sentences; one question at a time; an explicit instruction for unclear
audio (ask again rather than guess); a preamble phrase before tool calls; an explicit hand-off
rule [doc, partly read; search]. What none of them can encode in a prompt is timing; that lives
in the transport.

### Exact sentences that must not sound like a recording

This project speaks more by code than most: the disclosure, read-backs, prices, slot offers and
every outcome line. That is the right safety design and it is where the "robot" risk is highest.
Rules that follow from sections 3 and 5 [inference]:

1. **Write code lines the way the persona talks.** Contractions, first person, no instructions
   in the imperative, no "please say yes or press 1". The exactness requirement is about facts
   (the amount, the time, the number), not about stiff framing.
2. **Fix the facts, vary the frame.** A read-back has a fixed slot ("eight seven six, five five
   five, zero one four two") and a frame around it. Keep three or four approved frames per line
   and rotate them deterministically (by turn number), so a second read-back in the same call is
   not word-for-word the first. Every variant is still code, still audited, still a prefix
   target for `/spoken`.
3. **Let the model lead in, let code land it.** "Let me read that back" may be the model's;
   the read-back is code's. The kernel design already separates these; the seam is smooth if
   both pass through one synthesis context.
4. **Keypad instructions are a second resort.** A person does not say "press 1". Offer the
   keypad only after an unclear spoken answer, as the design's own
   `unclear_replies_before_keypad` already does for the model path. The fallback path
   (`LINES.fallback_read_back`) says it every time.
5. **Disclosure in one breath.** First sentence, short, in the persona's voice, then the
   business name, then a question. A three-sentence legal preamble before "how can I help" is
   where callers hang up.
6. **Say why before a required line.** "I have to mention this call is recorded" sounds like a
   person following a rule; "This call is recorded." sounds like a machine.
7. **Slow down for read-backs and nothing else.** Pace and pause marks belong to the speech
   rendering of a read-back, not to the whole voice.

### Angry, confused and waiting callers

The prompt today sends an upset or confused caller to `transfer_to_human`. That is right as the
end state and too early as the first move: the craft is one acknowledgement in the caller's own
terms, one attempt to help, then the offer of a person. When nobody answers, the caller should
hear what happens next and when, not only that nobody could be reached. On a successful transfer,
the person picking up should get a one-line summary (by a whisper, a text or the task record) so
the caller does not repeat themselves; that is the warm transfer, and it is the single most
praised behaviour in the training material.

## 6. Speech-to-speech against the cascade, honestly

What speech-to-speech models have, as of this date: the fastest and most natural floor-taking
when they work, hearing tone and hesitation, expressive output, and less to operate. What they
lack for this agent: exact speech (a framework's own table: scripted speech "No", auditability
"Limited", tool calling "Less mature", against "Yes", "Full text trail" and "Mature" for the
cascade; the same page says "for most production agents, a cascaded pipeline is the right
default") [doc]. No source dated after the earlier report shows a vendor shipping verbatim output
or a pre-playback text check for speech models; the newest vendor notes describe better
instruction-following, not a guarantee [search]. Task success: realtime models rose from about
30% to 67% on a task benchmark in eight months and still retain about 79% of what text models do;
every provider drops under accents, noise and phone compression [vendor-run benchmark, open
method]. In an academic framework accepted at a 2026 conference, no system of twelve scored above
0.5 on both task accuracy and conversational experience, and the gap between a system's best run
and its reliable run was large [paper]. Their turn-taking is not automatically better either: in
TurnBench one full-duplex model's end-of-turn recall was 0.657 and another's 0.233 [paper].

Hybrid designs, in order of fit here:

1. **Cascade with an audio-based turn model and an interruption classifier** (what the decision
   record calls candidate C, with the 2026 parts added). The recogniser, turn model and voice
   are separate; the brain is untouched. This is the default and nothing found argues against it.
2. **Half-cascade ("realtime hybrid")**: a realtime model listens and emits text, our voice
   speaks. Documented as the route to "realtime speech understanding plus exact scripted speech"
   [doc]. For this project it only works if the realtime model is used as ears and turn-taker
   and the brain still writes every word; otherwise the brain's guards are bypassed. Its
   interruption classifier is all-or-nothing with realtime models on the framework that
   documents it [doc]. Worth one arm in the bake-off, as the decision record's addendum says.
3. **Speech-to-speech with a text side-channel** to recover some control: described by vendors,
   no evidence of pre-speech gating [search]. Not a candidate while R-11 stands.

The trade-off in one sentence: the cascade gives up roughly 100 to 400 ms and the model's ear for
tone, and keeps exact words, an exact record and mature tool use; for an agent that quotes prices
and books work, that is the right side of the trade until a vendor ships checked speech.

## 7. Disclosure, consent and recording: what to ask counsel

Not legal advice. The 2026-11-12 compliance note stands; additions found today:

- United States chatbot laws passed in 2025 and 2026 are mostly about companion chatbots
  (several states, effective between late 2025 and mid 2027) and a law firm's survey of them
  does not address a business's phone agent [law-firm summary]. One state law effective
  2027-01-01 gives customers of very large businesses (over $500 million revenue) a right to a
  human and bars presenting a customer-service bot as human [law-firm summary]. It will not bind
  a small business, but "disclose in the same medium, and give a route to a person" is the
  direction of travel and this design already does both.
- Vendor trackers disagree with each other on state-by-state phone disclosure duties [search].
  Do not rely on any of them.
- Caribbean jurisdictions: several have data protection acts modelled on European law (one in
  force since 2021 with some sections not yet proclaimed; one passed in 2020) in which recording
  is "processing" and consent is one lawful basis; a law firm's guide for one territory says a
  caller must be told at the start that the call may be recorded and be given access to the
  privacy policy [search; statutes not read]. Nothing was found that addresses an AI answering
  a business line in any of them [not verified].

Questions for counsel, in the order they affect how the agent may sound:

1. In the operating jurisdiction, must an AI answering a business's phone say so? In what words,
   and must it be the first thing said? May it use a human first name? May it be said once, or
   must it be repeated if asked "am I talking to a person?" (This design answers truthfully
   whenever asked; confirm that is enough.)
2. Is keeping a text transcript "recording"? If transcripts are kept and audio is not, what
   notice is required, and may it be shortened to a clause inside the greeting?
3. If audio is recorded: notice wording, whether continuing the call is consent, what to do when
   a caller objects, and whether callers from other jurisdictions change the answer.
4. Does sending the caller's voice to a speech vendor abroad count as a cross-border transfer,
   and what must the notice or the vendor contract say?
5. Is a cloned voice of a real person permitted for this use, and what consent record is needed?
6. May a confirmation text be sent to the number the caller just confirmed, on that request
   alone?
7. Retention periods for transcripts and for any audio kept for quality measurement, including
   test calls made by staff.

Disclosure does not have to cost naturalness: the one large inbound dataset associates disclosure
with fewer hang-ups, not more (earlier report). What costs naturalness is length and legal
register. Ask counsel for the shortest compliant wording, not for approval of a long one.

## 8. How "sounds real" is measured

There is still no standard. What exists:

- **Task benchmarks with a simulated caller**: 278 customer-service tasks scored against the
  final database state, with synthetic accents, noise, vocal tics, 8 kHz compression and frame
  loss, and a caller policy that interrupts, yields or backchannels [vendor-run, open method].
  Its own limits: synthetic accents, English only, no speech-quality score, no cascade arm.
- **A two-score framework**: task accuracy and conversational experience scored separately, with
  best-run against reliable-run and deltas under accent and noise [paper].
- **Turn-taking benchmarks**: TurnBench (recall, false positives, signed latency, with a human
  reference) [paper]; eot-bench (false cut-offs against latency, open data) [vendor, open].
- **Recovery after interruption** as its own axis [search].
- **Entity benchmarks**: all-entities-correct per recording, not word error rate [independent].
- **Human-likeness**: a 2026 study with 2,968 human judgments found no speech system passed and
  that off-the-shelf model judges were unreliable for this judgment (earlier report). So
  naturalness needs human ears; everything else can be automated.
- **Tools**: open pieces cover parts (a SIP call generator for load, simulated-user harnesses,
  framework test kits); none covers real phone lines, accents and noise together, and the
  commercial testing platforms that do are paid services [search of vendor roundups].

A measurement plan this project can own [inference]:

| Layer | Metric | How | Needs an account? |
|---|---|---|---|
| Wording | every code-spoken line and read-back contains only speakable words | a unit test over `LINES`, `OUTCOME`, the read-back builders and the speech renderers | no |
| Wording | variety: no code line repeats word for word within a call unless it is a required notice | scenario assertion | no |
| Brain timing | first-sentence time by turn type (plain, tool, read-back), median and 95th percentile | `turn_end` metrics already exist; run on the real model | model key |
| Rendering | every code line, synthesised then recognised, matches its text; digits and amounts exactly | text-to-speech then speech-to-text round trip, at 8 kHz mu-law | speech accounts (a local open model can prove the harness first) |
| Turn-taking | false cut-offs while dictating a number or address; response gap median, 95th, 99th; time to stop on barge-in; false interruptions per call; resumed sentences | a robot caller playing recorded and synthesised audio with scripted pauses, over the phone path | transport, number |
| Listening | entity error by type (name, number, email, street, place), split by speaker and by noise | fixed recorded set from the real caller population | recordings, recogniser |
| Outcome | end-state assertions per scenario | exists in simulation; repeat by phone | transport |
| Naturalness | blind forced ranking by people, with reasons; plus "did you have to repeat yourself?" | recordings from the phone path | people |

## Gap list, ranked by effect on the caller

"Planned" means written in a document; nothing in the voice path is built (`docs/limitations.md`
lists telephony, recognition, synthesis and measured latency as not built). "Now" means it can be
built and proven on this machine with no vendor account.

| # | Gap | Already planned or built | What is missing | Recommendation, and where it belongs | Now, or needs what |
|---|---|---|---|---|---|
| 1 | Callers cut off while dictating a number, address or spelling | ADR addendum and council: semantic end-of-turn model; dictation as a test case | The transport cannot know what the brain just asked. `turn_end` carries metrics only; `say` carries only text | **Brain:** add an `expect` hint to `turn_end` (`open`, `yes_no`, `digits`, `spelled`, `address`, `name`), set by code from the pending read-back or the tool the model just called, never from model text. **Transport:** map each to an endpointing profile (longer minimum silence for `digits`, `spelled`, `address`; short for `yes_no`), pass the last agent sentence to the recogniser as context, swap keyword lists by hint. **Configuration:** the profiles' numbers | Hint, schema and simulator tests now. Tuning needs a transport and calls |
| 2 | Dead air on tool turns | Council: "allow a short filler line owned by code". ADR addendum: "a short spoken acknowledgement covers the wait" | No such line in `src/`. Sentences before a tool call are dropped by design (K-03), so the wait is two model first-tokens plus the tool | **Brain:** a code-owned acknowledgement per tool class (looking up, checking the calendar, saving), emitted only when the first content of a committed turn is a tool call and a timer passes (start at about 600 ms), at most once per turn, never before a refusal-prone tool, excluded from read-back logic and marked as such for `/spoken`. Three variants each, rotated. **Evaluation:** first-audio time on tool turns as its own number | Now (timer under the injected clock); the threshold is tuned on the real model |
| 3 | A backchannel during a read-back voids it | `/spoken` prefix rule; a read-back confirms only when reported played in full; `unheard_prompts_before_close` | No barge-in policy. With plain voice detection, "mm-hm" or "yes" spoken over the read-back stops playback, the read-back is not "heard", the "yes" commits nothing, and code re-reads: a loop that sounds broken | **Brain:** mark each `say` with `interruptible` (false for the disclosure, the emergency script, and any required notice) and `kind`. Decide, as a ruling, what an early "yes" during a read-back means: the safe rule is that it never commits a partly heard read-back, the transport finishes or resumes the sentence, and the answer is asked for once. **Transport:** interruption classifier plus resume-after-false-interruption; protected lines keep playing and the caller's words are kept for the next input. **Evaluation:** fixtures for "backchannel during read-back", "yes before the end", "correction mid read-back" | Flags, ruling and simulator fixtures now. Classifier needs a framework account |
| 4 | Written forms sent to a speech engine | ADR addendum: "numbers, prices, dates ... written out for speech by our code". Email, phone and long address digits are already spelled by code | Money is "$1,249.50" or "1,249.50 EUR"; percentages "8.25%"; times "10:30 AM"; dates "November 17th"; the prompt tells the model to "say it with digits and a currency symbol". The speech engine's normaliser decides how these sound, differently per vendor, and the fastest models skip it | **A speech-rendering layer in our code, at the transport edge** (a pure function, text to spoken words, per locale): amounts with the currency named in words, percentages, clock times, dates, ordinals, abbreviations ("St", "Rd", "Ave"), and the pronunciation aliases. The audited text and the guard keep working on the written form; the renderer must be word-aligned so a spoken-prefix report maps back to the emitted text. **Configuration:** `locale` gains currency spoken name, phone grouping, clock and date style | Now, with table tests. Per-voice pause marks need the voice |
| 5 | Code lines that sound like a phone menu | Lines live in one file; the kernel design lists their wording as open to change | "Say yes or press 1, or say no or press 2" on every fallback read-back; "This call is recorded."; one variant per line; "Sorry, I didn't catch that. How can I help?" as the answer to silence; the model path's read-back always ends "Is that right?" | **Brain (`lines.ts`, `read_back.ts`, `outcome_lines.ts`):** rewrite in the persona's register; three or four approved variants per non-legal line, chosen deterministically; keypad wording only after an unclear spoken answer; a reason-giving frame for required notices. Tests pin every variant | Now. The persona's register is the owner's choice; draft it for him |
| 6 | One voice across live and code speech | ADR addendum: pre-render fixed lines in the chosen voice | No rule for keeping cached and live audio identical, no shared synthesis context, no onset-delay rule | **Transport:** one voice, model, settings and 8 kHz format for everything; cache keyed on all of them plus the text; code and model sentences of one turn through one synthesis context in order; cached lines given the live onset delay. **Evaluation:** a listening check that people cannot tell which sentences were cached | Design now; proof needs the voice account |
| 7 | Mishearing names, places and product words | Bake-off counts word errors on a fixed list; `confidence` below a threshold sends the caller to the keypad | No keyword list, no context passing, no entity-level metric, no accent or noise test set; one global confidence threshold; a keypad prompt as the low-confidence response | **Configuration:** one list of local place names, surnames, service and product names, with optional "sounds like" aliases, compiled to recogniser keywords and to the voice lexicon. **Transport:** context and keyword swapping (gap 1). **Brain:** on low confidence, ask again in words first ("Sorry, was that ...?"), keypad second. **Evaluation:** entity error by type and by speaker; a recorded set from the real caller population | List format and compiler now. Recordings need the owner; scoring needs a recogniser |
| 8 | Asking for things speech cannot carry | Email is spelled back by code | Independent data: emails 66 to 80% right, street addresses 55 to 70%, on clean audio | **Brain and product decision:** prefer a text message to the verified number over a spoken email; capture an address as free text for the team unless a job needs it exact; never block a lead on either | Decision now; texting needs the messaging account |
| 9 | Conversation manner | Prompt: short sentences, plain words, one question at a time; upset callers go to a person | Four style lines. No persona, no variety rule, no acknowledge-first, no instruction for misheard input beyond a note that errors exist, no closing recap, no "what happens next" on a failed transfer, no summary handed to the person who picks up | **Brain (prompt and lines):** persona block from configuration; acknowledge then act; one attempt before offering a person; ask again rather than guess; a code-built recap before goodbye from confirmed state ("So: a callback on this number about the roof, today if possible"); failed-transfer line that says what happens next; **transport:** pass a one-line summary to the transfer target. **Evaluation:** rubric items for each in the simulated-caller harness | Now, in text mode, including the rubric |
| 10 | No definition of "fast enough" at the ear | Proposed bar: 95th percentile under 1.5 s; addendum: test against 0.8 s median | Not stated whether the bar is server-side or at the caller's ear; no bar for tool turns, for the 99th percentile, or for time to stop on barge-in beyond 0.5 s | **Evaluation:** define all bars at the caller's ear from recordings; separate bars for plain, tool and read-back turns; report server-side stage times beside them. Suggested starting bars: plain turns median at or under 1.1 s and 95th under 1.8 s at the ear; any turn first audio (including an acknowledgement) under 1.5 s at the 95th; stop within 0.3 to 0.5 s of a real barge-in | Definitions now; numbers need calls |
| 11 | No audio-loop harness | Council step 8: robot caller and audio-loop harness, "harness code now" | Not built. The existing harness is text only | **Evaluation:** (a) the speakable-text lint and variety assertion; (b) a fake transport that drives the brain API with timed events, including partial reports, overlapping speech and late `/spoken`, to prove gaps 1 to 3 in simulation; (c) the synthesise-then-recognise round trip behind a port with a local stand-in; (d) the robot caller with scripted pauses, noise mixing and 8 kHz encoding | (a), (b) and the ports of (c) and (d) now. Real runs need accounts and a second number |
| 12 | Persona, voice and locale are not configuration | `spoken_name`, disclosure text, timezone, currency code, languages | No voice identity, name, pace, read-back pace, lexicon, or locale speech conventions; `formatSlotForSpeech` is fixed to one country's style | **Configuration:** a `voice` section (persona name if counsel allows, register notes, voice id per vendor, pace, read-back pace, lexicon reference) and the `locale` additions in gap 4. Refuse to start a live transport without them | Schema now. The values are the owner's and counsel's |
| 13 | Speculative generation is unsafe with this seam | Not mentioned | One `/input` is one committed turn with real tool calls; a transport that speculates would cause side effects on unfinished turns | **Brain:** state in the seam's contract that inputs are committed turns and speculation is not supported; if wanted later, add a dry-run input that holds all tools | Contract note now |
| 14 | Half-cascade arm undefined | ADR addendum adds it as a candidate | No statement of what the realtime model may do in it | **Decision record:** in that arm the realtime model is ears and turn-taking only; every spoken word still comes from the brain; otherwise it is the speech-to-speech reference arm under another name | Now (a paragraph) |
| 15 | Shortest lawful opening | Disclosure and recording text are configuration; all-party default | The questions in section 7 are not on the open-questions list in that form; the default opening is three or four separate sentences | **Owner and counsel:** the seven questions. **Brain:** allow a single-sentence combined opening when counsel approves the wording | Questions now; answers are theirs |

## What I could not verify

- Any turn-detection, interruption or recognition figure on 8 kHz phone audio with real Caribbean
  speakers, or with construction noise. None was found for any vendor.
- The latency of the audio-based turn model, and any accuracy figure for the interruption
  classifier, on the framework the decision record names. Neither is published.
- The primary texts of the turn-taking papers, the ITU recommendation, the 2022 interruption
  study, the interruption-recovery benchmark and the third-party latency study: search summaries
  only.
- Whether any speech vendor offers a voice tagged for a Caribbean country, and how any engine
  handles Caribbean creoles: marketing pages only.
- The statutes of any jurisdiction. Section 7 rests on law-firm and guide summaries.
- Current prices and model names beyond those in the earlier reports. None was re-checked today
  except where a fetched page stated them; re-confirm on test day.
- The open caller-side latency benchmark's repository returned 404; its figure comes from the
  vendor it favours.

## Sources (all accessed 2026-11-21)

Fetched:

- LiveKit docs, adaptive interruption handling [doc]: https://docs.livekit.io/agents/logic/turns/adaptive-interruption-handling.md
- LiveKit docs, turn detector [doc]: https://docs.livekit.io/agents/logic/turns/turn-detector.md
- LiveKit docs, pipeline types [doc]: https://docs.livekit.io/agents/models/pipelines.md
- LiveKit blog, solving end-of-turn detection, 2026-06-17 [vendor]: https://livekit.com/blog/solving-end-of-turn-detection
- TurnBench, 2026-08-27 [paper, summary page]: https://huggingface.co/papers/2608.25218.md
- VoiceCodeBench, updated 2026-09-24 [independent]: https://vals.ai/benchmarks/voice-code-bench
- AssemblyAI, why a voice agent mishears "8" as "h", 2026-11-19 [vendor]: https://www.assemblyai.com/blog/why-your-voice-agent-mishears-8-as-h
- Twilio, guide to core latency in voice agents (cascaded), budget dated November 2025 [vendor]: https://www.twilio.com/en-us/blog/developers/best-practices/guide-core-latency-ai-voice-agents
- AAIF, where voice agents fail in production, part 1, 2026-10-27 [independent]: https://aaif.io/blog/where-voice-agents-fail-in-production-part-1-latency-turns-and-interruptions
- Kore.ai, a policy for when to stop talking, updated 2026-11-19 [vendor]: https://www.kore.ai/blog/your-voice-agent-needs-a-policy-for-when-to-stop-talking
- EVA-Bench, arXiv 2605.13841, v3 2026-09-09 [paper, abstract]: https://arxiv.org/abs/2605.13841
- Sierra, tau-voice, 2026-05-01 [vendor-run benchmark, open method]: https://sierra.ai/blog/tau-voice-benchmarking-real-time-voice-agents-on-real-world-tasks
- TRIDENT, Caribbean-accented emergency speech triage, arXiv 2512.10741, 2025-12-11 [paper, abstract]: https://arxiv.org/abs/2512.10741
- Caribbean Voices hackathon page (regional university AI centre), late 2025 [independent, no figures]: https://zindi.world/competitions/caribbean-voices-hackathon
- Speechmatics, accent and dialect challenges, 2026-10-03 [vendor summary of papers]: https://www.speechmatics.com/company/articles-and-news/accent-and-dialect-challenges-that-still-trip-up-speech-recognition
- OpenAI cookbook, realtime prompting guide, archived, first part only [doc]: https://developers.openai.com/cookbook/examples/realtime_prompting_guide
- Orrick, 2026 state chatbot laws, April 2026 [law-firm summary]: https://www.orrick.com/en/Insights/2026/04/2026-State-Chatbot-Laws-Key-Provisions-and-Regulatory-Trends
- Law-firm bulletin, California human requirements for AI customer service, 2026-11-18 [law-firm summary]: https://hlc.com/en/publications/california-imposes-new-human-requirements-for-ai-customer-service

Search summaries only (not opened; leads, not facts):

- Levinson and Torreira 2015, timing in turn-taking: https://www.frontiersin.org/articles/10.3389/fpsyg.2015.00731/full
- ITU-T G.114 summary: https://www.itu.int/dms_pubrec/itu-t/rec/g/T-REC-G.114-200305-I!!SUM-HTM-E.htm
- Full-Duplex-Bench-v3, arXiv 2604.04847 (filler overlap figure): https://arxiv.org/abs/2604.04847
- IHBench, arXiv 2606.19595: https://arxiv.org/html/2606.19595
- Response-delay studies with virtual agents, arXiv 2507.22352 and 2508.11781: https://arxiv.org/abs/2507.22352v1 , https://arxiv.org/pdf/2508.11781
- Jamaican Patois transcription, arXiv 2507.16834: https://arxiv.org/html/2507.16834v1
- Deepgram Flux configuration: https://developers.deepgram.com/docs/flux/configuration
- Deepgram, backchannels against interruptions, 2026-08-31: https://deepgram.com/blog/backchannels-vs-interruptions-voice-agents
- Telnyx, interruption prediction release note, July 2026: https://telnyx.com/release-notes/interruption-prediction-voice-ai-assistants
- Telnyx, voice agents compared on latency (cites the third-party and caller-side studies): https://telnyx.com/resources/voice-ai-agents-compared-latency.md
- Caller-side latency benchmark repository (404 on fetch): https://github.com/openbenchmarks-labs/voice-agent-latency
- ElevenLabs, request stitching: https://elevenlabs.io/docs/eleven-api/guides/how-to/text-to-speech/request-stitching
- Murf, WebSocket context id: https://murf.ai/api/docs/text-to-speech/web-sockets/context-id.md
- Cartesia, custom pronunciations: https://docs.cartesia.ai/build-with-cartesia/capability-guides/custom-pronunciations.md
- Telnyx, pronunciation dictionaries: https://developers.telnyx.com/docs/voice/tts/pronunciation-dictionaries.md
- Retell, prompt guide (digit read-back): https://docs.retellai.com/build/prompt.md
- Infobip, preparing a voice agent for launch (digit pairs): https://www.infobip.com/docs/voice-ai-agents/prepare-voice-ai-agent-for-launch
- Ada release note, slower read-backs, 2026-08-17: https://docs.ada.cx/release-notes/2026/8/17
- AssemblyAI, noise cancellation before speech-to-text: https://www.assemblyai.com/blog/noise-cancellation-stt-pros-cons
- Flowroute, the case against G.722: https://flowroute.com/blog/the-case-against-g-722/
- Soniox, speech-to-speech models against pipelines: https://soniox.com/wiki/speech-to-speech-models-vs-pipelines
- OpenAI developer notes on the realtime API: https://developers.openai.com/blog/realtime-api
- Receptionist practice: https://www.albertahealthservices.ca/assets/info/amh/if-amh-ecc-phone-calls-welcoming-tips-and-scripts.pdf , https://www.gvsu.edu/studentjobs/phone-management-module-62.htm , https://www.numa.com/blog/receptionist-answering-phone-scripts
- Caribbean data protection guides: https://www.dlapiperdataprotection.com/?c=BB&t=law , https://www.applebyglobal.com/publications/data-protection-guide-british-virgin-islands/ , https://www.dataguidance.com/notes/jamaica-data-protection-overview
- Voice-agent testing tool roundups (vendor-authored): https://www.testmuai.com/learning-hub/open-source-voice-agent-testing-tools/ , https://speechmatics.com/company/articles-and-news/de-risk-your-voice-agent-11-best-voice-agent-testing-platforms

Repository files read for the gap list: `docs/decisions/0001-voice-stack.md`,
`docs/research/2026-11-12-speech-to-speech.md`, `docs/research/2026-11-12-compliance.md`,
`docs/research/reports/Natural sounding voice agent options.md`, `docs/runbooks/staging_call.md`,
`docs/council/2026-11-15-direction/README.md`,
`docs/superpowers/specs/2026-11-13-llm-first-kernel-design.md`, `docs/limitations.md`,
`docs/decisions/open_questions.md`, `config/business/README.md`, `src/http/brain/app.ts`,
`src/receptionist/lines.ts`, `prompt.ts`, `greeting.ts`, `lookahead.ts`, `types.ts`,
`src/tools/outcome_lines.ts`, `src/tools/public/common.ts`, `src/domain/confirmation/read_back.ts`,
`src/domain/contact/phone.ts`, `name_address.ts`, `src/domain/pricing/speech.ts`,
`src/domain/scheduling/speech.ts`.
