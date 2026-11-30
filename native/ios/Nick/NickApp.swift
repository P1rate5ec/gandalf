import PhotosUI
import QuickLook
import UniformTypeIdentifiers
import SwiftUI

@main
struct NickApp: App {
    var body: some Scene {
        WindowGroup {
            RootView(session: .shared)
                .tint(Pebble.accent)
                .font(Pebble.body())
        }
    }
}

/// No computer paired (first run, last one removed, or a 401) = onboarding; otherwise the talk screen.
struct RootView: View {
    @ObservedObject var session: VoiceSession
    @ObservedObject var approvals = ApprovalCenter.shared

    var body: some View {
        Group {
            if session.pairing == nil { PairView(session: session) } else { ContentView(session: session) }
        }
        // O-0139: the computer is asking (payment, risky action, computer control). Oldest first.
        .sheet(item: Binding(get: { approvals.cards.first }, set: { _ in })) { ApprovalSheet(center: approvals, card: $0) }
    }
}

/// O-0108 Pebble main screen: the orb and what it is doing, the last reply, round controls, a compose bar.
/// Daily use is still the Action Button; this screen shows the same state the Lock Screen bar does.
struct ContentView: View {
    @ObservedObject var session: VoiceSession
    @ObservedObject var inbox = ShowInbox.shared
    @State private var preview: URL?
    @State private var caption = ""
    @State private var pick: PhotosPickerItem?
    @State private var importing = false
    @State private var pickingPhoto = false  // the picker is presented from outside the Menu (inside it never opens)
    @State private var settings = false
    @State private var inboxOpen = false
    @State private var linkError: String?
    @State private var pendingLink: String?
    @FocusState private var captionFocused: Bool  // the keyboard can always be closed

    private var pcName: String { session.pairing?.pcName ?? "your computer" }

