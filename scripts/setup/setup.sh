#!/usr/bin/env bash
# Gandalf: one-time setup of the local test drive on macOS or Linux.
#
#   scripts/setup/setup.sh [--yes] [--no-voice] [--help]
#
# What it does, in order, skipping whatever is already done (safe to run again):
#   1. Node.js 26: uses yours if it is 26 or newer; otherwise, after asking, downloads the official
#      build from nodejs.org into var/node (checksum verified). Nothing is installed system-wide.
#   2. pnpm 10.33.4 through corepack, with its shim in var/bin (corepack itself into var/tools when
#      your Node has none). Then `pnpm install --frozen-lockfile`.
#   3. PostgreSQL 15 or later: finds the tools (see src/cli/testdrive_postgres.ts). When none are
#      found it prints the install command for your system and asks before running it.
#   4. The throwaway test cluster under var/pg17: `initdb --auth=trust`, listening on 127.0.0.1
#      port 54329 only, no Unix socket, no password, not a service. Then it creates the test
#      drive's database, applies the migrations, and stops the server again if it started it.
#   5. Local voice (Apple Silicon Macs only, and only if you say yes): a Python venv under
#      var/voice/.venv and the speech models. Everywhere else the test drive runs in text mode.
#   6. Runs `pnpm testdrive --check` and prints the two steps that are yours:
#      `pnpm admin:set-login` (you choose the login; no script or agent does) and `pnpm testdrive`.
#
# It never creates a login or a password, never reads or asks for an API key, and sends nothing
# anywhere apart from the downloads it names before making them.
set -euo pipefail

YES=0
VOICE=ask
for arg in "$@"; do
	case "$arg" in
	--yes | -y) YES=1 ;;
	--no-voice) VOICE=no ;;
	--help | -h)
		sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'
		exit 0
		;;
	*)
		echo "setup: unknown option: $arg (try --help)" >&2
		exit 2
		;;
	esac
done

STARTED=$(date +%s)
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

NODE_MAJOR=26
PNPM_VERSION=10.33.4
COREPACK_VERSION=0.36.0
PG_DATA=var/pg17
PG_PORT=54329
DATABASE=gandalf_testdrive

say() { printf '\n==> %s\n' "$*"; }
note() { printf '    %s\n' "$*"; }
die() {
	printf '\nsetup: %s\n' "$*" >&2
	exit 1
}
ask() {
	# ask "question" default(y|n): true on yes
	local question=$1 default=$2 reply
	if [ "$YES" = 1 ]; then
		note "$question -> yes (--yes)"
		return 0
	fi
	if [ ! -t 0 ]; then
		note "$question -> ${default} (no terminal to ask in)"
		[ "$default" = y ]
		return
	fi
	if [ "$default" = y ]; then
		read -r -p "    $question [Y/n] " reply || reply=
		[[ -z "$reply" || "$reply" =~ ^[Yy] ]]
	else
		read -r -p "    $question [y/N] " reply || reply=
		[[ "$reply" =~ ^[Yy] ]]
	fi
}
have() { command -v "$1" >/dev/null 2>&1; }

if ! grep -qs '"name": "gandalf"' package.json; then
	die "run this from inside the Gandalf repository (scripts/setup/setup.sh)."
fi

OS=$(uname -s)
ARCH=$(uname -m)
case "$OS" in
Darwin) PLATFORM=darwin ;;
Linux) PLATFORM=linux ;;
*) die "this script is for macOS and Linux; on Windows use scripts/setup/setup.ps1." ;;
esac
case "$ARCH" in
x86_64 | amd64) NODE_ARCH=x64 ;;
arm64 | aarch64) NODE_ARCH=arm64 ;;
*) die "no official Node.js build for this processor ($ARCH)." ;;
esac

if [ "$(id -u)" = 0 ]; then
	die "do not run this as root: PostgreSQL refuses to run as root. Run it as your own user."
fi

echo "Gandalf test drive setup: $ROOT ($OS $ARCH)"
mkdir -p var
chmod 700 var 2>/dev/null || true

