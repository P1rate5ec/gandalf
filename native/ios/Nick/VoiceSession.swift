// Modified by gandalf contributors, 2026-11-30 (Apache-2.0 §4(b)); see PROVENANCE.md.
import ActivityKit
import AVFoundation
import CallKit
import Foundation
import Network
import UIKit
import UserNotifications

/// The conversation with the assistant on the Mac (spec D2: HTTPS turns). The phone records one utterance at a
/// time (DeviceAudio, 16 kHz mono WAV), sends it through the VoiceTransport, and plays each reply's WAV; status,
/// replies, approval requests, files and Stop arrive on the transport's one event stream. No full-duplex barge-in:
/// the owner taps the orb to cut in. The audio engine keeps running while voice is on, so iOS keeps the app alive.
///
/// Everything outside the transport and the audio (Live Activity, notifications, iOS audio and network
/// observers) runs only for the app's own session (`system: true`); tests build one without them.
@MainActor
final class VoiceSession: NSObject, ObservableObject, UNUserNotificationCenterDelegate, CXCallObserverDelegate {
    static let shared = VoiceSession(transport: HTTPSTransport(), audio: DeviceAudio(), store: KeychainStore(),
                                     approvals: .shared, inbox: .shared, system: true)

    @Published private(set) var state: MicState = .idle { didSet { if state != oldValue { AppLog.record("mic \(state)") } } }
    @Published private(set) var lastError: String? {
        didSet { if let lastError { lastFailure = "\(Self.clock.string(from: Date())) \(lastError)"; AppLog.record("error: \(lastError)") } }
    }
    /// Sticky copy of the last error for the footer (lastError clears on success).
    @Published private(set) var lastFailure: String?
    private static let clock: DateFormatter = { let f = DateFormatter(); f.dateFormat = "HH:mm"; return f }()
    nonisolated private static let disconnectedID = "voice-disconnected"
    @Published private(set) var lastUpload: String?
    /// "Talk over other apps" (persisted, default on). Off = replies wait while other audio plays.
    @Published var talkOver: Bool = UserDefaults.standard.object(forKey: AudioMix.talkOverKey) as? Bool ?? true {
        didSet { UserDefaults.standard.set(talkOver, forKey: AudioMix.talkOverKey) }
    }

    /// O-0078: replies wait on the phone until Resume ("stop talking until I'm done").
    @Published private(set) var speechPaused = false
    /// Settings (persisted, default on): Lock Screen buttons, and the mic status in the Dynamic Island.
    @Published var showLockControls: Bool = UserDefaults.standard.object(forKey: "showLockControls") as? Bool ?? true {
        didSet { UserDefaults.standard.set(showLockControls, forKey: "showLockControls"); refreshActivity() }
    }
    @Published var showStatus: Bool = UserDefaults.standard.object(forKey: "showStatus") as? Bool ?? true {
        didSet { UserDefaults.standard.set(showStatus, forKey: "showStatus"); refreshActivity() }
    }

    /// O-0108 status cues (label, orb, sound, haptic, Lock Screen) for the conversation.
    @Published private(set) var cues = CueMachine()
    /// Settings › Status sounds (persisted, default on).
    @Published var statusSounds: Bool = UserDefaults.standard.object(forKey: "statusSounds") as? Bool ?? true {
        didSet { UserDefaults.standard.set(statusSounds, forKey: "statusSounds") }
    }
    /// Loudness for the orb; written by DeviceAudio.
    nonisolated static let meter = LevelMeter()
    private let cuePlayer = CuePlayer()
    private var cueTicker: Task<Void, Never>?

    private let transport: VoiceTransport
    private let audio: VoiceAudio
    private let store: SecretStore
    private let approvals: ApprovalCenter
    /// Where files the Mac sends are kept (nil in tests that don't look).
    private let inbox: ShowInbox?
    private let system: Bool

    private let mute = MuteController()
    private var activity: Activity<ListeningAttributes>?
    private var eventsTask: Task<Void, Never>?
    private var reconnectTask: Task<Void, Never>?
    private var audioRecovery = AudioRecovery()
    /// O-0151: our own setInputMuted calls, so their late echoes are not followed (the mute ping-pong).
    private var echo = MuteEcho()
    private let callObserver = CXCallObserver()
    /// Restarting audio after a call: the status line says reconnecting meanwhile.
    @Published private(set) var recovering = false
    var shownRoom: RoomLink { recovering ? .down : roomState }

