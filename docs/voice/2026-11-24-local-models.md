# Local speech models, measured 2026-11-24

M1 Max, 32 GB, Low Power Mode on, load 12 to 20 from other work (Chrome, another project), so times are pessimistic and only
comparable with each other. Weights from Hugging Face, pinned in `scripts/voicebox/voicebox.py`, safetensors/GGUF only, no
repository code. Each is free for commercial use (check the licence text before launch).

## Hearing: Parakeet TDT 0.6B v2 (CC BY 4.0, 2.5 GB) is the default
14 LibriSpeech clips (real people reading), the same over a simulated phone line, 5 business lines.

| Model | Error, human | Error, phone | Median time | On silence says |
|---|---|---|---|---|
| **Parakeet 0.6B v2** | **1.0%** | 3.5% | **0.65 s** | nothing |
| Phonon-2 (0.35 GB) | 3.0% | 4.0% | 0.92 s | nothing |
| Qwen3-ASR 1.7B | 3.0% | 3.5% | 3.5 s | "Okay." |
| Nemotron 3.5 streaming 0.6B | 4.5% | 7.6% | 2.0 s (first run) | nothing |
| Whisper large-v3-turbo | 4.0% | 5.1% | 2.9 s (first run) | "Thank you." |
| Whisper small.en (before) | 5.1% | 8.1% | 1.6 s | "You" |

Small test: 14 read sentences and a synthetic phone filter. Not real callers, accents or a real microphone.

## Speaking: Kokoro 82M (Apache 2.0) stays
| Model | First sound (streamed) | Whole short line, through the app | Note |
|---|---|---|---|
| **Kokoro 82M** | 2.1 s (not streamed) | **0.6 to 2.1 s** | |
| Phonon 31M (Apache 2.0, 70 MB) | **0.3 s** | 1.8 to 6.0 s | ranked above Kokoro in blind tests (Artificial Analysis 1108 v 1060); wins once the app streams |
| ZONOS3-Mini (Apache 2.0) | 1.1 s | 12 s median | too slow here |
| Ming 3.0 0.5B (MIT) | not finished | | still running after several minutes; stopped |

Not tested: Fish Drama 3 (24 GB, commercial use needs its licence), Breeze TTS 2 (non-commercial only).
Naturalness was NOT judged by ear.
