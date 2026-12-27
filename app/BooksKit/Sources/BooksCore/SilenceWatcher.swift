import AVFoundation
import AudioToolbox
import CoreAudio
import Foundation
import MediaToolbox

/// Listens to an item's audio as it plays and says when a pause in the
/// narration has gone on long enough to hurry through, and when sound is back.
///
/// The listening happens on the audio thread, so the state it keeps is plain
/// numbers behind a lock and the word is passed on to the main thread.
final class SilenceWatcher: @unchecked Sendable {
    /// Samples quieter than this count as silence (about -42 dB).
    static let threshold: Float = 0.008
    /// How long the quiet has to last before it is worth skipping.
    static let patience: Double = 0.45

    private let lock = NSLock()
    private var sampleRate: Double = 44_100
    private var isFloat = true
    private var bitsPerChannel: UInt32 = 32
    private var quietSeconds: Double = 0
    private var announcedQuiet = false
    private let onChange: @Sendable (Bool) -> Void
    /// Touched only on the audio thread.
    private var boost: VoiceBoost?

    init(boost: Bool = false, onChange: @escaping @Sendable (Bool) -> Void) {
        self.boost = boost ? VoiceBoost() : nil
        self.onChange = onChange
    }

    /// An audio mix that routes the asset's sound past this watcher, or nil
    /// when the asset has no audio track to listen to.
    func mix(for asset: AVAsset) async -> AVAudioMix? {
        guard let track = try? await asset.loadTracks(withMediaType: .audio).first else { return nil }
        var callbacks = MTAudioProcessingTapCallbacks(
            version: kMTAudioProcessingTapCallbacksVersion_0,
            clientInfo: Unmanaged.passRetained(self).toOpaque(),
            init: { _, clientInfo, storageOut in storageOut.pointee = clientInfo },
            finalize: { tap in
                Unmanaged<SilenceWatcher>.fromOpaque(MTAudioProcessingTapGetStorage(tap)).release()
            },
            prepare: { tap, _, format in
                let watcher = Unmanaged<SilenceWatcher>.fromOpaque(MTAudioProcessingTapGetStorage(tap)).takeUnretainedValue()
                watcher.prepare(format.pointee)
            },
            unprepare: nil,
            process: { tap, frames, _, buffers, framesOut, flagsOut in
                guard MTAudioProcessingTapGetSourceAudio(tap, frames, buffers, flagsOut, nil, framesOut) == noErr else { return }
                let watcher = Unmanaged<SilenceWatcher>.fromOpaque(MTAudioProcessingTapGetStorage(tap)).takeUnretainedValue()
                watcher.heard(UnsafeMutableAudioBufferListPointer(buffers), frames: Int(framesOut.pointee))
            })
        var tap: MTAudioProcessingTap?
        guard MTAudioProcessingTapCreate(kCFAllocatorDefault, &callbacks, kMTAudioProcessingTapCreationFlag_PreEffects, &tap) == noErr,
              let tap else {
            // Nothing took the retained reference.
            Unmanaged.passUnretained(self).release()
            return nil
        }
        let parameters = AVMutableAudioMixInputParameters(track: track)
        parameters.audioTapProcessor = tap
        let mix = AVMutableAudioMix()
        mix.inputParameters = [parameters]
        return mix
    }

    private func prepare(_ format: AudioStreamBasicDescription) {
        lock.lock()
        sampleRate = format.mSampleRate > 0 ? format.mSampleRate : 44_100
        isFloat = format.mFormatFlags & kAudioFormatFlagIsFloat != 0
        bitsPerChannel = format.mBitsPerChannel
        quietSeconds = 0
        lock.unlock()
    }

