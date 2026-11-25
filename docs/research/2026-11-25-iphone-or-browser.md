# iPhone app or browser-based? Facts for a discussion

Date: 2026-11-25. Research only; a separate reviewer recommends. Web pages fetched were treated as data. "UNVERIFIED" marks a claim from a single secondary source, from memory, or one I could not confirm on a primary page. Search tooling returned mostly blogs, forums and vendor pages, so few claims are checked against Apple's own text. Current iOS: Safari 26.5 release notes exist (iOS 26.5 is current as far as I can tell); whether iOS 27 has shipped is UNVERIFIED (one page forecast September 2026).

## 0. Our code, as read

- Owner server (`src/cli/owner_server.ts`) binds only to `127.0.0.1` (line 132 `app.listen({host:"127.0.0.1"})`), takes its own port, needs `OWNER_API_TOKEN` of minimum length that must differ from the brain's token. So today it is unreachable from a phone by design. Any phone client needs one of the access routes in section 5.
- Invariant 12: only Bobby creates login credentials (interactive setup command). A passkey enrolment step would have to be run by him, which fits.

## 1. What an iPhone home-screen web app (PWA) can and cannot do

Main source: firt.dev iOS PWA compatibility notes, updated 2026-10-13 (https://firt.dev/notes/pwa-ios/). Others as cited.

Works:
- Web Push, installed apps only, since iOS 16.4; Declarative Web Push since 18.4 (no service worker needed, installed apps only). Badging since 16.4 (firt.dev). Permission can be asked only after a user tap inside the installed app.
- Microphone and camera via getUserMedia (since 13), MediaRecorder (14.5), WebRTC (since 11), Screen Wake Lock (installed apps 18.4), Media Session (15), geolocation, file/photo upload through `<input>` (opens camera or library), Web Share (sharing out), WebAuthn (14.5) so passkeys/Face ID work, Digital Credentials (26.0), persistent storage (15.2) and quota management (17). Login cookies are copied into the installed app since 17.2.
- iOS 26: every site added to the Home Screen opens as a web app by default (user can switch it off in the add sheet); manifest no longer needed (firt.dev; Heise https://heise.de/-10749652). WebTransport in 26.4.

Does not work (firt.dev): Web Bluetooth; manifest share_target (the app cannot be a destination in the share sheet, so "share a photo to our app" is not possible); Background Sync, Periodic Sync, Background Fetch; manifest shortcuts; install prompt events (user must do Share > Add to Home Screen by hand); link capturing (links from messages open in Safari, not the app). Not mentioned by any source: widgets, Live Activities, Siri/Shortcuts/App Intents, Action button, CarPlay, Bluetooth audio route control. My understanding is these are native-only (UNVERIFIED for the PWA side; no source says otherwise).

Reliability and known bugs:
- Push subscriptions: Safari cancels a subscription after about three "silent" pushes (a push that does not show a notification in time). Fixable by always calling showNotification inside waitUntil (https://dev.to/progressier/how-to-fix-ios-push-subscriptions-being-terminated-after-3-notifications-39a7). WebKit bug 273063 reports subscriptions becoming invalid for a few users with no `pushsubscriptionchange` event to re-subscribe (https://bugs.webkit.org/show_bug.cgi?id=273063). Apple forum threads report subscriptions disappearing after a week or two; no official lifetime documented (https://developer.apple.com/forums/thread/727372). A May 2026 Discourse bug: silent failure when the service worker does not control the app (https://meta.discourse.org/t/push-notification-subscription-in-ios-pwa-silently-failing-because-of-sw-not-controlling-the-app/402645). Net: usable but needs a "heartbeat re-subscribe on every launch" design and a fallback channel (SMS or call) for anything urgent.
- Critical/time-sensitive: Web Push to a PWA does not go through the native notification entitlements. I found no source showing a PWA can set the Time Sensitive or Critical interruption level; Focus modes and the ring/silent switch apply (UNVERIFIED but consistent with the sources). Native can: see section 2.
- Microphone: long-open WebKit bug that in standalone mode permission is re-asked or the stream stopped when the route or hash changes (https://bugs.webkit.org/show_bug.cgi?id=215884; Apple forum https://developer.apple.com/forums/thread/788518). Mitigation: one long-lived page, no navigation during a voice session.
- Locked screen / background: no source confirms a PWA can keep a microphone or a live voice session when the screen locks or the app is backgrounded. A related WKWebView report says audio cuts out in the background (https://developer.apple.com/forums/thread/689182). Treat continuous hands-free voice in a PWA as foreground only (UNVERIFIED either way; needs a device test).
- Storage: WebKit made an explicit exception so the 7-day script-writable-storage deletion skips a Home Screen app's first-party domain (https://webkit.org/blog/11338/cname-cloaking-and-web-privacy/); one WebKit bug (237350) reported cookie loss after 7 days, comment says outdated. General quota eviction under storage pressure: no source found. Do not treat the PWA as the only copy of any photo or record.
- Offline: service workers and cache work; no background sync, so an offline-captured photo uploads only when the app is next opened.
- Install friction: Share > Add to Home Screen, an extra few taps (a forum poster says five, unofficial). Push permission only from inside the installed icon. A customer-facing site cannot rely on this; the owner can do it once.
- Bluetooth/CarPlay: no Web Bluetooth. Audio plays over the car's Bluetooth like any audio, and a web page can use Media Session metadata, but there is no CarPlay UI (UNVERIFIED but no source claims otherwise).
- EU: Apple announced in Feb 2024 it would remove Home Screen web apps in the EU, then reversed in March 2024 and kept them (https://www.macrumors.com/2024/03/01/apple-walks-back-decision-to-disable-eu-web-apps/). Nothing found changing this in 2026. Not relevant if the client is in the US; relevant only if sold in the EU later.

## 2. What a native app adds

- Push: APNs with Time Sensitive interruption level (needs only a capability, no Apple approval, breaks through Focus, still respects the silent switch) and Critical Alerts (entitlement com.apple.developer.usernotifications.critical-alerts; overrides mute and Focus; Apple limits it to health, safety, security style uses; user must also allow it) (WWDC21 https://developer.apple.com/videos/play/wwdc2021/10091; vendor guide https://newly.app/articles/critical-alerts-entitlement). Whether a construction-owner "urgent job alert" qualifies is uncertain; I would expect Time Sensitive to be the realistic level (UNVERIFIED judgment).
- CallKit and PushKit (VoIP push): lets an incoming call from the assistant ring like a phone call, full screen, on the lock screen. From memory: Apple requires that a VoIP push report a call to CallKit immediately or the app is throttled (UNVERIFIED here). Quo's native app is a live example of a business phone app (https://apps.apple.com/app/id1241817309).
- Background audio conversation: the "audio" background mode keeps a voice session alive with the screen locked (standard Apple capability, from memory, UNVERIFIED in this search).
- CarPlay: since iOS 26.4 (Feb 2026) a "voice-based conversational app" category exists. Voice must be the primary mode on launch; the app answers questions and takes actions; at most three template screens; no text or imagery in responses; needs a CarPlay entitlement requested from and approved by Apple; user opens the app by tapping it on the car screen, it cannot replace Siri or be summoned by voice alone. ChatGPT and Perplexity shipped support (https://9to5mac.com/2026/02/18/ios-26-4-adds-support-for-voice-based-ai-apps-to-carplay/; https://www.macrumors.com/2026/02/18/ios-26-4-carplay-support/; https://9to5mac.com/2026/04/17/apples-carplay-feature-now-supports-multiple-ai-chatbot-apps-from-iphone/). A reviewer should check whether a private business assistant fits the entitlement criteria (UNVERIFIED).
- Siri, App Intents, Shortcuts, Action button, widgets, Live Activities, Apple Watch: native-only; no source claims web access. Typical uses here: "Hey Siri, ask the office...", Action button to start a voice session, lock-screen widget with pending approvals, a Live Activity for a job or an urgent approval (from memory, UNVERIFIED in this pass).
- Offline photo capture and background upload queue (URLSession background uploads): native only (from memory, UNVERIFIED).
- Keychain, Secure Enclave, App Attest: App Attest (iOS 14+) lets the server verify requests come from a genuine copy of our app on a genuine device; it is weak against a jailbroken device relaying valid assertions and needs server-side counter checks (https://developer.apple.com/documentation/devicecheck/establishing-your-app-s-integrity.md; https://approov.io/blog/limitations-of-apple-devicecheck-and-apple-app-attest). A PWA has no equivalent; passkeys cover user identity, not app identity.

## 3. The third way, and the wrapper/framework options

Phone line / text as the owner's voice channel (no app):
- Owner phones or texts a private number; voice works on a locked phone, in a truck over Bluetooth or CarPlay phone audio, with no install. Phone calls also ring through Focus per the owner's favourites settings.
- Caller ID is not identity. Vendors state it is the cheapest, easiest-to-fake signal; use it only as a lookup hint, then require a second factor: keypad PIN (lock after a few wrong tries), or a one-time code sent to the number on file, deterministic and outside the model (https://elevenlabs.io/blog/designing-secure-caller-identity-authentication-flows-for-voice-agents; https://www.retellai.com/learn/caller-identity-verification; https://justcall.io/blog/ai-voice-agent-caller-identification.html). STIR/SHAKEN attests the carrier's knowledge of the number, not the person (https://www.pindrop.com/article/stir-shaken-not-call-authentication/). Voice biometrics are exposed to AI voice cloning; do not use as the only factor.
- For approvals, a spoken yes on a call is weaker than a signed approval. A workable pattern (design option, not found in a source): the call hears the request, the server texts a one-time link that opens the PWA for passkey/Face ID confirmation of money, deletion or send actions. Our own memory notes say a spoken owner yes approves actions and real Mac control asks per task; this would be a policy decision for Bobby.
- Text (SMS) cost and rules (A2P 10DLC registration in the US) were not researched here.
- Hermes Agent works exactly this way: a gateway to Telegram, Discord, Slack, Google Chat, WhatsApp; voice messages are transcribed to text; default-deny allowlist of user IDs (https://hermes-agent.nousresearch.com/docs/user-guide/messaging/). iMessage and phone-call support: unconfirmed. OpenClaw: not found in this pass.

Wrapper and framework options:
- Capacitor: wraps the existing web app in a WKWebView and adds native plugins (push via APNs, camera, haptics, etc.). Reuses nearly all the web UI. One Apple forum case: a wrapper loading a remote URL did not get push, bundling assets locally did (https://developer.apple.com/forums/thread/789719; single report, UNVERIFIED). Capacitor does not by itself give CallKit, CarPlay, widgets or Live Activities; those need Swift code or community plugins.
- Expo / React Native: real native UI, strong EAS build and TestFlight/App Store submission tooling, big native-module ecosystem; Expo web uses react-native-web, so a React 19 server-rendered web app cannot be reused as is: you share logic, types, API client and maybe some components, and rewrite screens (https://www.pkgpulse.com/guides/react-native-vs-expo-vs-capacitor-cross-platform-mobile-2026, vendor blog). Voice, CarPlay, CallKit and Live Activities still need custom native modules or config plugins.
- Fully native Swift: best access to everything in section 2; no code sharing; one platform only.
- Costs: Apple Developer Program 99 USD per year (Apple, region varies; https://developer.apple.com/programs/whats-included/?product=WM). TestFlight: up to 10,000 external testers by email or public link (same source); builds expire after 90 days (from memory, UNVERIFIED). Google Play fee not researched. Effort numbers: no reliable source found; any estimate would be mine.
- Distribution for one company: TestFlight (internal/external), unlisted App Store distribution (public link, not searchable), or Custom App distribution through Apple Business Manager, which needs a D-U-N-S-registered organisation (Apple "Switching to the Apple Developer Program": https://developer.apple.com/support/switching-to-the-apple-developer-program/). Enterprise Program is 299 USD and meant for large internal fleets (same source); not a fit for a small firm (my judgment). Whether unlisted needs extra approval beyond review: UNVERIFIED.

App Store Review rules that bite:
- 4.2 Minimum Functionality: apps that are just a repackaged website get rejected; developers report rejections even with a few native features added (https://www.mobiloud.com/blog/app-store-review-guidelines-webview-wrapper; https://developer.apple.com/forums/thread/835422). A Capacitor shell with real native push, camera, Face ID, and voice features is more defensible than a bare webview, but there is no guarantee. Actual guideline text not fetched; sub-clause numbering inconsistent across sources.
- AI and data: since the 2025-11-13 update, guideline 5.1.2(i) requires clear disclosure and explicit permission before sharing personal data with third-party AI (https://developer.apple.com/news/?id=ey6d8onl; https://techcrunch.com/2025/11/13/apples-new-app-review-guidelines-clamp-down-on-apps-sharing-personal-data-with-third-party-ai). Rejections under it are documented (https://developer.apple.com/forums/thread/815109). For us, the model provider is a third-party AI. Owner voice, job photos and call recordings of customers would be in scope; the consent screen must name what is sent and to whom.
- Account deletion (5.1.1(v)): from memory, an app that lets users create an account must let them delete it in-app (UNVERIFIED in this pass). A single owner-provisioned account may be treated differently; ask in review notes.
- Payments: in-app purchase rules apply to digital goods sold in-app; our subscription would be B2B and, from memory, may use external payment for business-to-business apps (UNVERIFIED; check 3.1.3 before relying).
- Maintenance: yearly renewal, annual iOS SDK minimum updates (from memory), each iOS release needs a test pass, review wait times of days; a PWA updates by deploy with no review.

## 4. What products in our space do

Search returned little primary evidence; most "reviews" are review-site aggregates. Treat as directional.
- Jobber, Housecall Pro, ServiceTitan, CompanyCam: all have native mobile apps (store pages not fetched; this is common knowledge, UNVERIFIED here). Jobber's mobile app is praised as what crews live in (TechRadar https://www.techradar.com/pro/software-services/jobber-crm-review), with complaints of less functionality than desktop and sync issues (Capterra https://www.capterra.com/p/127994/Jobber/reviews/). Housecall Pro's app is often called its strength (4.7 on Software Advice; vendor and aggregator sources). ServiceTitan: no useful app-review data found; G2 overall 4.5 (374). CompanyCam: strong mobile access score, tiny sample (G2). JobTread: not found.
- Quo (formerly OpenPhone): native iOS app, iOS 15+, Face ID sign-in, calls/texts/contacts, free download with in-app purchase listed (https://apps.apple.com/app/id1241817309). Its docs note Focus/DND can override notification preferences (support.quo.com).
- Podium, Rosie, Smith.ai, Lindy: not found in this pass; I do not know their client form.
- ChatGPT and Claude: native iPhone apps with voice, and ChatGPT added CarPlay (9to5mac links above).
- Hermes: messaging gateway, no app of its own (above).
- Pattern: field-service tools ship native apps (crews, photos, GPS, offline); AI agents aimed at developers or hobbyists use chat apps. A small-business AI receptionist whose owner interface is a PWA, with no app at all, I did not find an example of (absence of evidence).

## 5. Remote access to the owner server, whichever client

Today: localhost-only plus token. Options (all need the server on a machine that is on, or a hosted deployment):
1. Hosted deployment (cloud VM or platform): public HTTPS URL, real TLS cert, works with PWA push and passkeys, works when the Mac sleeps. Needs a login system (passkeys), rate limits, and moving the owner database and tools off the Mac or exposing a controlled channel to the Mac for computer control. Largest security and ops surface; the owner endpoint then sits on the public internet, which tests invariant 1.
2. Tailscale: a private tailnet; `tailscale serve` gives an `https://<name>.ts.net` URL with a Let's Encrypt cert reachable only by the owner's devices (https://tailscale.com/kb/1312/serve; https://docs.openwebui.com/ecosystem/computer/phone-and-remote/tailscale). Plain HTTP on a tailnet IP is not a secure context, so no service worker/push/PWA install (flaviocopes.com source). Funnel is public: avoid. Needs the Tailscale app on the phone (VPN toggle), and the Mac awake. Web Push needs the push service (Apple) to reach the phone, which it does independently of the tailnet; the server's push sends go out to Apple over the internet (my understanding, UNVERIFIED).
3. Cloudflare Tunnel with Cloudflare Access: public hostname, no inbound port, identity gate in front. No source found on how Access interacts with service workers or push; passkey failures behind the Cloudflare proxy are reported (Rocket Loader, force-https; https://meta.discourse.org/t/unable-to-determine-passkey-issues-behind-cloudflare-proxy/316366). Needs testing.
4. Passkey login: WebAuthn works in the iOS home-screen app since 14.5 per firt.dev; the relying-party ID is the hostname, so the hostname must be stable (ts.net name or own domain) and cannot change after enrolment without re-enrolling. Enrolment ceremony run interactively by Bobby fits invariant 12. A recovery path (second passkey, printed code) is needed. Native apps would use the same server-side WebAuthn plus associated domains.
- A phone-line interface needs a public telephony webhook anyway (provider calls our server), so the receptionist side already needs a public endpoint; the owner side could remain private if the owner line is handled by a separate small public relay (design option, not from a source).

## 6. Decision table

Importance for our owner: H high, M medium, L low (my reading of the stated use: in a truck or on site, voice-first, approvals). Rating columns: what the option gives. Y yes, P partial/unreliable, N no.

| Need | Browser/PWA today | Phone/text line | Capacitor wrapper | Native / Expo | Importance |
|---|---|---|---|---|---|
| Reach it from the phone at all | Needs remote access (s5); then Y | Y (public number) | Needs remote access | Needs remote access | H |
| Zero install, works on any phone | P (Add to Home Screen) | Y | N (App Store/TestFlight) | N | M |
| Hands-free voice, screen locked | P (foreground only, bugs) | Y (a phone call) | P (needs background audio plugin) | Y | H |
| Voice in car | P (audio over Bluetooth, no CarPlay UI) | Y (phone audio) | N/P | Y (CarPlay voice-conversational category, entitlement) | H |
| Urgent alert that breaks through silent/Focus | N (no Critical; Focus applies) | Y (a phone ring or SMS) | Y (Time Sensitive; Critical needs entitlement) | Y | H |
| Reliable push for ordinary alerts | P (known subscription loss; installed only) | Y (SMS) | Y (APNs) | Y | H |
| Lock-screen call-style ring from the assistant | N | Y (a real call) | P (needs CallKit plugin/code) | Y (CallKit/PushKit) | M |
| Approvals inbox, briefings, records, call review (screens) | Y | N (text links only) | Y | Y | H |
| Spoken approval | P (in-app voice) | Y but weak identity | P | Y | H |
| Strong login (Face ID/passkey) | Y (WebAuthn) | PIN/OTP + passkey link | Y | Y (plus App Attest) | H |
| Job photos: take and upload | Y (when online) | P (MMS) | Y | Y | M |
| Photos offline with background upload | N (no background sync) | N | P | Y | M (L if sites have signal) |
| Siri, Action button, widgets, Live Activities, Watch | N | N | N/P (extra native code) | Y | L-M |
| Share sheet into our app | N | P (MMS/SMS) | Y with extension code | Y | L |
| Customer-facing site, chat, booking | Y | Y | N (customers will not install) | N | H |
| Update speed and cost | Y (deploy) | Y | P (bundle needs review; remote-URL mode blocked by 4.2 risk) | N (review per release) | M |
| App Store review risk | None | None | 4.2 risk if thin | Low | M |
| Annual cost | none | number + SMS/voice fees | 99 USD/yr + time | 99 USD/yr + more time | M |
| Code shared with React 19 web app | Full | Server only | Most | Logic/API only | M |

## 7. Triggers that would justify native later (facts-based)

- Measured PWA push loss: owner misses alerts despite heartbeat re-subscribe and SMS fallback in real use.
- Owner wants hands-free voice with the screen locked and phone-call mode is unacceptable.
- Apple grants a Critical Alerts entitlement or the owner needs ring-through-silent beyond what phone calls give.
- CarPlay: owner wants an in-dash voice assistant and our category fits the entitlement.
- Photo volume at sites with weak signal makes offline capture necessary.
- Crew rollout: several users, shared devices, device management, per-user push.
- Multiple customers (second company): App Store listing, branding, and in-app consent flows become worth the fee.
- A reviewer finds the hosted-PWA-over-public-internet model (or Tailscale dependency) a worse risk than a native client with App Attest.
- Siri/Action button/widget quick access shows up repeatedly in owner feedback.

## Open items to test on a real device (not found by search)
Mic and Web Audio during screen lock; push reliability over two weeks; Cloudflare Access with a service worker; Capacitor push with bundled build; CarPlay entitlement fit for a private business assistant; unlisted vs Custom App requirements; account deletion and B2B payment rules text; competitor app-store ratings.
