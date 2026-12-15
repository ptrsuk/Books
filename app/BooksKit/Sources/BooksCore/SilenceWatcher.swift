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

    init(onChange: @escaping @Sendable (Bool) -> Void) {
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