    /// The paired computer (Keychain), set by PairView.
    @Published private(set) var pairing: Pairing?
    /// The server's event stream, for the status line.
    @Published private(set) var roomState: RoomLink = .down { didSet { if roomState != oldValue { AppLog.record("link \(roomState)") } } }
    /// The words of the last reply.
    @Published private(set) var lastReply: String?
    /// What the server heard in the last utterance (`/phone/hear`), shown above the reply.
    @Published private(set) var lastHeard: String?
    /// The turn the server last spoke about (its `status` events carry it).
    @Published private(set) var turnID: String?
    @Published private(set) var link: LinkStatus = .ok { didSet { if link != oldValue { AppLog.record("link \(link)") } } }
    /// Stop was pressed (here or at the Mac): everything is halted until a signed resume.
    @Published private(set) var agentStopped = false

    /// Reply WAVs waiting their turn. `speechEpoch` moves on every drop, so audio fetched before a Stop never plays.
    private var speechQueue: [Data] = []
    private var speechEpoch = 0
    /// Review M2: reply speech still downloading, in arrival order. Each download runs beside the event stream, so a
    /// slow or hung `GET /phone/speech` never holds up a later event (a Stop, an approval, a status).
    private var downloads: [Task<Data?, Never>] = []
    /// Moves finished downloads, in arrival order, onto `speechQueue`.
    private var drainTask: Task<Void, Never>?
    private var playTask: Task<Void, Never>?
    private var playing: Data?
    var queuedSpeech: Int { speechQueue.count }

    private let pathMonitor = NWPathMonitor()
    /// On Wi-Fi or Ethernet, i.e. could be on the same LAN as the computer.
    private var onLocalLink = true

    /// The orb: the conversation's cue, or Stopped while everything is halted.
    var orb: OrbMode { agentStopped ? .stopped : cues.orb }

    init(transport: VoiceTransport, audio: VoiceAudio, store: SecretStore, approvals: ApprovalCenter,
         inbox: ShowInbox? = nil, system: Bool = false) {
        self.transport = transport
        self.audio = audio
        self.store = store
        self.approvals = approvals
        self.inbox = inbox
        self.system = system
        super.init()
        pairing = store.load()
        if let p = pairing { transport.setCredentials(base: p.baseURL, secret: p.secret) }  // Stop works with voice off
        link = initialLink(store)
        audio.onUtterance = { [weak self] wav in Task { await self?.sendUtterance(wav) } }
        approvals.decide = { [weak self] d in
            guard let self else { return }
            do {
                try await transport.decide(approvalID: d.approvalID, approve: d.approve, keyID: d.keyID,
                                           signature: d.signature)
            } catch {
                await lostIfUnauthorized(error)
                throw error
            }
        }
        approvals.postKey = { [weak self] signer in await self?.registerKey(signer) }
        guard system else { return }

        pathMonitor.pathUpdateHandler = { path in
            let local = path.status == .satisfied
                && (path.usesInterfaceType(.wifi) || path.usesInterfaceType(.wiredEthernet))
            Task { @MainActor in VoiceSession.shared.onLocalLink = local }
        }
        pathMonitor.start(queue: DispatchQueue(label: "path"))

        // O-0076: a phone call (or Siri, an alarm) kills the audio; recover on whichever signal comes.
        Self.observe(AVAudioSession.interruptionNotification) { note in
            let type = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            return type == AVAudioSession.InterruptionType.began.rawValue ? .interruptionBegan : .interruptionEnded
        }
        Self.observe(AVAudioSession.routeChangeNotification) { _ in .routeChanged }
        Self.observe(AVAudioSession.mediaServicesWereResetNotification) { _ in .mediaServicesReset }
        Self.observe(UIApplication.willEnterForegroundNotification) { _ in .foreground }
        callObserver.setDelegate(self, queue: .main)

        // O-0118 AirPods press-to-mute (iOS 17+). Observing this notification opts the app in; iOS then mutes the
        // uplink and plays its own tone on a stem press, and tells us so we follow (state, cue, Live Activity).
        _ = NotificationCenter.default.addObserver(forName: AVAudioApplication.inputMuteStateChangeNotification,
                                                   object: nil, queue: .main) { note in
            guard let muted = note.userInfo?[AVAudioApplication.muteStateKey] as? Bool else { return }
            Task { @MainActor in await VoiceSession.shared.systemMute(muted) }
        }

        UNUserNotificationCenter.current().delegate = self
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }

