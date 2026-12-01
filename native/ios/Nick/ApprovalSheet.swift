// Modified by gandalf contributors, 2026-11-30 (Apache-2.0 §4(b)); see PROVENANCE.md.
import SwiftUI

/// "Approve with Face ID" / "Refuse" (plan Task 9). Shows only what the request says (summary, tier, time left)
/// and what runs (the action and its exact payload). Approve greys out once the request has expired by this phone's
/// clock (the server still decides); a request the server already settled offers only Close.
struct ApprovalSheet: View {
    @ObservedObject var center: ApprovalCenter
    let card: ApprovalCard
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { ctx in
            content(now: ctx.date)
        }
        .padding(24)
        .foregroundStyle(Pebble.ink)
        .background(Pebble.bg.ignoresSafeArea())
        .presentationDetents([.medium, .large])
        .interactiveDismissDisabled()  // answer it: approve or refuse
        .onAppear { center.reloadSigner() }  // iOS review 2 m1: a key not readable while locked loads now
    }

    private func content(now: Date) -> some View {
        let left = max(0, Int(card.expiresAt.timeIntervalSince(now)))
        let expired = card.request.isExpired(now: now)
        let settled = center.refusals[card.id]
        let canApprove = card.canApprove(now: now, hasSigner: center.signer != nil)
        let note = settled ?? error ?? (expired ? "This request has expired. You can still refuse it." : nil)
            ?? (card.needsFaceID ? center.keyProblem : nil)
        return VStack(alignment: .leading, spacing: 16) {
            HStack {
                Image(systemName: card.action.hasPrefix("payment") ? "creditcard" : "checkmark.shield")
                    .font(.title2).foregroundStyle(Pebble.accent)
                Text(card.title).font(Pebble.display(26, .title))
                Spacer()
                Text(expired ? "Expired" : "\(left)s").font(Pebble.body(14, .caption).monospacedDigit())
                    .foregroundStyle(Pebble.soft)
                    .accessibilityLabel(expired ? "Expired" : "\(left) seconds left")
            }
            if !card.summary.isEmpty { Text(card.summary).font(Pebble.body(19, .title3)) }
            Text(card.tierLabel).font(Pebble.body(13, .caption)).foregroundStyle(Pebble.soft)
            VStack(alignment: .leading, spacing: 6) {
                Text("What runs").font(Pebble.body(13, .caption)).foregroundStyle(Pebble.soft)
                Text(card.action).font(.system(.callout, design: .monospaced))
                if !card.runs.isEmpty {
                    ScrollView {
                        Text(card.runs).font(.system(.footnote, design: .monospaced)).textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .frame(maxHeight: 160)
                }
            }
            .padding(12).frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 14).fill(Pebble.btn))
            .accessibilityElement(children: .combine)
            if let note { Text(note).font(Pebble.body(14, .callout)).foregroundStyle(Pebble.accent) }
            Spacer(minLength: 0)
            if settled != nil {
                Button { center.close(card.id) } label: {
                    Text("Close").frame(maxWidth: .infinity).padding(.vertical, 6)
                }
                .buttonStyle(.bordered)
            } else {
                Button {
                    busy = true
                    Task { error = await center.approve(card); busy = false }
                } label: {
                    Label(card.needsFaceID ? "Approve with Face ID" : "Yes, that's right",
                          systemImage: card.needsFaceID ? "faceid" : "checkmark")
                        .frame(maxWidth: .infinity).padding(.vertical, 6)
                }
                .buttonStyle(.borderedProminent).tint(Pebble.ok).disabled(busy || !canApprove)
                Button(role: .destructive) {
                    busy = true
                    Task { error = await center.deny(card); busy = false }
                } label: {
                    Text(card.needsFaceID ? "Refuse" : "No").frame(maxWidth: .infinity).padding(.vertical, 6)
                }
                .buttonStyle(.bordered).disabled(busy)
            }
        }
    }
}
