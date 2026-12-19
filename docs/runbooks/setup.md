# Setup: the local test drive on a new computer

Layer: the scripts below prepare this computer for `pnpm testdrive` (fictional business, nothing sent).
What was run and where is at the end; nothing here has met a real model, call or customer.

## One step, then two of yours

| Computer | Run (or double-click) |
|---|---|
| Mac | `scripts/setup/Gandalf Setup.command` (double-click), or `scripts/setup/setup.sh` in Terminal |
| Linux | `scripts/setup/setup.sh` (or the launcher `scripts/setup/gandalf-setup.desktop`) |
| Windows | `scripts\setup\Gandalf Setup.cmd` (double-click), or `powershell -ExecutionPolicy Bypass -File scripts\setup\setup.ps1` |

Then, in your own terminal, in the Gandalf folder (setup prints the exact lines):

1. `pnpm admin:set-login`: you choose the CRM user name and password. No script or agent does
   (CLAUDE.md invariant 12).
2. `pnpm testdrive` (`--no-voice` on Linux, Windows and Intel Macs): asks for the Anthropic key, hidden.

When setup had to put Node.js or pnpm under `var/`, use `scripts/setup/pnpm.sh` (Windows:
`scripts\setup\pnpm.cmd`) in place of `pnpm`.

Options: `--yes` / `-Yes` answers yes to every question (the Node download, a system PostgreSQL install,
the voice download); `--no-voice` / `-NoVoice` skips voice. Without a terminal to ask in, each question takes
its default (download Node: yes; install PostgreSQL: no; voice: no).

## What setup does

Each step is skipped when already done, so running it again is safe (it re-checks the database and
re-applies migrations, which is a no-op).

1. **Node.js 26.** Yours if it is 26 or newer. Otherwise, after asking, the official build from
   `https://nodejs.org/dist/latest-v26.x/`, checked against its `SHASUMS256.txt`, unpacked into `var/node`.
2. **pnpm 10.33.4** through corepack. Node 25 and later ship no corepack, and a corepack older than 0.31
   fails on npm's rotated signing keys ("Cannot find matching keyid"), so in either case `corepack@0.36.0`
   goes into `var/tools` from the npm registry; its pnpm shim goes into `var/bin`. Then `pnpm install --frozen-lockfile`
   (output in `var/setup-pnpm-install.log`). Outside the folder: corepack's cache (`~/.cache/node/corepack`)
   and pnpm's shared store (setup prints its path).
3. **PostgreSQL 15 or later**, found by `src/cli/testdrive_postgres.ts` (the same code `pnpm testdrive`
   uses): `GANDALF_PG_BIN`, then `pg_config --bindir`, then `pg_ctl` on PATH, then Homebrew
   (`/opt/homebrew/opt/postgresql@17/bin` first, the old fixed path), then `/usr/lib/postgresql/<n>/bin` and
   `/usr/pgsql-<n>/bin`, then `Program Files\PostgreSQL\<n>\bin` on Windows. An existing `var/pg17` takes the
   tools of its own major version. When none is found, setup prints the install command (`brew install
   postgresql@17`, `sudo apt-get install -y postgresql`, dnf, pacman, zypper, or on Windows
   `winget install --id PostgreSQL.PostgreSQL.17 -e --interactive`) and asks before running it (default no).
   The Windows installer asks you for its own service password; Gandalf does not use that service.
4. **The throwaway cluster `var/pg17`**: `initdb --auth=trust --username=<you> --no-locale`, and in its
   `postgresql.conf` `listen_addresses = '127.0.0.1'`, `port = 54329`, no Unix socket. Trust from this
   computer only (pg_hba: local, 127.0.0.1/32, ::1/128), the same as the cluster in README (D-045). No
   password exists or is written. The folder is called `pg17` whatever the version (the test drive expects
   that name). Then `pnpm testdrive --check` starts it and creates `gandalf_testdrive`, the migrations are
   applied, and the server is stopped again if setup started it.
