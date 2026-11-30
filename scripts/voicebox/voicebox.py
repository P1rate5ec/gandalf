"""Local speech for the test phone: Parakeet hears, Kokoro speaks. Nothing leaves this machine,
unless VOICEBOX_TTS=elevenlabs: then the receptionist's lines (never the caller's audio) go to
ElevenLabs to be spoken (Bobby 2026-11-30), with ELEVENLABS_API_KEY and ELEVENLABS_VOICE_ID.

Chosen by measurement on this Mac (docs/voice/2026-11-24-local-models.md). Hearing
falls back to Whisper, with a printed line, when Parakeet is not downloaded or will not load.
VOICEBOX_STT=whisper, VOICEBOX_TTS=phonon (falls back to Kokoro) choose others outright;
VOICEBOX_TTS=elevenlabs falls back to Phonon, then Kokoro, if ElevenLabs does not answer at start.

Run by `pnpm testdrive` from var/voice/.venv. Listens on 127.0.0.1 only, answers only a caller
that is not a browser (a request carrying an Origin header is refused, and the Host must be the
loopback address it listens on), keeps no audio and no text, and logs neither.

  GET  /healthz            {"status":"ok"} once both models are loaded
  POST /tts  {"text":..}   audio/wav, 24 kHz mono
  POST /stt  audio/wav     {"text":.., "no_speech":0..1} (Whisper adds "confidence")
"""

import io
import json
import math
import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# Models are read from disk once they have been downloaded; no call home afterwards.
if os.environ.get("VOICEBOX_ONLINE") != "1":
    os.environ["HF_HUB_OFFLINE"] = "1"

import mlx.core as mx  # noqa: E402
import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402

PORT = int(os.environ.get("VOICEBOX_PORT", "4399"))
KOKORO = os.environ.get("VOICEBOX_KOKORO", "mlx-community/Kokoro-82M-bf16")
VOICE = os.environ.get("VOICEBOX_VOICE", "af_heart")
SPEED = float(os.environ.get("VOICEBOX_SPEED", "1.05"))
WHISPER = os.environ.get("VOICEBOX_WHISPER", "mlx-community/whisper-small.en-mlx")
# Words the business uses, so a place or a product name is heard as itself.
HINT = os.environ.get("VOICEBOX_HINT", "")
MAX_AUDIO = 8 * 1024 * 1024
MAX_TEXT = 2000
RATE = 24000

# Pinned: the exact files that were measured.
PARAKEET = ("mlx-community/parakeet-tdt-0.6b-v2", "8ae155301e23d820d82aa60d24817c900e69e487")
PHONON = ("gradium/phonon-31m-en", "8f7a37c94a4c58b04c8287300c53f11d2e208eae")
PHONON_VOICES = ("gradium/phonon-voices", "0ee17205f254b5abc43b266c8a0f215565c352f7")
# An American female voice, "Harper"; any file name under voices/ of that repository.
PHONON_VOICE = os.environ.get("VOICEBOX_PHONON_VOICE", "4SZHfMpw-p46Ywgs")

# One GPU: one job at a time. Phonon runs on the CPU and has its own lock.
gpu = threading.Lock()
cpu = threading.Lock()


def local(pinned: tuple, *files: str) -> str:
    """The downloaded folder at the pinned revision; only these files are needed from it."""
    from huggingface_hub import snapshot_download

    return snapshot_download(
        pinned[0], revision=pinned[1], allow_patterns=list(files), local_files_only=True
    )


def phonon_speaker():
    import ptts

    ptts.set_num_threads(4)
    model = ptts.TTS(local(PHONON, "*.json", "*.gguf", "*.model"), lang="en", quant="q8")
    voice = f"voices/{os.path.basename(PHONON_VOICE)}.safetensors"
    model.add_voice("voice", f"{local(PHONON_VOICES, voice)}/{voice}")

    def run(text: str):
        with cpu:
            return np.asarray(model.synth(text, voice="voice")), model.sample_rate

    return run


def kokoro_speaker():
    from mlx_audio.tts.utils import load_model

    model = load_model(KOKORO)

    def run(text: str):
        with gpu:
            parts = [
                np.array(part.audio)
                for part in model.generate(text, voice=VOICE, speed=SPEED, lang_code="a")
            ]
        return np.concatenate(parts), RATE

    return run


def parakeet_listener():
    from mlx_audio.stt import load

    model = load(PARAKEET[0], revision=PARAKEET[1])

    def run(audio):
        with gpu:
            text = model.generate(mx.array(audio)).text.strip()
        # It answers nothing to silence, so no words is the no-speech signal.
        return {"text": text, "no_speech": 0.0 if text else 1.0}

    return run


