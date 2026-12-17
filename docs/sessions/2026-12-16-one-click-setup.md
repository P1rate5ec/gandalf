# 2026-12-16 one-click setup for the test drive (D-174)

Bobby asked for "a one-click setup or DMG setup, one for Linux, one for Windows too" so anyone can get the
local test drive running. Branch `feat/one-click-setup` (local only; nothing pushed).

## Done
- `pnpm testdrive` finds its PostgreSQL tools instead of the fixed Homebrew path
  (`src/cli/testdrive_postgres.ts`, D-174), and gains `--check` (no key, no part started).
- Portability of the test drive itself: browser opener per platform (no crash without `open`), tsx started
  through node on Windows, port owners read with PowerShell on Windows, the Postgres login from
  USER/USERNAME/the OS. Ports, the loopback-only server, the trust login and the token handling unchanged.
- `scripts/setup/`: `setup.sh`, `setup.ps1`, `pnpm.sh`, `pnpm.cmd`, `Gandalf Setup.command`,
  `Gandalf Setup.cmd`, `gandalf-setup.desktop`, `build-dmg.sh`. Runbook `docs/runbooks/setup.md` (what ran).

## Left (needs Bobby or a machine this lane does not have)
- A real Mac run: the `.command`, `build-dmg.sh`, voice venv and models. Signing and notarizing the image
  needs his Apple Developer ID.
- A real Windows run of `setup.ps1` and of `pnpm testdrive`; a code-signing certificate if the `.cmd` should
  not warn.
- His own `pnpm admin:set-login` and an Anthropic key for a full start.
