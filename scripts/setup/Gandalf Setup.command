#!/bin/bash
# Double-click on a Mac: sets up the Gandalf local test drive in Terminal.
#
# In the repository (scripts/setup/) it runs setup.sh there. From the disk image built by
# build-dmg.sh it first copies the Gandalf folder next to it to ~/Gandalf (asking first, and never
# over an existing folder), then runs setup.sh in that copy. It creates no login and asks for no key.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
pause() {
	echo
	read -r -p "Press Return to close this window. " _ || true
}
is_gandalf() { grep -qs '"name": "gandalf"' "$1/package.json"; }

if is_gandalf "$HERE/../.."; then
	REPO="$(cd "$HERE/../.." && pwd)"
elif [ -d "$HERE/Gandalf" ] && is_gandalf "$HERE/Gandalf"; then
	REPO="${GANDALF_DIR:-$HOME/Gandalf}"
	if [ -e "$REPO" ]; then
		if is_gandalf "$REPO"; then
			echo "Using your existing Gandalf folder: $REPO (not overwritten)."
		else
			echo "$REPO exists and is not Gandalf. Move it away, or set GANDALF_DIR, and try again."
			pause
			exit 1
		fi
	else
		echo "This copies Gandalf from the disk image to: $REPO"
		read -r -p "Continue? [Y/n] " reply || reply=
		if [[ -n "$reply" && ! "$reply" =~ ^[Yy] ]]; then
			pause
			exit 1
		fi
		# ditto keeps permissions; the quarantine flag of a downloaded image is dropped from the copy.
		if command -v ditto >/dev/null; then
			ditto "$HERE/Gandalf" "$REPO" || { pause; exit 1; }
			xattr -dr com.apple.quarantine "$REPO" 2>/dev/null || true
		else
			cp -R "$HERE/Gandalf" "$REPO" || { pause; exit 1; }
		fi
		echo "Copied."
	fi
elif is_gandalf "${GANDALF_DIR:-$HOME/Gandalf}"; then
	REPO="${GANDALF_DIR:-$HOME/Gandalf}"
	echo "Using your Gandalf folder: $REPO"
else
	echo "Could not find Gandalf: not next to this file, and not at ${GANDALF_DIR:-$HOME/Gandalf}."
	echo "Put your Gandalf folder there (or set GANDALF_DIR), then double-click this again."
	pause
	exit 1
fi

cd "$REPO" || exit 1
bash scripts/setup/setup.sh "$@"
status=$?
if [ "$status" = 0 ]; then
	echo
	echo "Open Terminal, then:  cd \"$REPO\""
	echo "and run the two steps printed above."
fi
pause
exit "$status"
