import { peakToSignal } from './signal'

export const FILTER_WIDE = 2800 // open filter: 200 Hz – 3 kHz
export const FILTER_WIDTHS = [FILTER_WIDE, 500, 250, 100] as const

export interface ReceiverFilter { width: number; center: number } // Hz

export function passband({ width, center }: ReceiverFilter): [low: number, high: number] {
    return width >= FILTER_WIDE ? [200, 3000] : [center - width / 2, center + width / 2]
}

// Windowed-sinc band-pass: flat inside the passband and steep outside it, like the
// DSP filter in a modern radio. Biquads are far too gentle to split hunters ~100 Hz apart.
export function bandpassKernel(sampleRate: number, low: number, high: number): Float32Array<ArrayBuffer> {
    const mid = Math.round(sampleRate * 0.045)
    const taps = mid * 2 + 1
    const kernel = new Float32Array(taps)
    for (let i = 0; i < taps; i++) {
        const n = i - mid
        const sinc = n === 0
            ? 2 * (high - low) / sampleRate
            : (Math.sin(2 * Math.PI * high * n / sampleRate) - Math.sin(2 * Math.PI * low * n / sampleRate)) / (Math.PI * n)
        const blackman = 0.42 - 0.5 * Math.cos(2 * Math.PI * i / (taps - 1)) + 0.08 * Math.cos(4 * Math.PI * i / (taps - 1))
        kernel[i] = sinc * blackman
    }
    return kernel
}

const CROSSFADE_S = 0.1

// Everything heard off the air goes: input → filter → S-meter → AGC → output.
// Your own sidetone doesn't come through here.
export class Receiver {
    readonly input: GainNode
    private readonly filtered: GainNode
    private readonly analyser: AnalyserNode
    private readonly samples: Float32Array<ArrayBuffer>
    private stage: { convolver: ConvolverNode; fade: GainNode } | null = null

    constructor(private readonly ctx: AudioContext, output: AudioNode, filter: ReceiverFilter) {
        this.input = ctx.createGain()
        this.filtered = ctx.createGain()

        this.analyser = ctx.createAnalyser()
        this.analyser.fftSize = 2048
        this.samples = new Float32Array(this.analyser.fftSize)

        // Gentle AGC: evens out a pileup but leaves strong stations clearly louder
        const agc = ctx.createDynamicsCompressor()
        agc.threshold.value = -12
        agc.knee.value = 6
        agc.ratio.value = 3
        agc.attack.value = 0.003
        agc.release.value = 0.15
        const level = ctx.createGain()
        level.gain.value = 0.5 // headroom for several stations at once

        this.filtered.connect(this.analyser)
        this.filtered.connect(agc)
        agc.connect(level)
        level.connect(output)
        this.setFilter(filter)
    }

    setFilter(filter: ReceiverFilter): void {
        const { ctx } = this
        const now = ctx.currentTime
        const kernel = bandpassKernel(ctx.sampleRate, ...passband(filter))
        const buffer = ctx.createBuffer(1, kernel.length, ctx.sampleRate)
        buffer.copyToChannel(kernel, 0)

        const convolver = ctx.createConvolver()
        convolver.normalize = false
        convolver.buffer = buffer
        const fade = ctx.createGain()
        this.input.connect(convolver)
        convolver.connect(fade)
        fade.connect(this.filtered)

        // Crossfade so moving a control doesn't click
        const previous = this.stage
        this.stage = { convolver, fade }
        if (!previous) return
        fade.gain.setValueAtTime(0, now)
        fade.gain.linearRampToValueAtTime(1, now + CROSSFADE_S)
        previous.fade.gain.cancelScheduledValues(now)
        previous.fade.gain.setValueAtTime(previous.fade.gain.value, now)
        previous.fade.gain.linearRampToValueAtTime(0, now + CROSSFADE_S)
        setTimeout(() => {
            this.input.disconnect(previous.convolver)
            previous.fade.disconnect()
        }, CROSSFADE_S * 2000)
    }

    // Strength of whatever is coming through the filter right now, in S-units
    readSignal(): number {
        if (this.ctx.state !== 'running') return 0
        this.analyser.getFloatTimeDomainData(this.samples)
        let peak = 0
        for (const s of this.samples) peak = Math.max(peak, Math.abs(s))
        return peakToSignal(peak)
    }
}
