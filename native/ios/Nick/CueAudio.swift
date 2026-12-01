// Modified by gandalf contributors, 2026-11-30 (Apache-2.0 §4(b)); see PROVENANCE.md.
import AVFoundation
import Foundation

/// Plays the status cue sounds (Settings › Status sounds). Main actor only; each sound is loaded once.
/// They play through the shared .playAndRecord session the app already holds, so they work in the pocket too.
@MainActor
final class CuePlayer {
    private var players: [CueSound: AVAudioPlayer] = [:]

    func play(_ sound: CueSound) {
        guard let p = players[sound] ?? load(sound) else { return }
        p.currentTime = 0
        p.play()
    }

    private func load(_ sound: CueSound) -> AVAudioPlayer? {
        guard let url = Bundle.main.url(forResource: "cue-\(sound.rawValue)", withExtension: "wav"),
              let p = try? AVAudioPlayer(contentsOf: url) else { return nil }
        p.prepareToPlay()
        players[sound] = p
        return p
    }
}

/// The latest loudness (0...1) of the user (the mic) and of the assistant (the reply playing), written by
/// DeviceAudio and read by the orb every frame on the main thread.
final class LevelMeter: @unchecked Sendable {
    private let lock = NSLock()
    private var user: Float = 0
    private var agent: Float = 0
    /// Speech levels sit well under 1. ponytail: fixed gain, tune on a real phone.
    static let gain: Float = 2.5

    func set(user u: Float, agent a: Float) {
        lock.lock(); defer { lock.unlock() }
        user = u
        agent = a
    }

    func level(agent wantAgent: Bool) -> Double {
        lock.lock(); defer { lock.unlock() }
        return Double(min(1, (wantAgent ? agent : user) * Self.gain))
    }
}
