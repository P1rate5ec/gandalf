#!/usr/bin/env bash
# Builds "Gandalf Setup.dmg" on a Mac with hdiutil:  scripts/setup/build-dmg.sh [--no-source] [--out DIR]
#
# The image holds:
#   Gandalf Setup.command   double-click: copies Gandalf to ~/Gandalf (asks first), then runs setup.sh
#   README.txt              what it does, what it does not do, and the two steps that stay yours
#   Gandalf/                the committed tree at HEAD (`git archive`), unless --no-source
#
# `git archive` takes only what is committed: no var/, no node_modules, no login file, no .env.
# The image is NOT signed or notarized (that needs Bobby's Apple Developer ID). macOS will say it
# is from an unidentified developer: right-click "Gandalf Setup.command", Open, then Open again.
# Building it sends nothing anywhere. Written on Linux; never run on a Mac yet.
set -euo pipefail

SOURCE=1
OUT=
while [ $# -gt 0 ]; do
	case "$1" in
	--no-source) SOURCE=0 ;;
	--out)
		OUT=${2:?--out needs a folder}
		shift
		;;
	--help | -h)
		sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'
		exit 0
		;;
	*)
		echo "build-dmg: unknown option: $1" >&2
		exit 2
		;;
	esac
	shift
done

[ "$(uname -s)" = Darwin ] || {
	echo "build-dmg: needs macOS (hdiutil). Nothing was built." >&2
	exit 3
}
command -v hdiutil >/dev/null || {
	echo "build-dmg: hdiutil not found." >&2
	exit 3
}

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
OUT=${OUT:-$ROOT/var/dist}
mkdir -p "$OUT"
COMMIT=$(git rev-parse --short HEAD)
if ! git diff --quiet HEAD -- 2>/dev/null; then
	echo "build-dmg: note: uncommitted changes are NOT in the image (it is built from $COMMIT)."
fi

STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT
VOL="$STAGE/Gandalf Setup"
mkdir -p "$VOL"
cp "scripts/setup/Gandalf Setup.command" "$VOL/"
chmod +x "$VOL/Gandalf Setup.command"
if [ "$SOURCE" = 1 ]; then
	mkdir -p "$VOL/Gandalf"
	git archive --format=tar HEAD | tar -x -C "$VOL/Gandalf"
fi

cat >"$VOL/README.txt" <<EOF
Gandalf test drive, setup image (built from commit $COMMIT)

Double-click "Gandalf Setup.command". The first time, macOS may say it is from an
unidentified developer: right-click it, choose Open, then Open again.

It opens Terminal and:
  - copies the Gandalf folder from this image to ~/Gandalf (it asks first and never
    overwrites an existing folder; set GANDALF_DIR to choose another place),
  - runs scripts/setup/setup.sh there: Node.js 26 (downloaded into Gandalf/var/node only
    if yours is older, after asking), pnpm and the packages, a throwaway PostgreSQL on
    127.0.0.1 port 54329 (no password, this computer only), and, on Apple Silicon and
    only if you say yes, the local voice (about 3 GB of speech models).
If PostgreSQL is not installed it offers "brew install postgresql@17" and asks first.

It never creates a login and never asks for an API key. Those two steps are yours,
in Terminal, in the Gandalf folder:
  1. pnpm admin:set-login      (you choose the CRM user name and password)
  2. pnpm testdrive            (it asks for your Anthropic API key, hidden)
If setup says Node.js or pnpm lives in var/, use scripts/setup/pnpm.sh in place of pnpm.

Everything runs on this Mac for a fictional business. Nothing is sent, called or posted.
More: docs/runbooks/setup.md and docs/runbooks/test_day.md inside the Gandalf folder.
EOF

DMG="$OUT/Gandalf Setup.dmg"
rm -f "$DMG"
hdiutil create -volname "Gandalf Setup" -srcfolder "$VOL" -fs HFS+ -format UDZO -ov "$DMG" >/dev/null
hdiutil verify "$DMG" >/dev/null
echo "build-dmg: $DMG ($(du -h "$DMG" | cut -f1), commit $COMMIT, $([ "$SOURCE" = 1 ] && echo 'with' || echo 'without') source)."
echo "build-dmg: unsigned and not notarized. To sign: codesign/notarytool with an Apple Developer ID (Bobby's)."
