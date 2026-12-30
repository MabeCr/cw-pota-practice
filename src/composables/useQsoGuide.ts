import { computed, type Ref } from 'vue'
import type { ActivationSession } from '@/session/activationSession'
import type { Station } from '@/types/station'

export type GuidePhase =
    | { phase: 'cq'; retry?: boolean }
    | { phase: 'wait_hunters' }
    | { phase: 'pick_hunter' }
    | { phase: 'wait_confirm'; hunter: Station }
    | { phase: 'close'; hunter: Station }

// Longer than any hunter takes to reply, so silence by then means nobody heard the CQ
export const CQ_RETRY_MS = 4000

function getGreeting(): string {
    const hour = new Date().getHours()
    if (hour < 12) return 'GM'
    if (hour < 17) return 'GA'
    return 'GE'
}

function normalize(s: string): string {
    return s.replace(/<BK>/gi, 'BK')
}

function charMatches(typed: string, expected: string): boolean {
    return typed === expected || (expected === '9' && typed === 'N')
}

function buildResponseText(hunter: Station, activationState: string, activationPark: string): string {
    const greeting = getGreeting()
    const state = activationState.toUpperCase()
    const rst = `5${hunter.signal ?? 9}9`
    if (hunter.park2parkID) {
        const park = activationPark.replace(/^US-/, 'K')
        return `${hunter.callsign} TU ${greeting} UR ${rst} ${rst} ${state} ${state} ${park} ${park} BK`
    }
    return `${hunter.callsign} TU ${greeting} UR ${rst} ${rst} ${state} ${state} BK`
}

