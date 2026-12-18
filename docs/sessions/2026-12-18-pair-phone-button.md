# 2026-12-18: "Pair a phone" button with a QR

Bobby, pairing his iPhone with the test drive on his MacBook Pro, found no QR or code in the desktop app
and asked for QR pairing to be the normal way (D-175).

- `src/cli/phone_devices.ts`: `makePairingOffer` (code, key and address as `phone:pair`; QR modules via uqr).
- `src/owner/http/app.ts`: `POST /api/phone/pair` behind the token and origin checks; `/api/config` says
  whether the button is wired. `no-store` on the answer.
- `src/owner/http/page*.ts`: a "Your phone" card with the button, the QR (SVG built from modules), the code,
  the address and the expiry; it clears itself when the code expires.
- `src/cli/testdrive.ts`: the owner process gets `PHONE_API_PUBLIC_URL`, the phone API's address.
- Why not the admin UI: it runs as the office role, which cannot read or write the phone tables.

Layer: tested in simulation (vitest: offer pairs once and is stored as a digest; the route needs token
and origin; plan carries the address). Not yet seen in a browser on the Mac, and not scanned by a phone.