    /// Return / Send: send the text, or just close the keyboard when there's nothing to send.
    private func submitCaption() {
        guard !caption.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { captionFocused = false; return }
        Task {
            if await session.sendText(caption) { caption = "" }
            captionFocused = false
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            topBar
            Spacer(minLength: 8)
            status
            Spacer(minLength: 8)
            if let error = linkError ?? session.lastError {
                ErrorNote(text: error, link: session.link).padding(.horizontal, 16).padding(.bottom, 8)
            }
            controls.padding(.bottom, 16)
            compose
        }
        .foregroundStyle(Pebble.ink)
        .background(Pebble.bg.ignoresSafeArea().onTapGesture { captionFocused = false })  // tap outside closes it
        .toolbar {  // a Done button above the keyboard
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button("Done") { captionFocused = false }
            }
        }
        .sensoryFeedback(trigger: session.cues.cue) { _, _ in
            switch session.cues.haptic {
            case .firm: .impact(weight: .heavy)
            case .light: .impact(weight: .light)
            case .warning: .warning
            case nil: nil
            }
        }
        .sheet(isPresented: $settings) { SettingsView(session: session) }
        .sheet(isPresented: $inboxOpen) { inboxList }
        .photosPicker(isPresented: $pickingPhoto, selection: $pick, matching: .any(of: [.images, .videos]))
        .fileImporter(isPresented: $importing, allowedContentTypes: [.item]) { result in
            guard case let .success(url) = result else { return }
            sendFile(url)
        }
        // Share sheet / "Open in" (CFBundleDocumentTypes) brings files; a tapped pairing link adds a computer.
        .onOpenURL { url in
            if url.isFileURL { return sendFile(url, delete: true) }
            pendingLink = url.absoluteString  // O-0138 S5: confirm first, never pair from a tap alone
        }
        .alert("Pair a computer?", isPresented: Binding(get: { pendingLink != nil }, set: { if !$0 { pendingLink = nil } })) {
            Button("Pair") {
                let link = pendingLink ?? ""
                pendingLink = nil
                Task { linkError = await session.pair(link: link) }
            }
            Button("Cancel", role: .cancel) { pendingLink = nil }
        } message: {
            Text(pendingLink.flatMap(pairLinkConfirmation) ?? "That isn't a pairing link.")
        }
        .onChange(of: pick) { _, item in
            guard let item else { return }
            Task {
                if Upload.isVideo(item.supportedContentTypes) {  // a screen recording: the File way
                    if let movie = try? await item.loadTransferable(type: PickedMovie.self) {
                        if await session.sendFile(movie.url, caption: caption) { caption = "" }
                        try? FileManager.default.removeItem(at: movie.url)
                    }
                } else if let data = try? await item.loadTransferable(type: Data.self),
                   await session.sendPhoto(data, caption: caption) {
                    caption = ""
                }
                pick = nil
            }
        }
    }

    // MARK: Top: which computer, files from it, settings

    private var topBar: some View {
        HStack(spacing: 10) {
            HStack(spacing: 8) {
                Circle().fill(chipDot).frame(width: 8, height: 8)
                Text(pcName).font(Pebble.body(14, .subheadline).weight(.medium)).lineLimit(1)
            }
            .padding(.horizontal, 14).padding(.vertical, 8)
            .background(Capsule().fill(Pebble.btn))
            .accessibilityElement(children: .combine)
            Spacer()
            if !inbox.items.isEmpty {
                circleButton("tray.full", label: "From your computer, \(inbox.items.count)") { inboxOpen = true }
            }
            circleButton("gearshape", label: "Settings") { settings = true }
        }
        .padding(.horizontal, 20).padding(.top, 8)
    }

    private var chipDot: Color {
        if session.state == .idle { return Pebble.soft }
        return session.shownRoom == .up ? Pebble.ok : Pebble.offline
    }

    private func circleButton(_ symbol: String, label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: 17, weight: .medium))
                .frame(width: 40, height: 40).background(Circle().fill(Pebble.btn))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }

    // MARK: Middle: the orb, what it's doing, the last reply

    private var status: some View {
        let text = session.cues.text(pcName: pcName, now: Date())
        let orb = session.cues.orb
        return VStack(spacing: 12) {
            PebbleOrb(mode: orb, level: { VoiceSession.meter.level(agent: orb == .speaking || orb == .ready) })
                .aspectRatio(1, contentMode: .fit)
                .frame(maxWidth: 300)
                .layoutPriority(-1)
                .contentShape(Circle())
                .onTapGesture { if session.state == .idle { Task { await session.toggle() } } }
            VStack(spacing: 6) {
                Text(text.title).font(Pebble.display(34)).multilineTextAlignment(.center).lineLimit(2)
                if let detail = text.detail {
                    Text(detail).font(Pebble.body(16)).foregroundStyle(Pebble.soft).multilineTextAlignment(.center)
                        .monospacedDigit()
                }
            }
            .padding(.horizontal, 24)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.updatesFrequently)
            if let reply = session.lastReply, session.state != .idle {
                Text(reply)
                    .font(Pebble.body(16))
                    .lineLimit(5)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(16)
                    .background(RoundedRectangle(cornerRadius: 26).fill(Pebble.card))
                    .padding(.horizontal, 16)
                    .accessibilityLabel("Last reply: \(reply)")
            }
        }
    }

    // MARK: Round controls (same as the Action Button / Lock Screen)

    @ViewBuilder private var controls: some View {
        if session.state == .idle {
            RoundControl(title: "Start", symbol: "mic.fill", hot: true) { Task { await session.toggle() } }
        } else {
            HStack(spacing: 22) {
                RoundControl(title: session.state == .muted ? "Unmute" : "Mute",
                             symbol: session.state == .muted ? "mic.fill" : "mic.slash", hot: session.state == .muted) {
                    Task { await session.toggle() }
                }
                // O-0078: the computer holds what it wants to say until Resume.
                RoundControl(title: session.speechPaused ? "Resume voice" : "Pause voice",
                             symbol: session.speechPaused ? "play.fill" : "pause", hot: session.speechPaused) {
                    Task { await session.togglePause() }
                }
                // Kill switch: the relay drops the agent's work and ignores speech until Resume.
                if session.agentStopped {
                    RoundControl(title: "Resume agent", symbol: "play.fill", hot: true) {
                        Task { await session.sendControl(.resume) }
                    }
                } else {
                    RoundControl(title: "Stop agent", symbol: "stop") { Task { await session.sendControl(.stop) } }
                }
            }
        }
    }

    // MARK: Bottom: send text, a photo or a file

    private var compose: some View {
        VStack(spacing: 6) {
            HStack(alignment: .bottom, spacing: 10) {
                Menu {
                    Button { pickingPhoto = true } label: { Label("Photo or video", systemImage: "photo") }
                    Button { importing = true } label: { Label("File", systemImage: "doc") }
                } label: {
                    Image(systemName: "plus").font(.system(size: 18, weight: .medium))
                        .frame(width: 48, height: 48).background(Circle().fill(Pebble.btn))
                }
                .accessibilityLabel("Send a photo or a file")
                TextField("Send text, a link or a caption", text: $caption, axis: .vertical)
                    .lineLimit(1 ... 5)
                    .focused($captionFocused)
                    .submitLabel(.send)
                    .onSubmit(submitCaption)
                    .onChange(of: caption) { old, new in  // Return in the multi-line field: send, not a newline
                        if Keyboard.returnTyped(old: old, new: new) { caption = old; submitCaption() }
                    }
                    .padding(.horizontal, 18).padding(.vertical, 13)
                    .background(RoundedRectangle(cornerRadius: 24).fill(Pebble.btn))
                if !caption.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    Button(action: submitCaption) {
                        Image(systemName: "arrow.up").font(.system(size: 18, weight: .semibold)).foregroundStyle(Pebble.onAccent)
                            .frame(width: 48, height: 48).background(Circle().fill(Pebble.accent))
                    }
                    .accessibilityLabel("Send")
                }
            }
            if let status = session.lastUpload {
                Text(status).font(Pebble.body(13, .footnote)).foregroundStyle(Pebble.soft)
            }
        }
        .padding(.horizontal, 16).padding(.bottom, 8)
    }

    // MARK: Files the computer sent

    private var inboxList: some View {
        NavigationStack {
            List {
                ForEach(inbox.items) { item in
                    Button { preview = inbox.url(for: item) } label: { row(item) }
                        .foregroundStyle(Pebble.ink)
                }
                .onDelete { offsets in offsets.map { inbox.items[$0] }.forEach { inbox.remove($0) } }
                .listRowBackground(Pebble.card)
            }
            .scrollContentBackground(.hidden)
            .background(Pebble.bg)
            .navigationTitle("From your computer")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Done") { inboxOpen = false } }
            .quickLookPreview($preview)
        }
    }

    private func row(_ item: ShowItem) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(item.caption.isEmpty ? item.id : item.caption).lineLimit(2)
            HStack {
                Text((item.id as NSString).pathExtension.uppercased())
                Text(item.received, style: .relative)
            }
            .font(Pebble.body(13, .caption)).foregroundStyle(Pebble.soft)
        }
    }

    private func sendFile(_ url: URL, delete: Bool = false) {
        Task {
            if await session.sendFile(url, caption: caption) { caption = "" }
            if delete { try? FileManager.default.removeItem(at: url) }
        }
    }
}

