"""Local speech for the test phone: Whisper hears, Kokoro speaks. Nothing leaves this machine.

Run by `pnpm testdrive` from var/voice/.venv. Listens on 127.0.0.1 only, answers only a caller
that is not a browser (a request carrying an Origin header is refused, and the Host must be the
loopback address it listens on), keeps no audio and no text, and logs neither.

  GET  /healthz            {"status":"ok"} once both models are loaded
  POST /tts  {"text":..}   audio/wav, 24 kHz mono
  POST /stt  audio/wav     {"text":.., "confidence":0..1, "no_speech":0..1}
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

import mlx_whisper  # noqa: E402
import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402
from mlx_audio.tts.utils import load_model  # noqa: E402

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

kokoro = load_model(KOKORO)
# One GPU: one job at a time, whichever it is.
gpu = threading.Lock()


def speak(text: str) -> bytes:
    with gpu:
        parts = [
            np.array(part.audio)
            for part in kokoro.generate(text, voice=VOICE, speed=SPEED, lang_code="a")
        ]
    out = io.BytesIO()
    sf.write(out, np.concatenate(parts), RATE, format="WAV", subtype="PCM_16")
    return out.getvalue()


def hear(wav: bytes) -> dict:
    audio, rate = sf.read(io.BytesIO(wav), dtype="float32")
    if rate != 16000 or audio.ndim != 1:
        raise ValueError("expected 16 kHz mono")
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
    confidence = sum(math.exp(s["avg_logprob"]) for s in segments) / len(segments)
    no_speech = max(s["no_speech_prob"] for s in segments)
    return {
        "text": result["text"].strip(),
        "confidence": max(0.0, min(1.0, confidence)),
        "no_speech": no_speech,
    }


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
    speak("Ready.")
    hear(
        (
            lambda b: (sf.write(b, np.zeros(16000, dtype="float32"), 16000, format="WAV"), b.getvalue())[1]
        )(io.BytesIO())
    )
    print("voicebox: ready", flush=True)
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
