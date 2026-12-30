// Signal strength in S-units, S1–S9. The one place that ties loudness, the S-meter
// and transmit power together.

export const FULL_SCALE_S = 9

// A real S-unit is 6 dB. Half that keeps weak stations audible over the band noise.
const AUDIO_DB_PER_S = 3

export function signalToGain(signal: number): number {
    return 10 ** ((signal - FULL_SCALE_S) * AUDIO_DB_PER_S / 20)
}

export function peakToSignal(peak: number): number {
    if (peak <= 0) return 0
    return Math.max(0, FULL_SCALE_S + 20 * Math.log10(peak) / AUDIO_DB_PER_S)
}

export const MIN_POWER_WATTS = 5
export const MAX_POWER_WATTS = 100

// How many S-units weaker you are than at full power (5 W is about 2 down)
export function powerLoss(watts: number): number {
    return 10 * Math.log10(MAX_POWER_WATTS / watts) / 6
}

// Chance that a hunter tuned to your frequency can hear you well enough to answer
export function answerChance(watts: number): number {
    const span = Math.log(MAX_POWER_WATTS / MIN_POWER_WATTS)
    return 0.4 + 0.6 * Math.log(watts / MIN_POWER_WATTS) / span
}
