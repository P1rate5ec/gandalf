// Modified by gandalf contributors, 2026-11-30 (Apache-2.0 §4(b)); see PROVENANCE.md.
import AVFoundation

/// "Talk over other apps". The app owns the audio session so it can mix with TikTok/YouTube/music instead of
/// interrupting them, while staying in .videoChat for Apple's echo cancellation (the loudspeaker reply must not
/// come back in as an utterance).
enum AudioMix {
    static let talkOverKey = "talkOverOtherApps"

    /// Speaker by default, Bluetooth and AirPlay allowed, mixed with other apps.
    static let options: AVAudioSession.CategoryOptions =
        [.allowBluetooth, .allowBluetoothA2DP, .allowAirPlay, .defaultToSpeaker, .mixWithOthers]

    static func configureSession() throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playAndRecord, mode: .videoChat, options: options)
        try session.setPreferredIOBufferDuration(0.02)
        try session.setActive(true)
    }

    /// OFF: replies wait while another app plays sound (VoiceSession holds them on the phone).
    static func shouldHold(talkOver: Bool, otherAudioPlaying: Bool) -> Bool {
        !talkOver && otherAudioPlaying
    }
}