        // A relaunch starts idle; drop any activity left over from a killed process.
        endActivities(except: nil)
    }

    // MARK: - Action Button, the orb

    func toggle() async {
        let previous = state
        state = mute.toggle()
        lastError = nil

        if previous == .idle {
            guard pairing != nil else { mute.state = .idle; state = .idle; link = .needsPairing; return }
            cue(.started)
            startActivity()
            do { try await connect() } catch {
                await failed(error)
                scheduleReconnect()
            }
            return
        }

        await applyMute()
    }

    /// O-0118 Siri: start voice or unmute, never mute.
    func start() async {
        if startNeedsToggle(state) { await toggle() }
    }

    /// Idle: start. While it talks: cut in (drop its speech, listen). While listening: that's the end of what he said.
    func tapOrb() async {
        if state == .idle { return await toggle() }
        if playing != nil || !speechQueue.isEmpty {
            dropSpeech()
            return
        }
        if state == .listening { audio.endUtterance() }
    }

    /// O-0118 AirPods stem press (iOS already muted the uplink and played its tone).
    private func systemMute(_ muted: Bool) async {
        if echo.isEcho(muted) {  // O-0151: our own set coming back late: following it flipped the state
            AppLog.record("system mute \(muted): ignored, our own echo")
            return
        }
        if recovering {  // O-0151: the engine is restarting/failed: this mute change isn't his
            AppLog.record("system mute \(muted): ignored during audio recovery")
            return
        }
        guard let next = followSystemMute(muted, state: state, recovering: recovering) else { return }
        mute.state = next
        state = next
        await applyMute()
    }

    private func applyMute() async {
        cue(.muted(state == .muted))
        updateActivity()
        AppLog.record("mic -> \(state)")
        setSystemMute(state == .muted)  // keep iOS's app-level mute in step, so the next stem press goes the right way
        audio.setListening(state == .listening && playing == nil)
    }

    /// O-0151: only when it changes (no tone, no echo); remembered so its echo is ignored.
    private func setSystemMute(_ muted: Bool) {
        guard system, AVAudioApplication.shared.isInputMuted != muted else { return }
        echo.didSet(muted)
        try? AVAudioApplication.shared.setInputMuted(muted)
    }

    // MARK: - Connection

    /// Connect with the device secret, then listen: the mic opens only once the server answered.
    private func connect() async throws {
        guard let p = pairing else { throw PairingError.unauthorized }
        try await transport.connect(base: p.baseURL, secret: p.secret)
        let stream = transport.events()
        eventsTask?.cancel()
        eventsTask = Task { [weak self] in await self?.read(stream) }
        try audio.start()
        setSystemMute(state == .muted)
        audio.setListening(state == .listening)
        link = .ok
        roomState = .up
        cue(.room(.up))
        await approvals.connected()
        if system {
            UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [Self.disconnectedID])
        }
    }

    /// One event stream per connection; when it ends while voice is on, reconnect.
    private func read(_ stream: AsyncThrowingStream<PhoneEvent, Error>) async {
        var dropped: Error?
        do {
            for try await event in stream { handle(event) }  // never waits on the network (review M2)
        } catch {
            dropped = error
        }
        guard !Task.isCancelled, state != .idle else { return }
        if let dropped, forgetIfUnauthorized(dropped, store: store) { return await lostPairing() }
        roomState = .down
        cue(.room(.down))
        notifyDisconnected()
        scheduleReconnect()
    }

    func handle(_ event: PhoneEvent) {
        switch event {
        case let .status(turn, s, label):
            turnID = turn
            cue(.relay(RelayStatus(state: s, label: label)))
        case let .reply(turnID, text):
            lastReply = text
            cue(.replyText)  // its speech follows
            queueSpeech(turnID)
        case let .approval(request):
            approvals.show(request)
        case let .file(id, name):
            Task { await saveFile(id: id, name: name) }  // fetched beside the stream, never in its way
        case .stopped:
            agentStopped = true
            dropSpeech()
            updateActivity()
        case .resumed:
            agentStopped = false
            updateActivity()
        case let .link(up):
            roomState = up ? .up : .down
            cue(.room(up ? .up : .down))
        }
    }

    /// `GET /phone/files/:id` into the inbox (ShowInbox), under a name built from the id.
    private func saveFile(id: String, name: String) async {
        guard let inbox else { return AppLog.record("file offered: \(id)") }
        do {
            let data = try await transport.fetchFile(id: id)
            let local = inboxFileName(id: id, name: name)
            try data.write(to: inbox.dir.appendingPathComponent(local), options: .atomic)
            inbox.add(id: local, caption: name)
        } catch {
            AppLog.record("file \(id) not fetched: \(errorCodes(error))")
        }
    }

    /// Turn a connect error into words. A 401 forgets the pairing and goes idle: no retry storm.
    private func failed(_ error: Error) async {
        if forgetIfUnauthorized(error, store: store) { return await lostPairing() }
        let mode = pairing?.mode ?? .tailscale
        var denied = false
        if mode == .lan, onLocalLink, let url = pairing?.baseURL,
           classifyFailure(error, mode: mode, onLocalLink: true, localNetworkDenied: false) == .pcNotAnswering {
            denied = await Self.localNetworkDenied(url)
        }
        let name = pairing?.pcName ?? "your computer"
        guard let status = classifyFailure(error, mode: mode, onLocalLink: onLocalLink, localNetworkDenied: denied) else {
            lastError = plainMessage(error, pcName: name)
            lastFailure = (lastFailure ?? "") + " \(errorCodes(error))" // codes stay in the footer only
            return
        }
        link = status
        lastError = status.message(pcName: name)
    }

    /// The computer no longer knows this phone: forgotten here too (by forgetIfUnauthorized), back to pairing.
    /// Its approval cards go too (iOS review 2 m2); goIdle drops its speech.
    private func lostPairing() async {
        await goIdle()
        approvals.clearAll()
        transport.setCredentials(base: nil, secret: nil)
        pairing = store.load()
        link = .needsPairing
        lastError = LinkStatus.needsPairing.message(pcName: "your computer")
    }

    /// iOS review 2 n2: a 401 from any call (decide, say, hear, key, stop) means what it means on the stream: the
    /// computer no longer knows this phone. true when it was one (the pairing is then forgotten).
    @discardableResult
    private func lostIfUnauthorized(_ error: Error) async -> Bool {
        guard forgetIfUnauthorized(error, store: store) else { return false }
        await lostPairing()
        return true
    }

    /// iOS has no "is Local Network allowed?" call; a denied app's connection reports it as the path's reason.
    /// ponytail: polls a throwaway TCP connection for 2 s.
    private nonisolated static func localNetworkDenied(_ url: URL) async -> Bool {
        guard let host = url.host, let port = NWEndpoint.Port(rawValue: UInt16(exactly: url.port ?? 443) ?? 0) else { return false }
        let c = NWConnection(host: NWEndpoint.Host(host), port: port, using: .tcp)
        c.start(queue: DispatchQueue(label: "lan-probe"))
        defer { c.cancel() }
        for _ in 0 ..< 20 {
            if c.currentPath?.unsatisfiedReason == .localNetworkDenied { return true }
            if case .ready = c.state { return false }
            try? await Task.sleep(for: .milliseconds(100))
        }
        return false
    }

    private func goIdle() async {
        reconnectTask?.cancel()
        reconnectTask = nil
        eventsTask?.cancel()
        eventsTask = nil
        mute.state = .idle
        state = .idle
        cueTicker?.cancel()
        cueTicker = nil
        cue(.stopped)
        dropSpeech()
        speechPaused = false
        roomState = .down
        setSystemMute(false)
        audio.stop()
        endActivities(except: nil)
        activity = nil
    }

    private func scheduleReconnect(immediate: Bool = false) {
        guard reconnectTask == nil, state != .idle else { return }
        reconnectTask = Task {
            var attempt = 0
            while state != .idle, !Task.isCancelled {
                try? await Task.sleep(for: .seconds(reconnectDelay(attempt: attempt, immediate: immediate)))
                guard !Task.isCancelled else { break }
                do {
                    try await connect()
                    if !Task.isCancelled { lastError = nil }  // a 401 on the key went idle meanwhile: keep its words
                    break
                } catch {
                    await failed(error)
                    attempt += 1
                }
            }
            if !Task.isCancelled { reconnectTask = nil } // a cancelled loop was replaced; don't clear the new one
        }
    }

    /// He tapped "Voice disconnected": drop the backoff wait and try now.
    private func reconnectNow() {
        guard state != .idle, roomState != .up else { return }
        reconnectTask?.cancel()
        reconnectTask = nil
        scheduleReconnect(immediate: true)
    }

    // MARK: - Turns

    /// One finished utterance. A failed upload sends nothing on: the turn is dropped and he is asked again.
    func sendUtterance(_ wav: Data) async {
        guard state == .listening else { return }
        do {
            let heard = try await transport.sendUtterance(wav: wav)
            if isStopPhrase(heard.text) { await sendControl(.stop) }  // plan Task 10: before anything else
            lastHeard = heard.text
            turnID = heard.turnID
        } catch {
            AppLog.record("utterance not sent: \(errorCodes(error))")
            if await lostIfUnauthorized(error) { return }
            cue(.relay(RelayStatus(state: "didnt_catch")))
        }
    }

    /// Typed text (links, names, a quick note).
    func sendText(_ text: String) async -> Bool {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return false }
        guard state != .idle else { lastUpload = "Start voice first"; return false }
        lastUpload = "Sending…"
        do {
            _ = try await transport.sendText(text)
            lastUpload = "Sent"
            return true
        } catch {
            lastUpload = await lostIfUnauthorized(error) ? nil : "Not sent. Try again."
            return false
        }
    }

    // MARK: - Speech (replies)

    /// Starts the reply's download now and returns: the stream reads on. Plays in arrival order (drainSpeech).
    private func queueSpeech(_ turnID: String) {
        guard !agentStopped else { return }
        let transport = transport
        downloads.append(Task {
            do {
                return try await transport.fetchSpeech(turnID: turnID)
            } catch {
                AppLog.record("speech \(turnID) not fetched: \(errorCodes(error))")
                return nil
            }
        })
        guard drainTask == nil else { return }
        let epoch = speechEpoch
        drainTask = Task { [weak self] in await self?.drainSpeech(epoch) }
    }

    /// Waits on each download in arrival order and queues its WAV. A Stop or a cut-in moves the epoch: this drain
    /// then ends without queueing anything, even when its download comes back later.
    private func drainSpeech(_ epoch: Int) async {
        while epoch == speechEpoch, !downloads.isEmpty {
            let next = downloads.removeFirst()
            let wav = await next.value
            guard epoch == speechEpoch, !Task.isCancelled else { return }  // dropped meanwhile: a newer drain owns the rest
            guard let wav, !agentStopped else { continue }
            speechQueue.append(wav)
            pumpSpeech()
        }
        if epoch == speechEpoch { drainTask = nil }
    }

    /// Plays the queue one reply at a time; the mic is closed meanwhile (half duplex).
    private func pumpSpeech() {
        guard playTask == nil, !speechPaused, !speechQueue.isEmpty else { return }
        playTask = Task { [weak self] in
            guard let self else { return }
            while !speechPaused, !speechQueue.isEmpty {
                if AudioMix.shouldHold(talkOver: talkOver, otherAudioPlaying: audio.otherAudioPlaying) {
                    try? await Task.sleep(for: .seconds(1))
                    continue
                }
                let next = speechQueue.removeFirst()
                playing = next
                audio.setListening(false)
                cue(.agentSpeaking(true))
                await audio.play(next)
                playing = nil
                cue(.agentSpeaking(false))
            }
            playTask = nil
            audio.setListening(state == .listening)
        }
    }

    /// Stop, a cut-in, or going idle: nothing queued, or still downloading, before this plays.
    private func dropSpeech() {
        speechEpoch += 1
        downloads.forEach { $0.cancel() }
        downloads.removeAll()
        drainTask?.cancel()
        drainTask = nil
        speechQueue.removeAll()
        audio.stopPlayback()
    }

    // MARK: - Approvals: decisions go out through the transport (ApprovalCenter.decide, set in init)

    /// `POST /phone/key` for ApprovalCenter: the HTTP status, or nil when the Mac didn't answer.
    private func registerKey(_ signer: ApprovalSigner) async -> Int? {
        do {
            try await transport.registerKey(PhoneKey(keyID: signer.keyID, pub: signer.publicKeyX963))
            return 200
        } catch let PairingError.refused(status, _) {
            return status
        } catch let PairingError.http(status) {
            return status
        } catch {
            if await lostIfUnauthorized(error) { return 401 }
            return nil
        }
    }

    // MARK: - Stop / Resume

    /// Plan Task 10: Stop is on screen whenever a computer is paired and nothing is stopped yet. The phone can't see
    /// a task start while voice is off, so it is never hidden while one could run.
    var showsStop: Bool { pairing != nil && !agentStopped }

    /// Stop goes straight to the server (`POST /phone/stop`; it halts everything there, Mac control included). It
    /// needs only the stored pairing: it works with voice off and with the event stream down.
    func sendControl(_ cmd: ControlCommand) async {
        switch cmd {
        case .stop:
            let name = pairing?.pcName ?? "your computer"
            do {
                try await transport.stop()
                agentStopped = true
                dropSpeech()
                updateActivity()
                AppLog.record("stop sent")
            } catch {
                AppLog.record("stop not sent: \(errorCodes(error))")
                await lostIfUnauthorized(error)  // iOS review 2 n2: a 401 here too forgets the pairing
                lastError = "Stop didn't reach \(name). Press Stop at the Mac."
            }
        case .resume:
            // Resume needs a Face ID signature over the resume request (spec D6, plan Task 10).
            lastError = "Resume from the Mac for now."
        }
    }

    // MARK: - Pause speaking (O-0078)

    /// Lock Screen / Shortcut / Control Center / app button: replies wait until Resume.
    func togglePause() async {
        speechPaused.toggle()
        updateActivity()
        if speechPaused, let current = playing {
            speechQueue.insert(current, at: 0)  // heard again from the start after Resume
            audio.stopPlayback()
        } else {
            pumpSpeech()
        }
    }

    // MARK: - Pairing (PairView, Settings)

    // Store for the pairing (Task 15): base URL + secret live in the Keychain, set by PairView.

    /// Scanned, pasted, or tapped link -> `POST /phone/pair` -> Keychain. Returns an error message, nil on success.
    func pair(link raw: String) async -> String? {
        guard let q = parsePairURL(raw) else {
            return "That isn't a pairing link for your Mac. At the Mac, run \(pairCommand) and scan the code it shows."
        }
        let key = approvals.keyForPairing()  // a new key only if Face ID changed since the last one
        do {
            let p = try await transport.pair(q, deviceName: UIDevice.current.name, key: key)
            if state != .idle { await goIdle() } // a new pairing: drop the conversation with the old one
            dropSpeech()
            approvals.clearAll()  // iOS review 2 m2: nothing the old computer asked is signed for the new one
            try store.save(p)
            pairing = store.load()
            transport.setCredentials(base: p.baseURL, secret: p.secret)
            link = .ok
            lastError = nil
            return nil
        } catch let PairingError.refused(_, code) {
            return pairRefusal(code, pcName: q.pcName)
        } catch {
            let status = classifyFailure(error, mode: q.mode, onLocalLink: onLocalLink, localNetworkDenied: false)
            return status?.message(pcName: q.pcName) ?? plainMessage(error, pcName: q.pcName) + " \(errorCodes(error))"
        }
    }

    /// Forgets the paired computer on this phone (the Mac removes the phone on its side).
    func forget() async {
        await goIdle()
        approvals.clearAll()
        store.clear()
        transport.setCredentials(base: nil, secret: nil)
        pairing = nil
        lastReply = nil
        link = initialLink(store)
    }

    /// What the owner types at the Mac to show a pairing code (spec D4: only he starts pairing).
    var pairCommand: String { "pnpm owner:pair" }

    // MARK: - Status cues (O-0108)

    /// The big title and the line under it; Stopped wins over the conversation's cue.
    func statusText(now: Date) -> (title: String, detail: String?) {
        if agentStopped { return ("Stopped", "Everything is halted until you resume.") }
        return cues.text(pcName: pairing?.pcName ?? "your computer", now: now)
    }

    /// One place every cue event goes through: state, sound, Lock Screen.
    private func cue(_ event: CueEvent) {
        let before = cues.cue
        if let sound = cues.handle(event, at: Date()), statusSounds, system { cuePlayer.play(sound) }
        if cues.cue != before { updateActivity() }
        if event == .started, cueTicker == nil {
            cueTicker = Task { [weak self] in
                while !Task.isCancelled {
                    try? await Task.sleep(for: .milliseconds(500))
                    guard !Task.isCancelled, let self else { return }
                    self.cue(.tick)
                }
            }
        }
    }

    private func notifyDisconnected() {
        guard system else { return }
        lastError = "Lost the connection to \(pairing?.pcName ?? "your computer"). Trying again…"
        let content = UNMutableNotificationContent()
        content.title = "Voice disconnected - tap to reconnect"
        content.sound = .default
        UNUserNotificationCenter.current().add(
            UNNotificationRequest(identifier: Self.disconnectedID, content: content, trigger: nil))
    }

    /// O-0137: not the `async` variant. Its Swift thunk calls UIKit's completion handler on a background thread
    /// after the body returns, UIKit asserts "main thread only" and the app aborts (3/3 upstream crash reports,
    /// builds 14-15: tapping a notification). Completion handler, called on the main thread, after the work.
    nonisolated func userNotificationCenter(
        _: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let reconnect = Self.reconnectsOnTap(response.notification.request.identifier)
        DispatchQueue.main.async {
            if reconnect { MainActor.assumeIsolated { VoiceSession.shared.reconnectNow() } }
            completionHandler()
        }
    }

    nonisolated static func reconnectsOnTap(_ id: String) -> Bool { id == disconnectedID }

    /// Ping also while the app is open.
    /// O-0137: completion-handler variant here too (same background-thread thunk as didReceive).
    nonisolated func userNotificationCenter(
        _: UNUserNotificationCenter, willPresent _: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .sound, .list])
    }

    // MARK: - Interruptions (call, Siri, alarm) - O-0076

    private static func observe(_ name: Notification.Name, _ event: @escaping (Notification) -> AudioEvent?) {
        _ = NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { note in
            guard let e = event(note) else { return }
            Task { @MainActor in await VoiceSession.shared.audioEvent(e) }
        }
    }

    /// CallKit sees the call end even when iOS sends no interruption .ended.
    nonisolated func callObserver(_: CXCallObserver, callChanged call: CXCall) {
        guard call.hasEnded else { return }
        Task { @MainActor in await VoiceSession.shared.audioEvent(.callEnded) }
    }

    private func audioEvent(_ event: AudioEvent) async {
        switch audioRecovery.handle(event, mic: state, room: roomState) {
        case .none: return
        case .restartAudio:
            if !(await restartAudio()) { audioRecovery.interrupted = true } // the call still holds the audio: retry on the next signal
        case .reconnect:
            _ = await restartAudio()
            reconnectNow()
        }
    }

    private func restartAudio() async -> Bool {
        recovering = true
        defer { recovering = false }
        let ok = await audio.restart()
        if ok {
            audio.setListening(state == .listening && playing == nil)
            setSystemMute(state == .muted)  // iOS may have muted the input during the failure: back to OUR state
        }
        return ok
    }

    // MARK: - Live Activity

    /// Debug footer: which build is installed and how many of our activities iOS holds.
    /// ponytail: not @Published; refreshes whenever the view re-renders (any state change).
    var diagnostics: String {
        Self.diagnosticsLine(
            build: Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?",
            states: Activity<ListeningAttributes>.activities.map { "\($0.activityState)" },
            lastFailure: lastFailure)
    }

    nonisolated static func diagnosticsLine(build: String, states: [String], lastFailure: String? = nil) -> String {
        "build \(build) · activities \(states.count)"
            + (states.isEmpty ? "" : " (\(states.joined(separator: ", ")))")
            + (lastFailure.map { " · last error \($0)" } ?? "")
    }

    private var content: ActivityContent<ListeningAttributes.ContentState> {
        .init(state: .init(muted: state == .muted, paused: speechPaused,
                           controls: showLockControls, status: showStatus,
                           title: agentStopped ? "Stopped" : cues.lockTitle, since: cues.timerStart, orb: orb,
                           pcName: pairing?.pcName ?? ""), staleDate: nil)
    }

    /// One activity max: every start ends all others first (old builds, killed processes, dismissed ones).
    private func startActivity() {
        guard system else { return }
        guard ActivityAuthorizationInfo().areActivitiesEnabled,
              activityWanted(controls: showLockControls, status: showStatus) else { return endActivities(except: nil) }
        if let activity, activity.activityState == .active { return endActivities(except: activity.id) }
        activity = nil
        endActivities(except: nil)
        activity = try? Activity.request(attributes: ListeningAttributes(), content: content)
    }

    private func endActivities(except keep: String?) {
        guard system else { return }
        for old in Activity<ListeningAttributes>.activities where old.id != keep {
            Task { await old.end(nil, dismissalPolicy: .immediate) }
        }
    }

    /// A Settings toggle changed: show, redraw or drop the activity (only while voice is on).
    private func refreshActivity() {
        guard system, state != .idle else { return }
        if activityWanted(controls: showLockControls, status: showStatus) { updateActivity() } else {
            endActivities(except: nil)
            activity = nil
        }
    }

    private func updateActivity() {
        guard system, state != .idle else { return }
        guard let activity, activity.activityState == .active else { return startActivity() }
        let content = content
        Task { await activity.update(content) }
    }
}

