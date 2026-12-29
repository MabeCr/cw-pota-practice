import { MORSE_CODE } from '@/constants/morse'

export interface MorseTimeline {
    // Key-down periods, in seconds from the start of the transmission
    elements: { start: number; duration: number }[]
    // reveals[n]: at `time`, the first `length` characters of the text have been sent
    reveals: { time: number; length: number }[]
    duration: number
}

// Single source of truth for when each element sounds and when each character has
// finished sending, so on-screen text can never run ahead of the audio.
export function buildMorseTimeline(text: string, wpm: number): MorseTimeline {
    const dit = 1.2 / wpm
    const elements: MorseTimeline['elements'] = []
    const reveals: MorseTimeline['reveals'] = []
    let t = 0

    for (const wordMatch of text.toUpperCase().matchAll(/\S+/g)) {
        let gap = 7
        // A token is a prosign (<XX>) or a single character
        for (const tokenMatch of wordMatch[0].matchAll(/<[^>]*>|./g)) {
            const code = MORSE_CODE[tokenMatch[0]]
            if (code) {
                if (elements.length > 0) t += gap * dit
                gap = 3
                code.split('').forEach((element, i) => {
                    if (i > 0) t += dit
                    const duration = element === '-' ? dit * 3 : dit
                    elements.push({ start: t, duration })
                    t += duration
                })
            }
            reveals.push({ time: t, length: wordMatch.index + tokenMatch.index + tokenMatch[0].length })
        }
    }

    return { elements, reveals, duration: t }
}
