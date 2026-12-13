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