// MARK: - Pairing, link status, control (pure; tested in LinkStatusTests and AppPairingTests)

/// What the main screen tells the user when voice can't connect.
enum LinkStatus: Equatable {
    case ok, needsPairing, offHomeNetwork, pcNotAnswering, localNetworkDenied, tailscaleUnreachable

    func message(pcName: String) -> String {
        switch self {
        case .ok: ""
        case .needsPairing: "This phone isn't paired with \(pcName) any more. Pair it again from Settings."
        case .offHomeNetwork: "This phone isn't on Wi-Fi. Join the same network as \(pcName) to talk to it."
        case .pcNotAnswering:
            "\(pcName) isn't answering. Check it's on and running, and on this Wi-Fi. If its address changed, scan the code again."
        case .localNetworkDenied: "Local Network access is off. Turn it on in Settings › Privacy & Security › Local Network."
        case .tailscaleUnreachable:
            "Can't reach \(pcName). Open the Tailscale app on this phone, turn it on, and sign in with the same account as \(pcName)."
        }
    }
}

func initialLink(_ store: SecretStore) -> LinkStatus { store.load() == nil ? .needsPairing : .ok }

/// A 401 from the computer means the pairing is revoked or stale: forget it so the app shows the pair screen and
/// stops retrying. true when it was one.
func forgetIfUnauthorized(_ error: Error, store: SecretStore) -> Bool {
    guard error as? PairingError == .unauthorized else { return false }
    store.clear()
    return true
}

