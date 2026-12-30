import type { HunterScript } from './hunterEngine'

// N9MET calls first; everyone after that is KM4BE, park-to-park
export const TUTORIAL_SCRIPT: HunterScript = {
    nextHunter: (worked) => ({
        callsign: worked === 0 ? 'N9MET' : 'KM4BE',
        state: { code: 'OH', name: 'Ohio' },
        park2parkID: worked === 0 ? null : 'US-1964',
        qsoStep: 'CQ',
        frequency: 700,
        wpm: 15,
        signal: 9,
    }),
    rst: '5NN',
    replyDelayMs: () => 500 + Math.random() * 400,
}