def whisper_listener():
    import mlx_whisper

    def run(audio):
        with gpu:
            result = mlx_whisper.transcribe(
                audio,
                path_or_hf_repo=WHISPER,
                language="en",
                condition_on_previous_text=False,
                temperature=0.0,
                initial_prompt=HINT or None,
            )
        segments = result.get("segments", [])
        if not segments:
            return {"text": "", "confidence": 0.0, "no_speech": 1.0}
        confidence = sum(math.exp(x["avg_logprob"]) for x in segments) / len(segments)
        return {
            "text": result["text"].strip(),
            "confidence": max(0.0, min(1.0, confidence)),
            "no_speech": max(x["no_speech_prob"] for x in segments),
        }

    return run


ELEVENLABS_TTS = "https://api.elevenlabs.io/v1/text-to-speech"


def pcm16_to_float(raw: bytes) -> np.ndarray:
    """ElevenLabs' pcm_24000: 16-bit little-endian mono samples, as floats in [-1, 1)."""
    if len(raw) % 2:
        raw = raw[:-1]
    return np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0


def elevenlabs_speaker():
    import urllib.parse
    import urllib.request

    key = os.environ["ELEVENLABS_API_KEY"]
    voice = os.environ["ELEVENLABS_VOICE_ID"]
    model = os.environ.get("VOICEBOX_ELEVENLABS_MODEL", "eleven_flash_v2_5")
    url = f"{ELEVENLABS_TTS}/{urllib.parse.quote(voice, safe='')}?output_format=pcm_{RATE}"

    def run(text: str):
        # The key is a header only; on failure only the error's class is ever printed.
        request = urllib.request.Request(
            url,
            data=json.dumps({"text": text, "model_id": model}).encode(),
            headers={"xi-api-key": key, "content-type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(request, timeout=20) as response:
            return pcm16_to_float(response.read()), RATE

    return run


def first(choice: str, makers: dict, warm):
    """The chosen one, or the next in order that loads and runs."""
    names = list(makers)
    for name in names[names.index(choice) :]:
        try:
            made = makers[name]()
            warm(made)
            print(f"voicebox: {name}", flush=True)
            return made
        except Exception as error:
            print(f"voicebox: {name} unavailable ({type(error).__name__})", flush=True)
    raise SystemExit("voicebox: no model could be loaded")


speaker = listener = None


def speak(text: str) -> bytes:
    audio, rate = speaker(text)
    out = io.BytesIO()
    sf.write(out, audio, rate, format="WAV", subtype="PCM_16")
    return out.getvalue()


def hear(wav: bytes) -> dict:
    audio, rate = sf.read(io.BytesIO(wav), dtype="float32")
    if rate != 16000 or audio.ndim != 1:
        raise ValueError("expected 16 kHz mono")
    return listener(audio)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_args):
        pass

    def answer(self, code: int, body: bytes, kind: str = "application/json"):
        self.send_response(code)
        self.send_header("content-type", kind)
        self.send_header("content-length", str(len(body)))
        self.send_header("cache-control", "no-store")
        if code >= 400:
            # A refused request's body was never read: the connection must not be reused.
            self.send_header("connection", "close")
            self.close_connection = True
        self.end_headers()
        self.wfile.write(body)

    def refused(self) -> bool:
        if self.headers.get("origin") is None and self.headers.get("host") == f"127.0.0.1:{PORT}":
            return False
        self.answer(403, b'{"code":"refused"}')
        return True

    def do_GET(self):
        if self.refused():
            return
        if self.path == "/healthz":
            return self.answer(200, b'{"status":"ok"}')
        self.answer(404, b'{"code":"not_found"}')

    def do_POST(self):
        if self.refused():
            return
        try:
            length = int(self.headers.get("content-length", "0"))
        except ValueError:
            length = 0
        if length <= 0 or length > MAX_AUDIO:
            return self.answer(413, b'{"code":"bad_length"}')
        body = self.rfile.read(length)
        try:
            if self.path == "/tts":
                text = json.loads(body)["text"]
                if not isinstance(text, str) or not text.strip() or len(text) > MAX_TEXT:
                    return self.answer(400, b'{"code":"bad_text"}')
                return self.answer(200, speak(text), "audio/wav")
            if self.path == "/stt":
                return self.answer(200, json.dumps(hear(body)).encode())
        except Exception as error:  # the class only: a message could carry the caller's words
            print(f"voicebox: {type(error).__name__}", file=sys.stderr, flush=True)
            return self.answer(400, b'{"code":"failed"}')
        self.answer(404, b'{"code":"not_found"}')


if __name__ == "__main__":
    # Both models are loaded and run once here, so the first caller does not wait for them.
    speaker = first(
        os.environ.get("VOICEBOX_TTS", "kokoro"),
        {"elevenlabs": elevenlabs_speaker, "phonon": phonon_speaker, "kokoro": kokoro_speaker},
        lambda run: run("Ready."),
    )
    listener = first(
        os.environ.get("VOICEBOX_STT", "parakeet"),
        {"parakeet": parakeet_listener, "whisper": whisper_listener},
        lambda run: run(np.zeros(16000, dtype="float32")),
    )
    print("voicebox: ready", flush=True)
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
