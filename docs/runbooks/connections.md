# Runbook: connecting Gmail, Google Calendar and QuickBooks Online

Connections (D-157) let Gandalf use what the business already has. Each one is **off** until you turn it
on, does only the uses you tick, and can be disconnected at any time (the access is taken back at Google or
Intuit and what was read is deleted here). Gandalf never sends mail: replies and reminders you approve are
put in your **Gmail drafts**, and you send them from Gmail. Everything is proven in simulation only
(`docs/limitations.md`, FL-190 to FL-199); nothing has been run against a real account.

Every step below is Bobby's. No agent creates, chooses, reads or types an OAuth client id, client secret,
token or password (invariant 12). Connecting happens only on the computer, in a terminal, with your own
browser; the phone and the desktop page only show the command.

## 1. Make your own OAuth clients (once)

### Google (Gmail and Calendar)

1. In Google Cloud Console, make (or pick) a project for the business.
2. APIs & Services > Library: enable the **Gmail API** and the **Google Calendar API**.
3. OAuth consent screen: user type as fits your account; add yourself as a test user while the app is in
   "Testing". In Testing, Google ends the sign-in after 7 days and the connection shows "Connect again"
   (FL-196). Publishing with Gmail scopes needs Google's verification (FL-194).
4. Credentials > Create credentials > OAuth client ID > **Desktop app**. Download the JSON.
5. Keep it outside the repository, readable only by you:
   ```sh
   mkdir -p ~/.config/gandalf && mv ~/Downloads/client_secret_*.json ~/.config/gandalf/google-client.json
   chmod 600 ~/.config/gandalf/google-client.json
   export GOOGLE_OAUTH_CLIENT_FILE=~/.config/gandalf/google-client.json
   ```
   (Or set `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET` in your shell.) A file readable by
   others is refused.

### QuickBooks Online (Intuit)

1. On developer.intuit.com, create an app with the **Accounting** scope.
2. Keys & OAuth: add the redirect URI `http://localhost:8765/callback` (for another port, set
   `QUICKBOOKS_REDIRECT_PORT` to match). Intuit accepts `localhost` for **development** keys only; production
   keys need an https redirect, which this computer does not have yet (FL-192).
3. Put the client id and secret in a file only you can read:
   ```sh
   printf '{"client_id":"%s","client_secret":"%s"}\n' "<your id>" "<your secret>" > ~/.config/gandalf/quickbooks-client.json
   chmod 600 ~/.config/gandalf/quickbooks-client.json
   export QUICKBOOKS_CLIENT_FILE=~/.config/gandalf/quickbooks-client.json
   ```
   (Type it yourself; or set `QUICKBOOKS_CLIENT_ID` and `QUICKBOOKS_CLIENT_SECRET`.)

## 2. Connect

With the owner database (`OWNER_DATABASE_URL`, or `DATABASE_URL`) migrated to 0023:

```sh
pnpm connect google                     # Gmail, then Google Calendar
pnpm connect gmail --uses read_inquiries          # only some uses
pnpm connect quickbooks                 # sandbox company; add --production for production keys
pnpm connect status
```

The command prints an address. Open it in your browser, sign in, and allow what is listed. The answer comes
back to a listener on this computer only (127.0.0.1 for Google, `localhost:8765` for Intuit); it waits up to
five minutes. The connection is then recorded **off**.

| Use | Scopes asked | What it does |
|---|---|---|
| Gmail: Read new inquiries | `gmail.readonly` | Reads new mail (last 14 days, at most 25 a read) in one label you choose, never the whole inbox by default: a label named "Gandalf" if you make one (a Gmail filter can file inquiries there), else nothing until you pick one with `pnpm connect label`. Unknown senders become leads, every message joins the inbox. A STOP by email opts out only an address that is exactly a contact's stored one; any other STOP is held for you to clear (anyone can forge a From line; Gmail's SPF and DKIM verdicts are not read, FL-224) |
| Gmail: Draft replies | `gmail.compose` | Puts replies and QuickBooks reminders you approve into Gmail drafts. The program has no send |
| Calendar: See when you're busy | `calendar.calendarlist.readonly`, `calendar.events.freebusy` | Busy times on the calendars you pick (next 60 days) keep callers from being booked then. Event names are not read |
| Calendar: Add visits | `calendar.calendarlist.readonly`, `calendar.events.owned` | Adds booked visits to the calendar you pick, each after your yes |
| QuickBooks: Read open invoices | `com.intuit.quickbooks.accounting` | Open invoices next to Money (not added to its totals) |
| QuickBooks: Prepare overdue reminders | same | A reminder per overdue invoice, for your yes; needs Gmail "Draft replies" |

## 3. Choose and switch

