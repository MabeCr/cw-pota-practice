import { ref, computed, type Ref } from 'vue'
import { getConversationAiService } from '@/services/conversationAiService'
import type { Station } from '@/types/station'

export type GuidePhase =
    | { phase: 'cq'; retry?: boolean }
    | { phase: 'wait_hunters' }
    | { phase: 'pick_hunter' }
    | { phase: 'wait_confirm'; hunter: Station }
    | { phase: 'close'; hunter: Station }

// Module-level — persists across component unmount/remount (e.g. navigating to
// Preferences and back). Reset when the activation context changes.
const _phase = ref<GuidePhase>({ phase: 'cq' })
let _activationId = ''

// Longer than any hunter takes to reply, so silence by then means nobody heard the CQ
export const CQ_RETRY_MS = 4000
let _retryTimer: ReturnType<typeof setTimeout> | null = null

function activeStations(): Station[] {
    return getConversationAiService().getActiveStations()
}

function isAnyoneCalling(): boolean {
    return activeStations().some(s => s.qsoStep === 'HUNTER_CALL')
}

function suggestCqAgainIfSilent(): void {
    if (_retryTimer) clearTimeout(_retryTimer)
    _retryTimer = setTimeout(() => {
        if (_phase.value.phase === 'wait_hunters' && activeStations().length === 0) {
            _phase.value = { phase: 'cq', retry: true }
        }
    }, CQ_RETRY_MS)
}

// Catch up with anything that happened while the guide wasn't on screen
function syncPhase(): void {
    const p = _phase.value
    const stations = activeStations()
    const inQso = stations.find(s => s.qsoStep === 'HUNTER_RST')
    if (inQso) {
        _phase.value = { phase: 'close', hunter: inQso }
    } else if (stations.length === 0) {
        if (p.phase !== 'cq') _phase.value = { phase: 'cq' }
    } else if (p.phase === 'cq' || p.phase === 'wait_hunters') {
        if (isAnyoneCalling()) _phase.value = { phase: 'pick_hunter' }
    } else if ((p.phase === 'wait_confirm' || p.phase === 'close')
        && !stations.some(s => s.callsign === p.hunter.callsign)) {
        _phase.value = { phase: isAnyoneCalling() ? 'pick_hunter' : 'wait_hunters' }
    }
}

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
    if (hunter.park2parkID) {
        const park = activationPark.replace(/^US-/, 'K')
        return `${hunter.callsign} TU ${greeting} UR 599 599 ${state} ${state} ${park} ${park} BK`
    }
    return `${hunter.callsign} TU ${greeting} UR 599 599 ${state} ${state} BK`
}

export function useQsoGuide(
    activationId: string,
    activationCallsign: string,
    activationState: string,
    activationPark: string,
    typedMessage: Ref<string>,
) {
    // Reset the guide when a different activation is loaded, but preserve state
    // across same-activation navigations (e.g. switching to Preferences and back).
    if (activationId !== _activationId) {
        _activationId = activationId
        _phase.value = { phase: 'cq' }
    }
    syncPhase()
    const phase = _phase

    const expectedText = computed<string>(() => {
        const p = phase.value
        const ai = getConversationAiService()

        if (p.phase === 'cq') {
            return `CQ CQ POTA DE ${activationCallsign} K`
        }

        if (p.phase === 'pick_hunter') {
            const firstWord = typedMessage.value.trim().toUpperCase().split(/\s+/)[0] ?? ''
            if (!firstWord) return ''
            const matched = ai.getActiveStations().find(
                s => s.callsign.toUpperCase() === firstWord && s.qsoStep === 'HUNTER_CALL',
            )
            return matched ? buildResponseText(matched, activationState, activationPark) : ''
        }

        if (p.phase === 'close') {
            const sc = p.hunter.state.code.toUpperCase()
            return `BK TU ${sc} ${sc} 73 EE`
        }

        return ''
    })

    const hintLabel = computed<string>(() => {
        const p = phase.value
        const ai = getConversationAiService()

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
                    ? ai.getActiveStations().find(
                          s => s.callsign.toUpperCase() === firstWord && s.qsoStep === 'HUNTER_CALL',
                      )
                    : null
                if (matched) {
                    return `Working ${matched.callsign}${matched.park2parkID ? ' (P2P)' : ''}`
                }
                const calling = ai.getActiveStations().filter(s => s.qsoStep === 'HUNTER_CALL')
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
        const ai = getConversationAiService()
        const firstWord = typedMessage.value.trim().toUpperCase().split(/\s+/)[0] ?? ''
        if (firstWord) {
            const matched = ai.getActiveStations().find(
                s => s.callsign.toUpperCase() === firstWord && s.qsoStep === 'HUNTER_CALL',
            )
            if (matched) return []
        }
        return ai.getActiveStations()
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
            const picked = getConversationAiService().getActiveStations()
                .find(s => s.callsign.toUpperCase() === firstWord)
            if (picked) phase.value = { phase: 'wait_confirm', hunter: picked }
            return
        }

        if (p.phase === 'close' && isAllGreen(message)) {
            const remaining = getConversationAiService().getActiveStations()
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
            else if (activeStations().length === 0) phase.value = { phase: 'cq' }
            return
        }

        // Recovery: if isAllGreen failed on the exchange (e.g. keyer timing inserted an
        // extra space), the guide never advanced pick_hunter → wait_confirm. Detect this by
        // checking whether the AI service already has the hunter in HUNTER_RST state, which
        // only happens after a successful exchange start. Skip wait_confirm entirely.
        if (p.phase === 'pick_hunter') {
            const hunter = getConversationAiService().getActiveStations().find(
                s => s.callsign === originator && s.qsoStep === 'HUNTER_RST',
            )
            if (hunter) phase.value = { phase: 'close', hunter }
            return
        }

        if (p.phase === 'close' && originator === p.hunter.callsign) {
            const remaining = getConversationAiService().getActiveStations()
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
