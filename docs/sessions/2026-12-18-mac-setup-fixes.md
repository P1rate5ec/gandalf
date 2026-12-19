# 2026-12-18: Mac setup fixes from the first real-Mac run

Bobby asked for Gandalf set up locally on his own MacBook Pro (M1 Max, 32 GB) with two-way local voice.
`scripts/setup/setup.sh --yes` on a fresh clone of main (d24e3aa) needed three hand workarounds there;
he chose to fix them in the script.

- Global corepack 0.30: "Cannot find matching keyid" on the pnpm download. Setup now passes over any
  corepack before 0.31 and uses the pinned `corepack@0.36.0` in `var/tools`.
- Homebrew `python3` 3.15: spaCy (behind Kokoro's English front end) does not build. Setup now picks
  Python 3.10 to 3.13 (`python3.12` first, then 3.13, 3.11, 3.10, then `uv python find`, then
  `python3`), and warns when an existing `var/voice/.venv` is outside that range.
- `misaki[en]` was not installed, so the voice box exited with "no model could be loaded". Setup now
  installs it, removes `spacy-curated-transformers` (pulled in, breaks against current torch) and
  fetches `en_core_web_sm`.

Layer: on the Mac, with the hand workarounds, `testdrive --check` exit 0 and a Kokoro-to-Parakeet file
round trip matched exactly (Whisper fallback too). The edited script: `bash -n` and shellcheck clean,
corepack version parsing and the Python picker exercised in a Linux container. Not yet re-run on a Mac.