/// nil = nothing specific to say (show the raw error). LAN reachability errors are split into
/// "you're not on Wi-Fi/Ethernet", "iOS blocked Local Network", and "the computer isn't answering".
func classifyFailure(_ error: Error, mode: NetMode, onLocalLink: Bool, localNetworkDenied: Bool) -> LinkStatus? {
    if error as? PairingError == .unauthorized { return .needsPairing }
    let unreachable: [URLError.Code] = [.cannotConnectToHost, .timedOut, .networkConnectionLost,
                                        .notConnectedToInternet, .cannotFindHost]
    guard let code = (error as? URLError)?.code, unreachable.contains(code) else { return nil }
    if mode == .tailscale { return .tailscaleUnreachable }
    if !onLocalLink { return .offHomeNetwork }
    return localNetworkDenied ? .localNetworkDenied : .pcNotAnswering
}

/// The phone's Stop and Resume buttons.
enum ControlCommand: String { case stop, resume }

/// O-0138 S5: a link tapped outside the app (a web page, a message) must not silently pair.
/// The confirm text names the computer and where it is, or nil if it isn't a pairing link.
func pairLinkConfirmation(_ raw: String) -> String? {
    guard let q = parsePairURL(raw) else { return nil }
    return "Pair with \"\(q.pcName)\" at \(q.baseURL.host ?? "?")? Only say yes if you are setting up your own "
        + "computer right now and it shows this name. Your next conversations will go to it."
}

