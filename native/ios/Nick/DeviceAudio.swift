@preconcurrency import AVFoundation
import Foundation

/// The iPhone's microphone and speaker for VoiceSession (spec D2): AVAudioEngine records, each utterance is
/// converted to 16 kHz mono 16-bit and handed over as a WAV; replies play through AVAudioPlayer. Half duplex:
/// nothing is captured while a reply plays (the owner taps the orb to cut in). Apple's voice processing (echo
/// cancellation) stays on for the loudspeaker.
@MainActor
final class DeviceAudio: VoiceAudio {
    var onUtterance: ((Data) -> Void)?
    var otherAudioPlaying: Bool { AVAudioSession.sharedInstance().isOtherAudioPlaying }

    private let engine = AVAudioEngine()
    private let target = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: Double(WAV.sampleRate),
                                       channels: 1, interleaved: true)!
    private var detector = UtteranceDetector()
    private var samples: [Int16] = []
    /// The last ~0.3 s before speech starts, so the first syllable is not cut off.
    private var preroll: [Int16] = []
    private static let prerollSamples = WAV.sampleRate * 3 / 10
    private var listening = false
    private var player: AVAudioPlayer?
    private var playerDelegate: PlayerDelegate?
    private var playDone: CheckedContinuation<Void, Never>?
    private var meterTask: Task<Void, Never>?

    func start() throws {
        try AudioMix.configureSession()
        try startEngine()
    }

    private func startEngine() throws {
        let input = engine.inputNode
        try? input.setVoiceProcessingEnabled(true)
        let format = input.outputFormat(forBus: 0)
        guard let converter = AVAudioConverter(from: format, to: target) else { throw AudioError.noConverter }
        let target = target
        input.removeTap(onBus: 0)
        // Runs on the audio thread: convert there, then hand the chunk to the main actor.
        input.installTap(onBus: 0, bufferSize: 1600, format: format) { [weak self] buffer, _ in
            let level = Self.level(buffer)
            guard let chunk = Self.convert(buffer, converter, target) else { return }
            Task { @MainActor in self?.take(chunk, level: level) }
        }
        engine.prepare()
        try engine.start()
    }

    func stop() {
        stopPlayback()
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        listening = false
        detector = UtteranceDetector()
        samples = []
        preroll = []
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    func setListening(_ on: Bool) {
        listening = on
        if !on { detector = UtteranceDetector(); samples = []; preroll = [] }
    }

    func endUtterance() { finish(detector.endNow()) }

    private func take(_ chunk: [Int16], level: Float) {
        VoiceSession.meter.set(user: level, agent: 0)
        guard listening else { return }
        let step = detector.feed(level: level, seconds: Double(chunk.count) / Double(WAV.sampleRate))
        switch step {
        case .quiet:
            preroll = Array((preroll + chunk).suffix(Self.prerollSamples))
        case .started:
            samples = preroll + chunk
            preroll = []
        case .speaking:
            samples += chunk
        case .ended, .tooShort:
            samples += chunk
            finish(step)
        }
    }

    private func finish(_ step: UtteranceDetector.Step) {
        defer { samples = [] }
        guard step == .ended, !samples.isEmpty else { return }
        onUtterance?(WAV.encode(samples))
    }

    // MARK: Playback

    func play(_ wav: Data) async {
        stopPlayback()
        guard let p = try? AVAudioPlayer(data: wav) else { return }
        p.isMeteringEnabled = true
        let delegate = PlayerDelegate { [weak self] in Task { @MainActor in self?.finishPlaying() } }
        p.delegate = delegate
        player = p
        playerDelegate = delegate
        await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
            playDone = c
            guard p.play() else { return finishPlaying() }
            meterTask = Task { [weak self] in
                while !Task.isCancelled {
                    p.updateMeters()
                    VoiceSession.meter.set(user: 0, agent: pow(10, p.averagePower(forChannel: 0) / 20))
                    try? await Task.sleep(for: .milliseconds(50))
                    if self?.player !== p { return }
                }
            }
        }
    }

    func stopPlayback() {
        player?.stop()
        finishPlaying()
    }

    private func finishPlaying() {
        meterTask?.cancel()
        meterTask = nil
        player = nil
        playerDelegate = nil
        VoiceSession.meter.set(user: 0, agent: 0)
        playDone?.resume()
        playDone = nil
    }

    // MARK: Interruptions

    /// O-0151: -3001 while the route/session settles: try again after engineRetryDelays.
    func restart() async -> Bool {
        for (attempt, wait) in ([0] + engineRetryDelays).enumerated() {
            if wait > 0 { try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000)) }
            do {
                try AudioMix.configureSession()
                engine.stop()
                try startEngine()
                AppLog.record("audio restarted (try \(attempt + 1))")
                return true
            } catch {
                AppLog.record("audio restart failed (try \(attempt + 1)): \(error.localizedDescription)")
            }
        }
        return false
    }

    // MARK: Pure helpers (audio thread)

    enum AudioError: Error { case noConverter }

    /// RMS loudness (0...1) of the first channel.
    nonisolated static func level(_ buffer: AVAudioPCMBuffer) -> Float {
        guard let ch = buffer.floatChannelData, buffer.frameLength > 0 else { return 0 }
        let n = Int(buffer.frameLength)
        var sum: Float = 0
        for i in 0 ..< n { sum += ch[0][i] * ch[0][i] }
        return (sum / Float(n)).squareRoot()
    }

    /// The device's buffer (often 48 kHz float) as 16 kHz mono Int16 samples.
    nonisolated static func convert(_ buffer: AVAudioPCMBuffer, _ converter: AVAudioConverter,
                                    _ target: AVAudioFormat) -> [Int16]? {
        let ratio = target.sampleRate / buffer.format.sampleRate
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 16
        guard let out = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { return nil }
        let once = Once()  // the input block may be @Sendable: no captured var is mutated
        var error: NSError?
        converter.convert(to: out, error: &error) { _, status in
            if once.fed { status.pointee = .noDataNow; return nil }
            once.fed = true
            status.pointee = .haveData
            return buffer
        }
        guard error == nil, let p = out.int16ChannelData else { return nil }
        return Array(UnsafeBufferPointer(start: p[0], count: Int(out.frameLength)))
    }
}

/// Hands the converter one buffer, once, per call.
private final class Once: @unchecked Sendable { var fed = false }

private final class PlayerDelegate: NSObject, AVAudioPlayerDelegate {
    let done: () -> Void
    init(done: @escaping () -> Void) { self.done = done }
    func audioPlayerDidFinishPlaying(_: AVAudioPlayer, successfully _: Bool) { done() }
    func audioPlayerDecodeErrorDidOccur(_: AVAudioPlayer, error _: Error?) { done() }
}