/// An error in plain words, plus the one button that fixes it when there is one.
struct ErrorNote: View {
    let text: String
    let link: LinkStatus

    var body: some View {
        VStack(spacing: 8) {
            Label(text, systemImage: "exclamationmark.triangle.fill")
                .font(.callout)
                .foregroundStyle(.primary)
                .multilineTextAlignment(.leading)
            if link == .localNetworkDenied { SettingsLink() }
            if link == .tailscaleUnreachable { TailscaleLink() }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Pebble.accent.opacity(0.14), in: RoundedRectangle(cornerRadius: 18))
    }
}

/// The paired computer (forget it, or pair again), plus the few knobs that used to crowd the main screen.
struct SettingsView: View {
    @ObservedObject var session: VoiceSession
    @Environment(\.dismiss) private var dismiss
    @State private var adding = false
    @State private var feedback = false

    var body: some View {
        NavigationStack {
            List {
                Section {
                    if let p = session.pairing { computerRow(p) }
                    Button { adding = true } label: { Label("Pair again", systemImage: "qrcode.viewfinder") }
                    Button(role: .destructive) { Task { await session.forget(); dismiss() } } label: {
                        Label("Forget this computer", systemImage: "trash")
                    }
                } header: {
                    Text("Computer")
                } footer: {
                    Text("One computer at a time. Pairing again replaces it.")
                }
                Section {
                    Toggle("Talk over other apps", isOn: $session.talkOver)
                    Toggle(isOn: $session.statusSounds) {
                        Text("Status sounds")
                        Text("Chimes for connected, thinking, typing")
                    }
                } header: {
                    Text("Voice")
                }
                Section {
                    Toggle("Show controls on Lock Screen", isOn: $session.showLockControls)
                    Toggle("Show mic status in the Dynamic Island", isOn: $session.showStatus)
                } header: {
                    Text("While voice is on")
                } footer: {
                    Text("Mute and Pause speaking buttons on the Lock Screen, and the green/yellow mic at the top. "
                        + "The same actions are in Shortcuts, the Action Button and Control Center.")
                }
                Section {
                    Button { feedback = true } label: { Label("Feedback / report a bug", systemImage: "exclamationmark.bubble") }
                } footer: {
                    Text("Tell us what went wrong. It goes straight to the developer.")
                }
                Section("About") {
                    Text(session.diagnostics).font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
                }
            }
            .scrollContentBackground(.hidden)
            .background(Pebble.bg)
            .tint(Pebble.ok)
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Done") { dismiss() } }
            .sheet(isPresented: $adding) { PairView(session: session) { adding = false } }
            .sheet(isPresented: $feedback) { FeedbackView() }
        }
    }

    private func computerRow(_ p: Pairing) -> some View {
        HStack {
            Image(systemName: "desktopcomputer")
            VStack(alignment: .leading) {
                Text(p.pcName)
                Text(p.mode == .lan ? "Same Wi-Fi" : "Tailscale").font(.caption).foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
    }
}