export function useQsoGuide(session: ActivationSession, typedMessage: Ref<string>) {
    const phase = session.guidePhase
    let retryTimer: ReturnType<typeof setTimeout> | null = null

    function isAnyoneCalling(): boolean {
        return session.hunters.some(s => s.qsoStep === 'HUNTER_CALL')
    }

    function suggestCqAgainIfSilent(): void {
        if (retryTimer) clearTimeout(retryTimer)
        retryTimer = setTimeout(() => {
            if (phase.value.phase === 'wait_hunters' && session.hunters.length === 0) {
                phase.value = { phase: 'cq', retry: true }
            }
        }, CQ_RETRY_MS)
    }

    // Catch up with anything that happened while the guide wasn't on screen
    function syncPhase(): void {
        const p = phase.value
        const inQso = session.hunters.find(s => s.qsoStep === 'HUNTER_RST')
        if (inQso) {
            phase.value = { phase: 'close', hunter: inQso }
        } else if (session.hunters.length === 0) {
            if (p.phase !== 'cq') phase.value = { phase: 'cq' }
        } else if (p.phase === 'cq' || p.phase === 'wait_hunters') {
            if (isAnyoneCalling()) phase.value = { phase: 'pick_hunter' }
        } else if ((p.phase === 'wait_confirm' || p.phase === 'close')
            && !session.hunters.some(s => s.callsign === p.hunter.callsign)) {
            phase.value = { phase: isAnyoneCalling() ? 'pick_hunter' : 'wait_hunters' }
        }
    }
    syncPhase()

    const expectedText = computed<string>(() => {
        const p = phase.value

        if (p.phase === 'cq') {
            return `CQ CQ POTA DE ${session.record.callsign} K`
        }

        if (p.phase === 'pick_hunter') {
            const firstWord = typedMessage.value.trim().toUpperCase().split(/\s+/)[0] ?? ''
            if (!firstWord) return ''
            const matched = session.hunters.find(
                s => s.callsign.toUpperCase() === firstWord && s.qsoStep === 'HUNTER_CALL',
            )
            return matched ? buildResponseText(matched, session.record.parkState ?? '', session.record.parkReference) : ''
        }

        if (p.phase === 'close') {
            const sc = p.hunter.state.code.toUpperCase()
            return `BK TU ${sc} ${sc} 73 EE`
        }

        return ''
    })

    const hintLabel = computed<string>(() => {
        const p = phase.value

        switch (p.phase) {
            case 'cq':
                return p.retry
                    ? 'No answer yet. Call CQ again'
                    : 'Step 1: Call CQ to get hunters on the frequency'
            case 'wait_hunters':
                return 'Waiting for hunters to respond...'
            case 'pick_hunter': {
                const firstWord = typedMessage.value.trim().toUpperCase().split(/\s+/)[0] ?? ''
                const matched = firstWord
                    ? session.hunters.find(
                          s => s.callsign.toUpperCase() === firstWord && s.qsoStep === 'HUNTER_CALL',
                      )
                    : null
                if (matched) {
                    return `Working ${matched.callsign}${matched.park2parkID ? ' (P2P)' : ''}`
                }
                const calling = session.hunters.filter(s => s.qsoStep === 'HUNTER_CALL')
                if (calling.length === 0) return 'Hunters are on the way, stand by...'
                return 'Hunters calling — pick one:'
            }
            case 'wait_confirm':
                return `Waiting for ${p.hunter.callsign} to send their report...`
            default:
                return `Close the QSO with ${p.hunter.callsign}${p.hunter.park2parkID ? ' (P2P)' : ''}`
        }
    })

    // The callsigns of hunters currently in HUNTER_CALL state, shown only during
    // the pick_hunter phase when no specific hunter has been matched yet.
    const callerCallsigns = computed<string[]>(() => {
        const p = phase.value
        if (p.phase !== 'pick_hunter') return []
        const firstWord = typedMessage.value.trim().toUpperCase().split(/\s+/)[0] ?? ''
        if (firstWord) {
            const matched = session.hunters.find(
                s => s.callsign.toUpperCase() === firstWord && s.qsoStep === 'HUNTER_CALL',
            )
            if (matched) return []
        }
        return session.hunters
            .filter(s => s.qsoStep === 'HUNTER_CALL')
            .map(s => s.callsign)
    })

    function isAllGreen(typed: string): boolean {
        const expected = expectedText.value
        if (!expected) return false
        // Strip spaces before comparing so keyer inter-character timing gaps
        // (e.g. "T U" instead of "TU") don't break phase transitions.
        const t = normalize(typed.trim().toUpperCase()).replace(/\s+/g, '')
        const e = normalize(expected.toUpperCase()).replace(/\s+/g, '')
        if (t.length !== e.length) return false
        return t.split('').every((c, i) => charMatches(c, e[i] ?? ''))
    }

    function onUserSend(message: string): void {
        const p = phase.value

        if (p.phase === 'cq' && isAllGreen(message)) {
            phase.value = { phase: 'wait_hunters' }
            suggestCqAgainIfSilent()
            return
        }

        // They called again without waiting for the prompt — restart the wait
        if (p.phase === 'wait_hunters') suggestCqAgainIfSilent()

        if (p.phase === 'pick_hunter' && isAllGreen(message)) {
            const firstWord = message.trim().toUpperCase().split(/\s+/)[0] ?? ''
            const picked = session.hunters
                .find(s => s.callsign.toUpperCase() === firstWord)
            if (picked) phase.value = { phase: 'wait_confirm', hunter: picked }
            return
        }

        if (p.phase === 'close' && isAllGreen(message)) {
            const remaining = session.hunters
                .filter(s => s.callsign !== p.hunter.callsign)
            phase.value = remaining.length > 0
                ? { phase: 'wait_hunters' }
                : { phase: 'cq' }
        }
    }

    function onHunterMessage(originator: string): void {
        const p = phase.value

        // If a hunter is calling in, we must have sent CQ — advance regardless of whether
        // the guide detected the send (guards against BK normalisation gaps or timing issues)
        if (p.phase === 'wait_hunters' || p.phase === 'cq') {
            if (isAnyoneCalling()) phase.value = { phase: 'pick_hunter' }
            // The last hunter's sign-off, with nobody left on frequency
            else if (session.hunters.length === 0) phase.value = { phase: 'cq' }
            return
        }

        // Recovery: if isAllGreen failed on the exchange (e.g. keyer timing inserted an
        // extra space), the guide never advanced pick_hunter → wait_confirm. Detect this by
        // checking whether the AI service already has the hunter in HUNTER_RST state, which
        // only happens after a successful exchange start. Skip wait_confirm entirely.
        if (p.phase === 'pick_hunter') {
            const hunter = session.hunters.find(
                s => s.callsign === originator && s.qsoStep === 'HUNTER_RST',
            )
            if (hunter) phase.value = { phase: 'close', hunter }
            return
        }

        if (p.phase === 'close' && originator === p.hunter.callsign) {
            const remaining = session.hunters
                .filter(s => s.callsign !== p.hunter.callsign)
            phase.value = remaining.length > 0
                ? { phase: 'wait_hunters' }
                : { phase: 'cq' }
            return
        }

        if (p.phase === 'wait_confirm' && originator === p.hunter.callsign) {
            phase.value = { phase: 'close', hunter: p.hunter }
        }
    }

    return { phase, expectedText, hintLabel, callerCallsigns, isAllGreen, onUserSend, onHunterMessage }
}
