# Connections: Gmail, Google Calendar, QuickBooks Online (research, 2026-12-13, D-157)

What the official documentation says, read on 2026-12-13, and what the code does with it. Where a source
could not be reached from this container the note says so; nothing here was tried against a real Google
or Intuit account (FL-190).

## OAuth for a program on the owner's computer

- **RFC 8252, OAuth 2.0 for Native Apps** (https://www.rfc-editor.org/rfc/rfc8252): a native app uses the
  system browser, never an embedded one; a loopback redirect `http://127.0.0.1:{port}/{path}` on a port
  chosen at the time of the request is allowed (section 7.3), and the listener should bind the loopback
  interface only (section 8.3). The app must use PKCE (section 8.1). Code: `src/adapters/oauth/loopback.ts`
  binds 127.0.0.1 only, serves only `/callback`, echoes nothing back, and times out.
- **RFC 7636, PKCE** (https://www.rfc-editor.org/rfc/rfc7636): a 43 to 128 character verifier from the
  unreserved set, `S256` challenge = BASE64URL(SHA256(verifier)); the appendix B example is used as a test
  vector (`tests/unit/connections/oauth.test.ts`). `plain` is never used.
- **Google, OAuth 2.0 for iOS & Desktop apps**
  (https://developers.google.com/identity/protocols/oauth2/native-app): desktop clients use the loopback
  IP address flow with `http://127.0.0.1:port`; `code_challenge` and `code_challenge_method=S256`; a `state`
  value to compare on return; token endpoint `https://oauth2.googleapis.com/token`; refresh with
  `grant_type=refresh_token`; revoke at `https://oauth2.googleapis.com/revoke`. `access_type=offline` gives a
  refresh token; `prompt=consent` asks again so a refresh token is returned on reconnect. The desktop
  client's "secret" is not treated as secret by Google; it is still kept only in Bobby's file or environment.
- Google's 7-day refresh token expiry applies to apps in "Testing" publishing status with external users
  (https://developers.google.com/identity/protocols/oauth2#expiration). FL-196.

## Gmail

- Scopes (https://developers.google.com/gmail/api/auth/scopes): `gmail.readonly` (read all resources and
  metadata, no writes) and `gmail.compose` (create, read, update, delete drafts; **send** messages and
  drafts). Both are restricted scopes: an app outside testing needs Google's verification and, for stored
  data on a server, a security assessment. There is no drafts-only scope, so the program's own port has no
  send method at all (`src/adapters/google_gmail/port.ts`); FL-194.
- Drafts (https://developers.google.com/gmail/api/guides/drafts): `POST /gmail/v1/users/me/drafts` with
  `{ message: { raw, threadId } }`, `raw` being the RFC 2822 message base64url-encoded.
- Threads (https://developers.google.com/gmail/api/guides/threads): a draft joins a thread only when
  `threadId` is set, `In-Reply-To` and `References` follow RFC 2822, and the Subject matches.
- Reading: `users.messages.list` with `labelIds` and `q=newer_than:14d`, then `users.messages.get`
  (https://developers.google.com/gmail/api/reference/rest/v1/users.messages).

## Google Calendar

- Scopes (https://developers.google.com/calendar/api/auth): `calendar.calendarlist.readonly` (see the list
  of calendars), `calendar.events.freebusy` (see availability only, not event details) and
  `calendar.events.owned` (see, create, change and delete events on calendars the user owns). The wide
  `calendar` scope is never asked.
- Free/busy (https://developers.google.com/calendar/api/v3/reference/freebusy/query):
  `POST /calendar/v3/freeBusy` with `timeMin`, `timeMax`, `items[]`; each calendar in the answer may carry
  `errors` instead of `busy`, which the code treats as a failed read of the whole set (fail closed).
- Events (https://developers.google.com/calendar/api/v3/reference/events/insert): `POST
  /calendar/v3/calendars/{calendarId}/events`.

## QuickBooks Online (Intuit)

- Intuit's developer pages (developer.intuit.com, developer.api.intuit.com) answered 403 through this
  container's proxy, so the endpoints were taken from Intuit's own published OAuth clients:
  - https://github.com/intuit/oauth-jsclient (`src/OAuthClient.js`): authorize
    `https://appcenter.intuit.com/connect/oauth2`, token `https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer`
    (HTTP Basic client authentication), revoke `https://developer.api.intuit.com/v2/oauth2/tokens/revoke`
    (JSON `{ token }`), user info, API bases `https://sandbox-quickbooks.api.intuit.com` and
    `https://quickbooks.api.intuit.com`, scope `com.intuit.quickbooks.accounting`.
  - https://github.com/intuit/oauth-pythonclient (`intuitlib/config.py`): the same endpoints.
  - The jsclient's wiki on token lifetimes: access token 1 hour, refresh token 100 days, and the refresh
    token can change on each refresh (rotation). The code always stores the refresh token the answer
    carries (`src/services/connections/tokens.ts`).
  - The company id arrives as `realmId` on the redirect; without it there is nothing to read
    (`no_company`).
- PKCE: Intuit's clients do not send `code_challenge`; the code sends it anyway with the client secret.
  Whether Intuit enforces it is undocumented (FL-193).
- Redirect: Intuit requires the exact redirect URI registered on the app; `http://localhost` is accepted
  for development keys only, production keys need https (FL-192). The CLI uses a fixed port
  (`QUICKBOOKS_REDIRECT_PORT`, default 8765) with host `localhost`.
- Queries (Intuit's query language, summarised with examples at
  https://www.apideck.com/blog/how-to-get-invoices-from-quickbooks-online-api):
  `GET /v3/company/{realmId}/query?query=select * from Invoice where Balance > '0' STARTPOSITION 1
  MAXRESULTS 1000&minorversion=75`. Amounts arrive as JSON decimals; they become integer minor units in
  `src/domain/pricing/external_amounts.ts` only when exact (never rounded; otherwise the invoice is
  skipped and counted).

## What the code takes from this

- Separate grants per connection, each asking only the scopes of the uses ticked; a use not granted
  cannot be switched on (the owner connects again with it ticked).
- Refresh tokens sealed with AES-256-GCM under `var/connections.key` (0600, folder 0700), bound to the
  connection's name; only owner processes read it. Tokens never enter the database, logs or pages.
- Nothing goes out unapproved: Gmail replies and QuickBooks reminders become Gmail **drafts** after the
  owner's yes on the exact shown words; calendar visits are added after the yes.

## Addendum 2026-12-13 (review F-5, D-161): one Google permission for Gmail and Calendar

Google's "OAuth 2.0 for iOS & Desktop Apps" page
(https://developers.google.com/identity/protocols/oauth2/native-app, section "Token revocation", read
2026-12-13 through a stored copy) says: "Revocation removes all OAuth 2.0 scopes previously granted to a
project", and "If the token is an access token and it has a corresponding refresh token, the refresh token
will also be revoked." The same page says incremental authorization is not supported for installed apps.

So when Gmail and Google Calendar are connected with the owner's one OAuth client (one Google Cloud
project) and the same Google account, revoking either grant ends the other: its next refresh gets
`invalid_grant` and it shows "needs reconnecting". Not checked against a live Google account (nothing is
connected here); if the two were connected with different Google accounts, revoking one would not touch
the other, and Gandalf cannot tell which (it keeps no account id beyond the shown address).

What Gandalf does (src/services/connections/disconnect.ts): while the other Google connection is still
connected (any state but disconnected), disconnecting one deletes its saved sign-in and what was read
here but does not call Google's revoke endpoint (`revoked: "shared_grant_kept"`), and says so; the last
of the two to be disconnected revokes, which ends the whole permission. A connect that ends with nothing
granted likewise does not revoke while the other is connected. The admin page and the phone's confirm
sheet say plainly before the button that the two share one Google permission.
