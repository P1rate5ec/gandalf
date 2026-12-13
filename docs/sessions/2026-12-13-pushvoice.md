# 2026-12-13 push alerts and hold-to-talk voice (lane `pushvoice`)

Branch `claude/pushvoice-1797132571`, worktree `/home/claude/wt/pushvoice`. Decision D-158, migration 0024,
limitations FL-200 to FL-209. Not pushed, not merged. Nothing real is sent: push sending and the phone's voice
are off unless Bobby sets them on the computer, and no account, key or token was created.

## Plan (written first)

- Server: migration 0024 (`owner_agent_phone_push_*`: tokens by device, sent messages with their Expo ticket,
  noticed items for dedupe); `src/adapters/push/` (port, fake, Expo push service); `src/owner/push/` (what
  needs the owner, the plain words, dedupe, rate limit, receipts, dead tokens dropped); phone routes
  `/push...` and `/voice...` in `src/owner/phone_api/routes_pushvoice.ts`; unpair drops the token.
- Voice: `POST /voice/hear` (one recording, WAV or M4A, 60 s and 2.5 MB at most) through the existing voice
  port, answering only the words; the phone shows them to confirm or edit before `POST /ask`. No spoken
  approvals on this path. `GET /voice/reply/:task_id` speaks a finished answer.
- Phone: expo-notifications and expo-audio, permission strings, Settings toggles, hold-to-talk on Ask and
  Today, notification taps open the linked screen, mocks and tests.

## Sources read (current docs, 2026-12-13)

- Expo push service: https://docs.expo.dev/push-notifications/sending-notifications (send endpoint, 100 per
  request, `interruptionLevel` `time-sensitive`, tickets, receipts after about 15 minutes, kept 24 hours,
  `DeviceNotRegistered`, optional `Authorization: Bearer` access token with enhanced push security).
- expo-notifications SDK 58: https://docs.expo.dev/versions/latest/sdk/notifications (getExpoPushTokenAsync
  with `projectId` from EAS config, Android channel before the token, no remote push in Expo Go on Android).
- iOS capabilities: https://docs.expo.dev/build-reference/ios-capabilities
  (`com.apple.developer.usernotifications.time-sensitive`, synced by EAS Build from `ios.entitlements`).
- expo-audio SDK 58: https://docs.expo.dev/versions/latest/sdk/audio (useAudioRecorder, record forDuration,
  RecordingOptions, `microphonePermission`, AudioSource headers).

## What was built

- Server (commit 8affb492): migration 0024 (`owner_agent_phone_push_tokens`, `_messages`, `_items`);
  `src/adapters/push/` (port, `FakePushSender`, `ExpoPushSender`); `src/owner/push/` (signals and fixed
  words, `PushNotifier`: dedupe, rate limits, receipts, dead tokens, backoff, test push);
  `src/services/owner/phone_push.ts` (the tables; drizzle stays under src/services);
  `src/owner/phone_api/routes_pushvoice.ts` and `voice_clip.ts` (WAV and M4A length read from the
  file); `src/cli/phone_pushvoice.ts` (PHONE_PUSH, EXPO_ACCESS_TOKEN, PHONE_PUSH_EVERY_MS, PHONE_VOICE,
  problems by name). `revokeDevice` drops the phone's token. The voice port gains `media_type`; the voice
  box refuses M4A unsent, ElevenLabs is told the type. Retention coverage classifies the new columns.
- Mobile (commit e9285d0d): expo-notifications ~58.1.11 and expo-audio ~58.0.12; Settings > Alerts on
  this phone and Voice; `PushRouter` (foreground display, tap routing, token refresh); hold-to-talk on
  Ask and Today; words checked before sending; no spoken approvals; optional reading aloud; app.json
  permission text, plugins and the time-sensitive entitlement (checked with `EXPO_OFFLINE=1 npx expo
  config --type introspect`: NSMicrophoneUsageDescription set, RECORD_AUDIO not blocked, entitlements
  hold time-sensitive and aps-environment); README steps for Bobby.
- Docs: contract section "pushvoice", runbook 5a and new rows in 6, D-158, FL-200 to FL-209.

## Commands and results (2026-12-13, this worktree)

| Command | Exit | Result |
|---|---|---|
| `pnpm lint` | 0 | 1865 files, no fixes |
| `pnpm typecheck` | 0 | |
| `pnpm boundaries` | 0 | import boundaries: ok |
| `pnpm exec vitest run tests/security tests/unit tests/integration/phone_api tests/integration/db tests/integration/cli/w1_schema_gate.test.ts tests/integration/cli/w2_hr2_schema_refusal.test.ts --maxWorkers=1` | 1 | 433 files: 431 passed, 2 failed; 9327 tests: 9324 passed, 1 skipped, 2 failed: BR-9 and BC-9 only (they expect a chmod to bite; this container runs as root) |
| new server tests alone (push 15, voice 9, expo 9, phone formats 2, settings 3, words and clips 5, security 4: 47 tests) | 0 | all passed |
| `cd mobile && npm run typecheck` | 0 | |
| `cd mobile && npx jest --maxWorkers=1` | 0 | 9 suites, 217 tests passed (17 new in `pushvoice.test.tsx`) |

One existing mobile test was renamed, not loosened: "says voice is coming instead of pretending" is now
"a tap on the mic says to hold it while talking": the same press now shows the hold hint. The runtime role
unit test's two lists gained the three new `owner_agent_phone_push_*` tables (statement 9 covers them).

## What is left

- Everything that needs Bobby: the Expo project (`eas init`), Apple Developer Program and APNs key,
  Firebase project and FCM V1 key, Expo access token with enhanced push security, `PHONE_PUSH=expo`, a voice
  choice (`PHONE_VOICE`) and, for ElevenLabs, his key and consent to send recordings there. Then a
  development build on his phone to prove FL-200, FL-201, FL-205, FL-206.
- On merge: check the migration journal order with the other lanes' 0021 to 0023 (FL-209), run
  `pnpm db:migrate` and `pnpm db:grant-runtime` for both roles.
- Not done: an independent review of this lane (invariant 10), `pnpm test:pg` on a real PostgreSQL,
  audio conversion for Android recordings with the voice box (FL-204).