5. **Voice** only on Apple Silicon, only on your yes: a venv in `var/voice/.venv` made with Python 3.10 to
   3.13 (spaCy, behind Kokoro's English front end, does not build on newer; setup looks for `python3.12`,
   `python3.13`, `python3.11`, `python3.10`, then `uv python find`, then `python3`), `pip install mlx
   mlx-audio mlx-whisper numpy soundfile huggingface_hub "misaki[en]"`, then removes
   `spacy-curated-transformers` (breaks against current torch, unused) and fetches spaCy's
   `en_core_web_sm`, and the models named in
   `scripts/voicebox/voicebox.py` (Parakeet at its pinned revision, Kokoro, Whisper small.en; about 3 GB, into
   `~/.cache/huggingface`). Elsewhere the test drive runs in text mode.
6. `testdrive --check` result and the two steps above. On Linux it also warns when `lsof`, `ps` or
   `xdg-open` is missing (the test drive confirms each page it opens is its own child with lsof and ps).

It never creates a login, never asks for or reads an API key, and refuses to run as root (PostgreSQL does).

## `pnpm testdrive --check`

Asks for no key and starts no part. It names the PostgreSQL tools and where they came from, starts the test
server and makes the database if needed, and lists which parts would start (voice and CRM say why not).
Exit 0 when a real start could go ahead once a key is given, 1 otherwise.

## Mac disk image

`scripts/setup/build-dmg.sh [--no-source]` on a Mac builds `var/dist/Gandalf Setup.dmg` with hdiutil: the
`.command`, a `README.txt` and, unless `--no-source`, the committed tree (`git archive HEAD`, so no `var/`,
login file or `.env`). Double-clicking the `.command` from the image copies `Gandalf/` to `~/Gandalf` (asks;
never overwrites; `GANDALF_DIR` chooses another place) and runs setup there. The image is not signed or
notarized: that needs an Apple Developer ID (Bobby's). Until then: right-click, Open, Open. The image holds
the source; whom it is given to is Bobby's call.

## What has been run (2026-12-16, a Linux cloud computer, Ubuntu 24.04 x64, PostgreSQL 16)

- `setup.sh --yes` from a fresh `git clone`, as a non-root user with Node 22 on PATH: exit 0, 24 s
  (downloaded Node v26.15.0, checksum ok, pnpm install, initdb, `--check`, migrations, server stopped).
  Again: exit 0, 8 s, everything "already". With no Node or pnpm at all: exit 0, 18 s (corepack path);
  again offline: exit 0, 7 s. As root: refused, exit 1.
- `pnpm testdrive --no-voice --no-open` without a key: stops with its own line
  ("ANTHROPIC_API_KEY is not set..."), exit 1. `testdrive --check`: exit 0; the server listened on
  127.0.0.1:54329 only, no socket file.
- The image's `.command` flow, simulated (staged folder with `git archive`, `cp -R` in place of `ditto`): exit
  0, 20 s. `build-dmg.sh` on Linux: refuses, exit 3.
- `setup.ps1 -Yes` under PowerShell 7.7 on Linux (as a smoke run: `.exe` is dropped off Windows): the Node
  zip download and checksum ran; with Node 26 present the whole script ran, exit 0, 17 s, and again, 13 s.
- shellcheck 0.9.0 clean on the shell scripts; `desktop-file-validate` clean on the launcher.

Not run: anything on a real Mac (the `.command` in Terminal, `build-dmg.sh`, Gatekeeper, the voice venv
and models, Homebrew detection on a real machine) or on Windows (PowerShell 5.1, winget, the EDB folders,
`Gandalf Setup.cmd`, `pnpm.cmd`, corepack's Windows shims, and `pnpm testdrive` itself there: its children,
port-owner checks through PowerShell, and the browser opener). `pnpm testdrive` past the key on any
computer by this lane (no key).

## Found on a real Mac (2026-12-18, MacBook Pro M1 Max, macOS, Homebrew Python 3.15, global corepack 0.30)

The first real-Mac run hit three gaps, now handled by `setup.sh`: the old global corepack's keyid failure,
Homebrew `python3` 3.15 failing to build spaCy, and the missing `misaki[en]` (the voice box exited with
"no model could be loaded"). On that Mac, with the workarounds applied by hand, `testdrive --check` exited 0
and a Kokoro-to-Parakeet file round trip matched word for word. The fixed script itself has not yet been
re-run on a Mac.