```sh
pnpm connect label "Website inquiries"            # the one Gmail label read (default: a label named "Gandalf"; none, nothing is read)
pnpm connect calendars                            # list your calendars
pnpm connect calendars <id>,<id> --visits <id>    # busy-time calendars, and where visits go
pnpm connect uses gmail read_inquiries            # narrow ("none" turns it off)
pnpm connect on gmail
pnpm connect sync                                 # read now (also on the phone and the desktop page)
```

Turning a use off deletes what it read (busy times, invoices) and withdraws its waiting drafts. Reading is
not on a timer yet (FL-191): read from the terminal, the phone (More > Connections > Read now) or the
desktop page (Settings > Connections).

## 4. Disconnect

```sh
pnpm connect disconnect gmail
```

The sign-in is revoked at Google or Intuit and deleted here either way. If the provider could not be told,
remove the access by hand: https://myaccount.google.com/permissions for Google, or the connected apps page in
QuickBooks (Settings > Manage apps / connected apps).

## Where things are kept

- `var/connections.key` (0600, folder 0700): the key that seals the stored sign-ins, made by the first
  `pnpm connect`. `CONNECTIONS_KEY_FILE` moves it. Deleting it makes every connection need connecting again.
- `var/connections/<name>.grant` (0600): the sealed sign-in. `CONNECTIONS_DIR` moves the folder.
- `var/connections/<name>.lock` (0600, only while in use): one program at a time refreshes, writes or
  disconnects a connection's sign-in (D-161). A lock left by a program that is no longer running, or older
  than two minutes, is taken over; a program that waits more than 30 seconds says the connection is busy and
  tries again on its next read. It is safe to delete a `.lock` file when no Gandalf program is running.
- Gmail, Google Calendar and Google reviews share one Google permission (Google ends the whole permission on
  revoke): while another of them is connected, disconnecting one does not tell Google; disconnecting the last
  one does (D-167).
- Never in the database, logs, pages or the phone: refresh tokens, access tokens, client secrets.
- The database keeps the connection's state, uses, account name, granted scopes, busy times, open invoices
  and the drafts waiting for your yes.

`pnpm phone:api` and `pnpm admin` read the same key and folder: start them with the same
`CONNECTIONS_*` settings (and the client settings, for refresh) to read and disconnect from the phone or the
desktop page; without them those pages can switch and narrow only.

## Google reviews (D-167)

A fourth connection, `google_business` ("Google reviews"), reads the business's Google reviews and posts the
replies you approve. Same rules: off until you turn it on, every reply waits for your yes (phone Approve or
More > Google reviews, desktop Reviews page), nothing is ever posted by itself. Proven in simulation only
(FL-280 to FL-289). Google's own steps, all yours (sources: `docs/research/2026-12-13-reviews.md`):

1. Your Business Profile must be verified, active for 60 days or more, with a website on it.
2. Ask Google for API access for your Cloud project with the "GBP API access request form" (Application for
   Basic API Access; it asks for the project number). Until Google approves, the quota page shows 0 requests
   per minute and every read fails.
3. In the same project, enable the My Business Account Management API, the My Business Business Information
   API and the Google My Business API.
4. On the OAuth consent screen, add the scope `https://www.googleapis.com/auth/business.manage`. The same
   Desktop client file (`GOOGLE_OAUTH_CLIENT_FILE`) is used.

Then:

```sh
pnpm connect google_business                       # sign in; with one business it is picked for you
pnpm connect google_business --uses read_reviews   # read only; no posting at all
pnpm connect locations                             # list your businesses
pnpm connect locations accounts/<id>/locations/<id>   # pick the one whose reviews are read
pnpm connect on google_business
pnpm connect sync google_business                  # read now
```

| Use | Scope | What it does |
|---|---|---|
| Read reviews | `business.manage` | Reads up to 200 reviews of the one business picked (newest first), flags a 1 or 2 star review without a reply (pushed once as "A low Google review needs you."), and writes a reply for your yes for unanswered reviews up to 90 days old, at most 20 a read, in your writing style when that is on |
| Post replies you approve | `business.manage` | Posts on Google exactly the reply you approved. Google may hold it for checking (`PENDING`) |

`business.manage` is wide: Google lets it change the profile too. Gandalf's adapter has only the four calls
listed in the research note; nothing else is reachable through it. Turning "Read reviews" off or disconnecting
deletes the reviews and replies kept here. Reports and the weekly brief need no connection.

## After merging

```sh
pnpm db:migrate               # migration 0023
pnpm db:grant-runtime         # for both roles: the new connection tables are read-only to the public role
```

After merging the reviews lane: `pnpm db:migrate` (migration 0028) and `pnpm db:grant-runtime` again, for both
roles and with `--office` for the office role (the review tables are out of the public role's reach, and the
office role may delete reviews and replies when a use is turned off).