/// Words for a `/phone/pair` refusal (`docs/phone/contract.md`, Error codes).
func pairRefusal(_ code: String, pcName: String) -> String {
    switch code {
    case "bad_code", "expired", "used":
        return "That code was already used or has expired. At \(pcName), run the pairing command again and scan the new code."
    case "already_paired": return "\(pcName) already has a phone paired. Remove it at \(pcName) first, then pair again."
    case "bad_key": return "\(pcName) didn't accept this phone's Face ID key. Check Face ID is set up, then pair again."
    case "rate_limited": return "Too many tries. Wait a minute, then scan again."
    default: return "\(pcName) said no (\(code)). Try pairing again."
    }
}

/// Plain words for errors classifyFailure has nothing specific for. Codes go to the footer, not here.
func plainMessage(_ error: Error, pcName: String) -> String {
    if case let PairingError.refused(status, _) = error {
        return status >= 500 ? "\(pcName) had a problem. Restart \(appName) on it and try again."
            : "\(pcName) said no (error \(status)). Try pairing again."
    }
    if case let PairingError.http(status) = error {
        return status >= 500 ? "\(pcName) had a problem. Restart \(appName) on it and try again."
            : "\(pcName) said no (error \(status)). Try pairing again."
    }
    let fallback = "Something went wrong talking to \(pcName). Try again."
    guard let code = (error as? URLError)?.code else { return fallback }
    switch code {
    case .cancelled, .secureConnectionFailed, .serverCertificateUntrusted, .serverCertificateHasBadDate:
        return "\(pcName) didn't prove it's the computer you paired with. If you reinstalled \(appName) there, pair again."
    case .notConnectedToInternet: return "This phone is offline. Connect to Wi-Fi or mobile data."
    case .timedOut, .cannotConnectToHost, .cannotFindHost, .networkConnectionLost:
        return "Can't reach \(pcName). Check it's on and \(appName) is running."
    default: return fallback
    }
}

/// The link to the server's event stream, boiled down for the status line and the cues.
enum RoomLink: Equatable { case down, connecting, up }

/// Display name from the build (APP_NAME); keeps the product name out of the code.
let appName = Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? "the app"
/// The pairing link scheme (Info.plist AppSlug); first word of the display name if the build didn't set it.
let appSlug = slug(appName, plist: Bundle.main.object(forInfoDictionaryKey: "AppSlug") as? String)
func slug(_ name: String, plist: String?) -> String {
    if let plist, !plist.isEmpty, !plist.hasPrefix("$(") { return plist }
    return name.split(separator: " ").first.map { $0.lowercased() } ?? name.lowercased()
}
