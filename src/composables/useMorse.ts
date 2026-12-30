import { ref } from 'vue'
import { MORSE_CODE } from '@/constants/morse'
import { useSettingsStore } from '@/stores/settingsStore'
import { Receiver, type ReceiverFilter } from '@/audio/receiver'
import { FULL_SCALE_S, signalToGain } from '@/audio/signal'
import { buildMorseTimeline, type MorseTimeline } from '@/utils/morseTimeline'

const WPM = 15;
const FREQUENCY = 600; // Hz — 600 is a typical CW sidetone pitch

// Module-level singletons so volume state and the audio graph are shared
// across every caller of useMorse().
let audioContext: AudioContext | null = null;
let compressor: DynamicsCompressorNode | null = null;
let masterGain: GainNode | null = null;
let receiver: Receiver | null = null;

let noiseSource: AudioBufferSourceNode | null = null;
let noiseGain: GainNode | null = null;

const MAX_NOISE_GAIN = 0.4;

function applyNoiseLevel(): void {
    if (!noiseGain || !audioContext) return;
    const level = useSettingsStore().noiseLevel;
    noiseGain.gain.setValueAtTime((level / 100) * MAX_NOISE_GAIN, audioContext.currentTime);
}

function startNoise(ctx: AudioContext, target: AudioNode): void {
    if (noiseSource) { applyNoiseLevel(); return; }

    // 10-second white noise buffer — long loop avoids audible seam
    const bufferSize = ctx.sampleRate * 10;
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) data[i] = Math.random() * 2 - 1;

    noiseGain = ctx.createGain();
    applyNoiseLevel();

    noiseSource = ctx.createBufferSource();
    noiseSource.buffer = buffer;
    noiseSource.loop = true;
    noiseSource.connect(noiseGain); // the receiver's filter limits its bandwidth
    noiseGain.connect(target);
    noiseSource.start();
}

const VOLUME_KEY = 'cw-pota-volume';
const MUTED_KEY  = 'cw-pota-muted';

function loadVolume(): number {
    const saved = parseFloat(localStorage.getItem(VOLUME_KEY) ?? '');
    return Number.isFinite(saved) ? saved : 0.8; // 0 is a valid saved volume
}

const volume  = ref(loadVolume());
const isMuted = ref(localStorage.getItem(MUTED_KEY) === 'true');

function applyVolume(): void {
    if (masterGain && audioContext) {
        masterGain.gain.setValueAtTime(
            isMuted.value ? 0 : volume.value,
            audioContext.currentTime
        );
    }
}

// target: for your own sidetone. receiver: for anything heard off the air.
export function getAudioGraph(): { ctx: AudioContext; target: AudioNode; receiver: Receiver } {
    if (!audioContext || audioContext.state === 'closed') {
        noiseSource = null;
        noiseGain = null;

        audioContext = new AudioContext();

        compressor = audioContext.createDynamicsCompressor();
        compressor.attack.setValueAtTime(0.001, audioContext.currentTime);
        compressor.release.setValueAtTime(0.1, audioContext.currentTime);

        masterGain = audioContext.createGain();
        masterGain.gain.setValueAtTime(isMuted.value ? 0 : volume.value, audioContext.currentTime);

        compressor.connect(masterGain);
        masterGain.connect(audioContext.destination);

        const { filterWidth, filterCenter } = useSettingsStore();
        receiver = new Receiver(audioContext, masterGain, { width: filterWidth, center: filterCenter });
    } else if (audioContext.state === 'suspended') {
        void audioContext.resume();
    }
    startNoise(audioContext, receiver!.input);
    return { ctx: audioContext, target: compressor!, receiver: receiver! };
}

export function startBackgroundNoise(): void {
    getAudioGraph(); // ensures context is live and noise is running
}

export function setNoiseLevel(level: number): void {
    useSettingsStore().setNoiseLevel(level);
    applyNoiseLevel();
}

export function setFilter(change: Partial<ReceiverFilter>): void {
    const settings = useSettingsStore();
    const filter = { width: settings.filterWidth, center: settings.filterCenter, ...change };
    settings.setFilter(filter.width, filter.center);
    receiver?.setFilter(filter);
}

// What the S-meter shows, in S-units
export function readSignal(): number {
    return receiver?.readSignal() ?? 0;
}

export function suspendAudio(): void {
    if (audioContext && audioContext.state === 'running') {
        void audioContext.suspend();
    }
}

export function useMorse() {
    const textToMorse = (text: string): string =>
        text
            .toUpperCase()
            .split('')
            .map((char) => MORSE_CODE[char] || '')
            .join(' ')

    // Returns the timeline being played so callers can keep text in step with the audio
    const playMorse = (text: string, wpm: number = WPM, frequency: number = FREQUENCY, signal: number = FULL_SCALE_S): MorseTimeline => {
        const { ctx, receiver } = getAudioGraph();
        const settings = useSettingsStore();
        const RAMP_TIME = settings.rampTime / 1000;
        const timeline = buildMorseTimeline(text, wpm);

        const oscillator = ctx.createOscillator();
        const gain = ctx.createGain();

        // QSB (band fading): 5% chance per transmission when enabled.
        // Insert a slow-fading gain node between the timing gain and the receiver
        // so the signal dips mid-message and then recovers — audible but harder to copy.
        const strength = ctx.createGain();
        strength.gain.value = signalToGain(signal);
        strength.connect(receiver.input);
        const outputNode: AudioNode = (() => {
            if (!settings.qsbEnabled || Math.random() >= 0.05) return strength
            const qsbGain = ctx.createGain()
            qsbGain.connect(strength)
            const t0 = ctx.currentTime
            qsbGain.gain.setValueAtTime(1.0, t0)
            qsbGain.gain.setValueAtTime(1.0, t0 + 0.35)          // hold full strength briefly
            qsbGain.gain.linearRampToValueAtTime(0.1, t0 + 2.0)  // fade down over ~1.6 s
            qsbGain.gain.linearRampToValueAtTime(1.0, t0 + 4.5)  // recover over ~2.5 s
            return qsbGain
        })()

        oscillator.type = 'sine';
        oscillator.frequency.setValueAtTime(frequency, ctx.currentTime);
        oscillator.connect(gain);
        gain.connect(outputNode);
        gain.gain.setValueAtTime(0, ctx.currentTime);

        oscillator.start();

        const t0 = ctx.currentTime;
        for (const { start, duration } of timeline.elements) {
            const on = t0 + start;
            const off = on + duration;
            gain.gain.setValueAtTime(0, on);
            gain.gain.linearRampToValueAtTime(1, on + RAMP_TIME);
            gain.gain.setValueAtTime(1, off - RAMP_TIME);
            gain.gain.linearRampToValueAtTime(0, off);
        }

        oscillator.stop(t0 + timeline.duration + 0.1);
        return timeline;
    };

    const setVolume = (value: number): void => {
        volume.value = value;
        localStorage.setItem(VOLUME_KEY, String(value));
        if (isMuted.value && value > 0) isMuted.value = false;
        applyVolume();
    };

    const toggleMute = (): void => {
        isMuted.value = !isMuted.value;
        localStorage.setItem(MUTED_KEY, String(isMuted.value));
        applyVolume();
    };

    return { textToMorse, playMorse, volume, isMuted, setVolume, toggleMute };
}
