#!/usr/bin/env bash
# Runs pnpm with the Node.js and pnpm that scripts/setup/setup.sh put under var/ (when it did),
# from the repository root:  scripts/setup/pnpm.sh testdrive --no-voice
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
export PATH="$ROOT/var/node/bin:$ROOT/var/bin:$ROOT/var/tools/node_modules/.bin:$PATH"
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
if ! command -v pnpm >/dev/null 2>&1; then
	echo "pnpm.sh: pnpm is not on PATH here. Run scripts/setup/setup.sh again in this shell." >&2
	exit 127
fi
exec pnpm "$@"