# --- 1. Node.js -------------------------------------------------------------------------------
say "1/6 Node.js $NODE_MAJOR"
node_major() { "$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }
if [ -x var/node/bin/node ] && [ "$(node_major var/node/bin/node)" -ge "$NODE_MAJOR" ]; then
	export PATH="$ROOT/var/node/bin:$PATH"
	note "using var/node ($(node -v))"
elif have node && [ "$(node_major node)" -ge "$NODE_MAJOR" ]; then
	note "using your Node.js $(node -v) ($(command -v node))"
else
	if have node; then note "your Node.js is $(node -v); Gandalf needs $NODE_MAJOR or newer."; else note "no Node.js found."; fi
	have curl || die "curl is needed to download Node.js. Install curl, or install Node.js $NODE_MAJOR yourself, then run this again."
	base="https://nodejs.org/dist/latest-v${NODE_MAJOR}.x"
	note "will download from $base: SHASUMS256.txt and the $PLATFORM-$NODE_ARCH build (about 50 MB),"
	note "check its SHA-256 and unpack it into var/node (inside this folder only)."
	ask "Download Node.js $NODE_MAJOR now?" y || die "Node.js $NODE_MAJOR is needed. Install it yourself (https://nodejs.org) and run this again."
	tmp=$(mktemp -d)
	trap 'rm -rf "$tmp"' EXIT
	curl -fsSL --proto '=https' --tlsv1.2 "$base/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
	file=$(grep -oE "node-v[0-9.]+-${PLATFORM}-${NODE_ARCH}\.tar\.gz" "$tmp/SHASUMS256.txt" | head -n1)
	[ -n "$file" ] || die "no $PLATFORM-$NODE_ARCH build listed in $base/SHASUMS256.txt."
	note "downloading $file"
	curl -fsSL --proto '=https' --tlsv1.2 "$base/$file" -o "$tmp/$file"
	want=$(grep " $file\$" "$tmp/SHASUMS256.txt" | awk '{print $1}')
	if have sha256sum; then got=$(sha256sum "$tmp/$file" | awk '{print $1}'); else got=$(shasum -a 256 "$tmp/$file" | awk '{print $1}'); fi
	[ "$want" = "$got" ] || die "checksum mismatch for $file (expected $want, got $got). Nothing was installed."
	note "checksum ok ($got)"
	rm -rf var/node.partial
	mkdir -p var/node.partial
	tar -xzf "$tmp/$file" -C var/node.partial --strip-components=1
	rm -rf var/node
	mv var/node.partial var/node
	export PATH="$ROOT/var/node/bin:$PATH"
	note "installed $(node -v) in var/node"
fi

# --- 2. pnpm and the dependencies ------------------------------------------------------------
say "2/6 pnpm $PNPM_VERSION and dependencies"
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
mkdir -p var/bin
export PATH="$ROOT/var/bin:$PATH"
if have pnpm && [ "$(pnpm --version 2>/dev/null)" = "$PNPM_VERSION" ]; then
	note "pnpm $PNPM_VERSION ready ($(command -v pnpm))"
else
	# corepack before 0.31 carries npm signing keys that npm has since rotated, and fails with
	# "Cannot find matching keyid". Such an old one (e.g. a global install) is passed over for ours.
	SYSTEM_COREPACK_OK=0
	if have corepack; then
		COREPACK_HAVE=$(corepack --version 2>/dev/null || echo 0.0.0)
		COREPACK_MAJOR=${COREPACK_HAVE%%.*}
		COREPACK_MINOR=${COREPACK_HAVE#*.}
		COREPACK_MINOR=${COREPACK_MINOR%%.*}
		if [ "${COREPACK_MAJOR:-0}" -gt 0 ] 2>/dev/null || [ "${COREPACK_MINOR:-0}" -ge 31 ] 2>/dev/null; then
			SYSTEM_COREPACK_OK=1
		else
			note "your corepack is $COREPACK_HAVE ($(command -v corepack)); before 0.31 its npm signing keys are"
			note "out of date, so this uses corepack@$COREPACK_VERSION in var/tools instead (yours is left as it is)."
		fi
	fi
	if [ "$SYSTEM_COREPACK_OK" = 0 ]; then
		if [ ! -x var/tools/node_modules/.bin/corepack ]; then
			have corepack || note "your Node.js has no corepack (Node 25 and later do not ship it);"
			note "installing corepack@$COREPACK_VERSION from the npm registry into var/tools."
			npm install --prefix var/tools --no-audit --no-fund --loglevel=error "corepack@$COREPACK_VERSION" >/dev/null
		fi
		export PATH="$ROOT/var/tools/node_modules/.bin:$PATH"
	fi
	corepack enable --install-directory var/bin pnpm
	note "pnpm shim in var/bin; corepack keeps the pnpm $PNPM_VERSION download in its cache (${COREPACK_HOME:-~/.cache/node/corepack})."
	[ "$(pnpm --version)" = "$PNPM_VERSION" ] || die "pnpm reports $(pnpm --version), expected $PNPM_VERSION."
fi
note "pnpm keeps downloaded packages in its shared store: $(pnpm store path 2>/dev/null || echo 'see pnpm store path')"
if ! pnpm install --frozen-lockfile --reporter=append-only >var/setup-pnpm-install.log 2>&1; then
	tail -n 20 var/setup-pnpm-install.log | sed 's/^/    /'
	die "pnpm install failed (full output: var/setup-pnpm-install.log)."
fi
tail -n 2 var/setup-pnpm-install.log | sed 's/^/    /'
[ -x node_modules/.bin/tsx ] || die "pnpm install did not finish (node_modules/.bin/tsx is missing)."

# --- 3. PostgreSQL tools ----------------------------------------------------------------------
say "3/6 PostgreSQL tools"
find_pg() { node_modules/.bin/tsx src/cli/testdrive_postgres.ts "$PG_DATA"; }
if ! line=$(find_pg 2>"$ROOT/var/.pg_problem"); then
	note "$(cat var/.pg_problem)"
	if [ -f "$PG_DATA/PG_VERSION" ]; then
		die "fix the PostgreSQL version above, or move $PG_DATA away to start a new test cluster."
	fi
	install_cmd=
	if [ "$PLATFORM" = darwin ]; then
		have brew && install_cmd="brew install postgresql@17"
	elif have apt-get; then
		install_cmd="sudo apt-get install -y postgresql"
	elif have dnf; then
		install_cmd="sudo dnf install -y postgresql-server"
	elif have pacman; then
		install_cmd="sudo pacman -S --needed postgresql"
	elif have zypper; then
		install_cmd="sudo zypper install -y postgresql-server"
	fi
	[ -n "$install_cmd" ] || die "install PostgreSQL 15 or later (https://www.postgresql.org/download/), or set GANDALF_PG_BIN to its bin folder, then run this again."
	note "this installs PostgreSQL system-wide: $install_cmd"
	if [ "$PLATFORM" = linux ] && have apt-get; then
		note "(Debian and Ubuntu also start a system PostgreSQL service on port 5432; Gandalf does not use it.)"
	fi
	ask "Run it now?" n || die "install PostgreSQL ($install_cmd), then run this again."
	$install_cmd
	line=$(find_pg) || die "PostgreSQL is still not found. Set GANDALF_PG_BIN to its bin folder and run this again."
fi
rm -f var/.pg_problem
IFS=$'\t' read -r PG_BIN PG_MAJOR PG_SOURCE <<<"$line"
note "PostgreSQL $PG_MAJOR from $PG_SOURCE: $PG_BIN"

# --- 4. The test cluster and its database -----------------------------------------------------
say "4/6 the test PostgreSQL under $PG_DATA (127.0.0.1:$PG_PORT, loopback only)"
PG_USER=${GANDALF_PG_USER:-$(id -un)}
export GANDALF_PG_USER="$PG_USER"
if [ -f "$PG_DATA/PG_VERSION" ]; then
	note "already initialised (PostgreSQL $(cat "$PG_DATA/PG_VERSION")); left as it is."
else
	if [ -n "$(ls -A "$PG_DATA" 2>/dev/null)" ]; then
		die "$PG_DATA exists but is not a PostgreSQL cluster. Move it away and run this again."
	fi
	"$PG_BIN/initdb" -D "$PG_DATA" --auth=trust --username="$PG_USER" --encoding=UTF8 \
		--no-locale --no-instructions >var/pg17-initdb.log 2>&1 ||
		die "initdb failed; see var/pg17-initdb.log."
	{
		echo ""
		echo "# Gandalf test drive (scripts/setup/setup.sh): a throwaway local server."
		echo "listen_addresses = '127.0.0.1'"
		echo "port = $PG_PORT"
		echo "unix_socket_directories = ''"
	} >>"$PG_DATA/postgresql.conf"
	note "initialised: superuser '$PG_USER', trust login from this computer only (pg_hba: local and 127.0.0.1/::1)."
	note "no password is set or written anywhere; the server listens on 127.0.0.1 only."
fi

pg_ready() { "$PG_BIN/pg_isready" -h 127.0.0.1 -p "$PG_PORT" >/dev/null 2>&1; }
WAS_RUNNING=0
pg_ready && WAS_RUNNING=1

# testdrive --check starts the server if needed and creates the database, as a real start would.
if ! node_modules/.bin/tsx src/cli/testdrive.ts --check --no-voice 2>&1 | sed 's/^/    /'; then
	die "the test drive's database check failed (above). The server's log: $PG_DATA/server.log"
fi

note "applying the database migrations to $DATABASE"
if ! DATABASE_URL="postgres://${PG_USER}@127.0.0.1:${PG_PORT}/${DATABASE}" \
	node_modules/.bin/tsx src/db/migrate_cli.ts 2>&1 | sed 's/^/    /'; then
	die "the migrations failed (above)."
fi

if [ "$WAS_RUNNING" = 0 ]; then
	"$PG_BIN/pg_ctl" -D "$PG_DATA" -m fast -w stop >/dev/null 2>&1 &&
		note "stopped the test server again (pnpm testdrive starts it when needed)."
fi

# --- 5. Local voice ---------------------------------------------------------------------------
# spaCy (used by Kokoro's English front end) builds on Python 3.10 to 3.13 only; Homebrew's python3
# can be newer, so a versioned interpreter (or one uv manages) is looked for first.
python_ok_for_voice() {
	"$1" -c 'import sys; sys.exit(0 if (3, 10) <= sys.version_info[:2] <= (3, 13) else 1)' 2>/dev/null
}
voice_python() {
	local candidate found
	for candidate in python3.12 python3.13 python3.11 python3.10; do
		if have "$candidate" && python_ok_for_voice "$candidate"; then
			command -v "$candidate"
			return 0
		fi
	done
	if have uv; then
		for candidate in 3.12 3.13 3.11 3.10; do
			found=$(uv python find "$candidate" 2>/dev/null) || continue
			if [ -n "$found" ] && python_ok_for_voice "$found"; then
				echo "$found"
				return 0
			fi
		done
	fi
	if have python3 && python_ok_for_voice python3; then
		command -v python3
		return 0
	fi
	return 1
}

say "5/6 local voice"
VOICE_READY=0
if [ -x var/voice/.venv/bin/python ]; then
	VOICE_READY=1
	note "var/voice/.venv exists; left as it is."
	if ! python_ok_for_voice var/voice/.venv/bin/python; then
		note "WARNING: it runs $(var/voice/.venv/bin/python --version 2>&1); the Kokoro voice needs Python 3.10 to 3.13."
		note "Move var/voice/.venv aside and run this again to rebuild it."
	fi
elif [ "$PLATFORM" != darwin ] || [ "$NODE_ARCH" != arm64 ]; then
	note "local voice uses Apple's MLX and runs on Apple Silicon Macs only."
	note "Here the test drive runs in text mode: start it with  pnpm testdrive --no-voice"
elif [ "$VOICE" = no ]; then
	note "skipped (--no-voice). You can type to the test phone instead."
else
	note "This makes a Python venv in var/voice/.venv (MLX, mlx-audio, mlx-whisper, misaki from PyPI) and"
	note "downloads the speech models from Hugging Face (about 3 GB) into ~/.cache/huggingface."
	note "Not tested by this script's author on a Mac; it follows scripts/voicebox/voicebox.py."
	if ask "Set up local voice now?" n; then
		VOICE_PY=$(voice_python) || die "voice needs Python 3.10 to 3.13 (spaCy, which the Kokoro voice uses, does not build on newer ones). Install one, e.g.  brew install python@3.12  or  uv python install 3.12, then run this again."
		note "using $VOICE_PY ($("$VOICE_PY" --version 2>&1)) for the voice venv."
		"$VOICE_PY" -m venv var/voice/.venv
		var/voice/.venv/bin/python -m pip install --quiet --upgrade pip
		# misaki[en] is Kokoro's English text front end; current mlx-audio needs it and does not pull it in.
		var/voice/.venv/bin/python -m pip install --quiet mlx mlx-audio mlx-whisper numpy soundfile huggingface_hub "misaki[en]"
		# misaki[en] pulls spacy-curated-transformers, which breaks against current torch and is not used here.
		var/voice/.venv/bin/python -m pip uninstall --quiet -y spacy-curated-transformers >/dev/null 2>&1 || true
		var/voice/.venv/bin/python -m spacy download en_core_web_sm >/dev/null 2>&1 ||
			note "could not fetch spaCy's small English model now; the voice box fetches it on its first start."
		VOICEBOX_ONLINE=1 var/voice/.venv/bin/python - <<'PY'
import re, pathlib
from huggingface_hub import snapshot_download
src = pathlib.Path("scripts/voicebox/voicebox.py").read_text()
def default(name):
    return re.search(name + r' = os\.environ\.get\("[A-Z_]+", "([^"]+)"\)', src).group(1)
def pinned(name):
    m = re.search(name + r' = \("([^"]+)", "([0-9a-f]+)"\)', src)
    return m.group(1), m.group(2)
for repo, rev in [pinned("PARAKEET"), (default("KOKORO"), None), (default("WHISPER"), None)]:
    print(f"    downloading {repo}" + (f" at {rev[:12]}" if rev else ""))
    snapshot_download(repo, revision=rev)
PY
		VOICE_READY=1
		note "voice venv ready. The voice box starts with pnpm testdrive. If it reports a missing model"
		note "file, start once with VOICEBOX_ONLINE=1 so it may fetch it."
	else
		note "skipped. Run this again to add it later, or use pnpm testdrive --no-voice."
	fi
fi

# --- 6. Check and next steps ------------------------------------------------------------------
say "6/6 checks"
if [ "$PLATFORM" = linux ]; then
	for tool in lsof ps; do
		have "$tool" || note "WARNING: '$tool' is missing. The test drive uses it to confirm that each page it opens is its own; install it (e.g. sudo apt-get install lsof procps)."
	done
	have xdg-open || note "no xdg-open: the test drive cannot open a browser for you; use --no-open and open the pages yourself."
fi
ELAPSED=$(($(date +%s) - STARTED))
note "setup finished in ${ELAPSED}s."

RUN="pnpm"
if [ -x var/node/bin/node ] || [ -x var/tools/node_modules/.bin/corepack ]; then
	RUN="scripts/setup/pnpm.sh"
	note "Node.js or pnpm lives in var/ here, so use scripts/setup/pnpm.sh in place of pnpm"
	note "(or: export PATH=\"$ROOT/var/node/bin:$ROOT/var/bin:\$PATH\")."
fi
NOVOICE=""
[ "$VOICE_READY" = 1 ] || NOVOICE=" --no-voice"
cat <<EOF

Done. Two steps are yours, in your own terminal, in $ROOT:

  1. Create the CRM login (you choose the user name and password; nothing else does):
       $RUN admin:set-login

  2. Start the test drive (it asks for your Anthropic API key, hidden):
       $RUN testdrive$NOVOICE

  Guide: docs/runbooks/test_day.md   Setup notes: docs/runbooks/setup.md
EOF
