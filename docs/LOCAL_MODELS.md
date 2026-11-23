# Local models

Written 2026-11-22. Figures below are from public comparisons dated November
2026 (llmrun, OpenWeights Bench, and an open TTS and STT roundup). They are
other people's measurements, not a run on this machine. Treat speeds as
estimates.

The receptionist stays a cascade: code owns facts, prices, and the record. A
local model is a fallback or a judge behind the existing ports
(`LLM_PROVIDER=openai_compatible`, `LOCAL_MODEL_BASE_URL`). It is not a reason
to let the model speak a price or confirm a booking.

## Recommendation

| Job | Model | Why |
|---|---|---|
| Reply judge and other short classification | Qwen3.5 4B, or Liquid d1 3B where a single-token decision is enough | Small, fast, and the judge only has to pick one of four words. A wrong answer is already "unclear" and goes to the keypad. |
| Dialogue fallback when the hosted model is down | Qwen3.5 9B at Q4, or Gemma 4 12B if the machine has 16 GB | Strong enough for a short phone turn. Still behind the spoken-claims guard and the tool registry. |
| Longer owner-desk drafting, not the live call | Qwen3.6 35B-A3B or Qwen3.8 27B | Better writing, too slow and too large for the caller waiting on the line. |
| Speech to text | Whisper large-v3-turbo, int8, via faster-whisper or a Whisper-compatible server | The cascade needs a transcript before the brain runs. A smaller Whisper is fine for a quiet room and weak on a noisy mobile. |
| Speech from the code-spoken lines | Kokoro-82M (Apache-2.0) for a utility voice. Piper when the machine has no GPU. | The words are already chosen by code. The voice only has to say them. ElevenLabs remains the hosted option behind `src/adapters/voice`. |

Run them through an OpenAI-compatible server (Ollama, vLLM, or llama.cpp).
Point `LOCAL_MODEL_BASE_URL` at it, for example `http://127.0.0.1:11434/v1`.
Set `LLM_MODEL` to the dialogue model and `REPLY_JUDGE_MODEL` to the small
judge. Do not put an API key in the URL.

## Hardware

| Machine | What fits | What to expect |
|---|---|---|
| 8 GB GPU or a recent laptop | Qwen3.5 4B or 9B at Q4, Whisper small or turbo int8, Kokoro or Piper | A judge is quick. A 9B dialogue turn is a few hundred milliseconds to the first tokens on a recent card, slower on CPU. Fine for a fallback, tight for a natural phone pause. |
| 16 GB | Gemma 4 12B or Qwen3.5 9B, plus Whisper and Kokoro | Comfortable cascade on one card. Leave memory for the desktop. |
| 24 to 32 GB | Qwen3.8 27B or a mixture-of-experts around 35B total | Better fallback prose. Still not a reason to skip the guard. The live call should keep the small model. |

CPU-only is honest for Piper, for a 4B judge, and for batch transcription. It
is a poor fit for a live dialogue model on a phone call.

## Tradeoffs

- Quality: a 4B judge will mis-hear sarcasm and odd phrasing. The product
  already treats that as unclear. A 9B dialogue model will invent less than a
  smaller one and more than a current hosted frontier model. The guards stay.
- Latency: local first-token time is the reason to keep the judge small and
  the spoken lines in code. A 27B model on a 24 GB card is for the owner desk,
  not for the greeting.
- Privacy: audio and transcripts do not leave the machine. That is the point
  of this path. The machine then holds customer speech, so disk encryption and
  a non-owner database role still matter.
- Operations: pin the model file digest the same way the container image is
  pinned. An unpinned "latest" tag is a supply-chain change.

No local model has been timed in this repository. The adapter test uses a
fake HTTP server.