    private func heard(_ buffers: UnsafeMutableAudioBufferListPointer, frames: Int) {
        guard frames > 0 else { return }
        lock.lock()
        let float = isFloat, bits = bitsPerChannel, rate = sampleRate
        lock.unlock()
        var peak: Float = 0
        for buffer in buffers {
            guard let data = buffer.mData else { continue }
            if float, bits == 32 {
                let count = Int(buffer.mDataByteSize) / MemoryLayout<Float>.size
                let samples = UnsafeBufferPointer(start: data.assumingMemoryBound(to: Float.self), count: count)
                var index = 0
                while index < count { peak = max(peak, abs(samples[index])); index += 4 }
            } else if !float, bits == 16 {
                let count = Int(buffer.mDataByteSize) / MemoryLayout<Int16>.size
                let samples = UnsafeBufferPointer(start: data.assumingMemoryBound(to: Int16.self), count: count)
                var index = 0
                while index < count { peak = max(peak, abs(Float(samples[index])) / 32_768); index += 4 }
            } else {
                // A format this does not read: never call it silence.
                peak = 1
            }
        }
        if let change = Self.step(peak: peak, seconds: Double(frames) / rate, quietSeconds: &quietSecondsLocked, announced: &announcedLocked) {
            onChange(change)
        }
        // After listening: a pause is one however loud the voice is made.
        if float, bits == 32 {
            boost?.lift(buffers.compactMap { buffer in
                buffer.mData.map { UnsafeMutableBufferPointer(start: $0.assumingMemoryBound(to: Float.self), count: Int(buffer.mDataByteSize) / MemoryLayout<Float>.size) }
            }, seconds: Double(frames) / rate)
        }
    }

    // The two values `step` moves, reached under the lock.
    private var quietSecondsLocked: Double {
        get { lock.lock(); defer { lock.unlock() }; return quietSeconds }
        set { lock.lock(); quietSeconds = newValue; lock.unlock() }
    }
    private var announcedLocked: Bool {
        get { lock.lock(); defer { lock.unlock() }; return announcedQuiet }
        set { lock.lock(); announcedQuiet = newValue; lock.unlock() }
    }

    /// The rule itself, apart from the audio plumbing so it can be tested:
    /// returns true when a pause has just become long enough, false when
    /// sound has just come back, nil when nothing changed.
    static func step(peak: Float, seconds: Double, quietSeconds: inout Double, announced: inout Bool) -> Bool? {
        if peak < threshold {
            quietSeconds += seconds
            if !announced, quietSeconds >= patience {
                announced = true
                return true
            }
        } else {
            quietSeconds = 0
            if announced {
                announced = false
                return false
            }
        }
        return nil
    }
}

/// Brings a quiet narrator up to an ordinary loudness and keeps it even,
/// without the clipping that simply turning everything up would bring.
struct VoiceBoost {
    /// How loud a voice is made (root mean square; about -14 dB).
    static let target: Float = 0.2
    /// At most 12 dB: more would mostly lift the hiss of the recording.
    static let most: Float = 4
    /// Quieter than this is the room, not the voice, and is not measured.
    static let floor: Float = 0.004

    private var level: Float = 0
    private(set) var gain: Float = 1

    /// The gain to move to, from how loud the last stretch was.
    mutating func next(rms: Float, seconds: Double) -> Float {
        guard rms > Self.floor else { return gain }
        // Loudness is taken note of quickly, quiet only when it lasts.
        let share = Float(min(1, seconds / (rms > level ? 0.25 : 1.5)))
        level = level == 0 ? rms : level + (rms - level) * share
        let wanted = min(Self.most, max(1, Self.target / level))
        gain += (wanted - gain) * Float(min(1, seconds / (wanted < gain ? 0.08 : 0.6)))
        return gain
    }

    /// Leaves ordinary sound alone and bends the loudest under full scale.
    static func limit(_ sample: Float) -> Float {
        let size = abs(sample)
        guard size > 0.7 else { return sample }
        let bent = 0.7 + 0.3 * tanhf((size - 0.7) / 0.3)
        return sample < 0 ? -bent : bent
    }

    /// The buffers are the channels of one stretch of sound, or one buffer with the channels in turn.
    mutating func lift(_ channels: [UnsafeMutableBufferPointer<Float>], seconds: Double) {
        var sum: Float = 0
        var count = 0
        for channel in channels {
            var index = 0
            while index < channel.count { sum += channel[index] * channel[index]; index += 4; count += 1 }
        }
        guard count > 0 else { return }
        let before = gain
        let after = next(rms: (sum / Float(count)).squareRoot(), seconds: seconds)
        guard before > 1.001 || after > 1.001 else { return }
        for channel in channels {
            // Slid from one gain to the next, so the change is not heard as a click.
            let step = (after - before) / Float(max(1, channel.count))
            var now = before
            for index in channel.indices {
                channel[index] = Self.limit(channel[index] * now)
                now += step
            }
        }
    }
}
