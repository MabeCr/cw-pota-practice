import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import type { Station } from '@/types/station'
import type { Activation, ChatMessage } from '@/types/activation'
import type { QsoSteps } from '@/constants/qsoStates'

// The current session is a module-level singleton, so load fresh copies per test
async function setup() {
    const { ActivationSession, openSavedSession } = await import('@/session/activationSession')
    const { createActivationRecord } = await import('@/session/activationRecord')
    const { TUTORIAL_SCRIPT } = await import('@/session/tutorialScript')
    const { useActivationStore } = await import('@/stores/activationStore')
    const { useSettingsStore } = await import('@/stores/settingsStore')
    const { useQsoGuide, CQ_RETRY_MS } = await import('@/composables/useQsoGuide')
    const activations = useActivationStore()
    let session: InstanceType<typeof ActivationSession>

    function create(hunters: Station[] = [], chatHistory: ChatMessage[] = []): string {
        const id = activations.createActivation('US-1940', 'Caesar Creek State Park', 'N8TST', 'OH')
        Object.assign(activations.getById(id)!, { activeHunters: hunters, chatHistory })
        activations.persist()
        return id
    }
    function open(id: string) {
        session = openSavedSession(id)!
        return session
    }
    // Sends as the activator, then waits out the hunters' reply delay
    async function send(text: string, waitMs = 2100) {
        session.send(text)
        await vi.advanceTimersByTimeAsync(waitMs)
    }
    const heard = () => session.messages.filter(m => m.originator !== 'You')
    const guide = () => useQsoGuide(session, ref(''))
    const saved = (id: string): Activation =>
        JSON.parse(localStorage.getItem('cw-pota-activations')!).find((a: Activation) => a.id === id)
    return {
        activations, settings: useSettingsStore(), create, open, send, heard, guide, saved,
        ActivationSession, createActivationRecord, TUTORIAL_SCRIPT, CQ_RETRY_MS,
    }
}

function hunter(callsign: string, qsoStep: QsoSteps = 'HUNTER_CALL'): Station {
    return { callsign, qsoStep, state: { code: 'OH', name: 'Ohio' }, park2parkID: null, frequency: 600, wpm: 20 }
}

beforeEach(() => {
    vi.resetModules()
    vi.useFakeTimers()
    // High enough that no random keying errors are injected
    vi.spyOn(Math, 'random').mockReturnValue(0.9)
    localStorage.clear()
    setActivePinia(createPinia())
})

afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
})

describe('hunters', () => {
    it('completes a full QSO', async () => {
        const t = await setup()
        t.settings.setHunterCount(1)
        const id = t.create()
        t.open(id)
        await t.send('CQ CQ POTA DE N8TST K')
        const call = t.heard()[0]!.originator
        await t.send(`${call} TU UR 599 599 OH OH <BK>`)
        expect(t.heard()[1]!.message).toMatch(/^<BK> TU UR/)
        await t.send('<BK> TU 73 EE')
        expect(t.heard()[2]!.message).toBe('EE')
        expect(t.open(id).hunters).toHaveLength(0)
    })

    it('stay silent when another hunter is addressed, even without BK', async () => {
        const t = await setup()
        t.open(t.create([hunter('W8OHX'), hunter('N9ABC')]))
        await t.send('N9ABC TU UR 599 599 OH OH')
        expect(t.heard().map(m => m.originator)).toEqual(['N9ABC'])
    })

    it('still answer a partial call', async () => {
        const t = await setup()
        t.open(t.create([hunter('W8OHX'), hunter('N9ABC')]))
        await t.send('N9?')
        expect(t.heard().map(m => m.message)).toEqual(['N9ABC'])
    })

    it.each(['?', 'AGN', 'AGN?', 'PSE AGN', '<BK> AGN? <BK>', 'RPT'])('repeat on "%s"', async (request) => {
        const t = await setup()
        t.open(t.create([hunter('W1AW')]))
        await t.send('W1AW 599 OH <BK>')
        await t.send(request)
        const heard = t.heard()
        expect(heard).toHaveLength(2)
        expect(heard[1]!.message).toBe(heard[0]!.message)
    })
})

describe('leaving mid-exchange', () => {
    it('keeps the reply that lands while away, and ? still works', async () => {
        const t = await setup()
        const id = t.create([hunter('W1AW'), hunter('N9ABC')])
        t.open(id)
        await t.send('W1AW 599 OH <BK>') // no view mounted: nothing else saves the chat
        expect(t.saved(id).chatHistory.map(m => m.originator)).toEqual(['You', 'W1AW'])
        t.open(id)
        await t.send('?')
        expect(t.heard().map(m => m.originator)).toEqual(['W1AW', 'W1AW'])
    })

    it('drops pending replies when switching to a different activation', async () => {
        const t = await setup()
        const a = t.create([hunter('W1AW')])
        const b = t.create()
        t.open(a)
        await t.send('W1AW 599 OH <BK>', 100)
        t.open(b)
        await vi.advanceTimersByTimeAsync(3000)
        expect(t.open(b).messages).toHaveLength(0)
        // Back in the first one, the exchange can be sent again
        t.open(a)
        await t.send('W1AW 599 OH <BK>')
        expect(t.heard()).toHaveLength(1)
    })

    it('restores the QSO in progress after a refresh', async () => {
        const t = await setup()
        const id = t.create(
            [hunter('N9ABC'), hunter('W1AW', 'HUNTER_RST')],
            [{ originator: 'W1AW', message: '<BK> UR 5NN OH <BK>' }],
        )
        t.open(id)
        await t.send('AGN?')
        expect(t.heard().map(m => m.message)).toEqual(['<BK> UR 5NN OH <BK>', '<BK> UR 5NN OH <BK>'])
    })
})

describe('separate sessions', () => {
    const fields = {
        parkReference: 'US-1940', parkName: 'Caesar Creek State Park', parkState: 'OH',
        callsign: 'N8TST', validationMode: 'immediate' as const,
    }

    it('runs a scripted QSO in memory without touching the logbook', async () => {
        const t = await setup()
        const setItem = vi.spyOn(Storage.prototype, 'setItem')
        const session = new t.ActivationSession(t.createActivationRecord(fields), { script: t.TUTORIAL_SCRIPT })
        for (const text of ['CQ POTA', 'N9MET UR 599 OH <BK>', '<BK> TU 73 EE', 'CQ POTA']) {
            session.send(text)
            await vi.advanceTimersByTimeAsync(1000)
        }
        expect(session.messages.filter(m => m.originator !== 'You').map(m => m.message)).toEqual([
            'N9MET', '<BK> TU UR 5NN 5NN OH OH <BK>', 'EE', 'P2P KM4BE',
        ])
        session.addQso({ date: '', theirCall: 'N9MET', sentRST: '599', receivedRST: '5NN', theirState: 'OH' })
        expect(session.record.qsoList[0]!.correct).toBe(true)
        expect(t.activations.activations).toHaveLength(0)
        expect(setItem).not.toHaveBeenCalled()
    })

    it('keeps two sessions independent', async () => {
        const t = await setup()
        const a = t.open(t.create([hunter('W1AW')]))
        const b = new t.ActivationSession(t.createActivationRecord(fields), { script: t.TUTORIAL_SCRIPT })
        a.send('W1AW 599 OH <BK>')
        b.send('CQ POTA')
        await vi.advanceTimersByTimeAsync(2100)
        expect(a.messages.map(m => m.originator)).toEqual(['You', 'W1AW'])
        expect(b.messages.map(m => m.originator)).toEqual(['You', 'N9MET'])
    })

    it('saves hunter progress, and remembers how a hunter sounds after they leave', async () => {
        const t = await setup()
        const id = t.create([hunter('W1AW')])
        const session = t.open(id)
        await t.send('W1AW 599 OH <BK>')
        await nextTick()
        expect(t.saved(id).activeHunters![0]!.qsoStep).toBe('HUNTER_RST')
        await t.send('73')
        await nextTick()
        expect(t.saved(id).activeHunters).toEqual([])
        expect(session.voiceOf('W1AW')).toEqual({ frequency: 600, wpm: 20 })
    })
})

describe('guide', () => {
    it('uses the new callsign as soon as the activation is edited', async () => {
        const t = await setup()
        const id = t.create()
        t.open(id)
        const g = t.guide()
        t.activations.updateActivation(id, { callsign: 'W1AW' })
        expect(g.expectedText.value).toBe('CQ CQ POTA DE W1AW K')
    })

    it('suggests CQ again when nobody answers', async () => {
        const t = await setup()
        t.settings.setRealisticCq(true)
        t.settings.setHunterCount(1)
        const id = t.create()
        t.open(id)
        const g = t.guide()
        g.onUserSend('CQ CQ POTA DE N8TST K')
        await t.send('CQ CQ POTA DE N8TST K', 1000)
        expect(g.phase.value.phase).toBe('wait_hunters')
        await vi.advanceTimersByTimeAsync(t.CQ_RETRY_MS)
        expect(g.hintLabel.value).toMatch(/again/)
        expect(g.expectedText.value).toBe('CQ CQ POTA DE N8TST K')
    })

    it('returns to CQ after the last hunter signs off', async () => {
        const t = await setup()
        const id = t.create()
        t.open(id)
        const g = t.guide()
        g.onHunterMessage('W1AW')
        expect(g.phase.value.phase).toBe('cq')
    })

    it('starts over for a new activation at the same park', async () => {
        const t = await setup()
        const a = t.create()
        const b = t.create()
        t.open(a)
        t.guide().onUserSend('CQ CQ POTA DE N8TST K')
        t.open(b)
        expect(t.guide().phase.value.phase).toBe('cq')
    })

    it('catches up with a reply that arrived while away', async () => {
        const t = await setup()
        const id = t.create([hunter('W1AW')])
        t.open(id)
        const g = t.guide()
        g.phase.value = { phase: 'wait_confirm', hunter: hunter('W1AW') }
        await t.send('W1AW 599 OH <BK>')
        expect(t.guide().phase.value.phase).toBe('close')
    })
})

describe('validation', () => {
    const qso = (theirCall: string, receivedRST = '599') =>
        ({ date: '', theirCall, sentRST: '599', receivedRST, theirState: 'OH' })
    const truth = { callsign: 'W1AW', rst: '5NN', stateCode: 'OH', park2parkId: null }

    it('marks a miscopied callsign wrong immediately', async () => {
        const t = await setup()
        t.settings.setQsoValidation('immediate')
        const id = t.create()
        t.activations.addGroundTruth(id, truth)
        t.activations.addQso(id, qso('W1AX'))
        t.activations.addQso(id, qso('W1AW', '5NN'))
        expect(t.activations.getById(id)!.qsoList.map(q => q.correct)).toEqual([false, true])
    })

    it('reveals a miscopied callsign only when the activation ends', async () => {
        const t = await setup()
        t.settings.setQsoValidation('completed')
        const id = t.create()
        t.activations.addGroundTruth(id, truth)
        t.activations.addQso(id, qso('W1AX'))
        expect(t.activations.getById(id)!.qsoList[0]!.correct).toBeNull()
        t.open(id).end()
        expect(t.activations.getById(id)!.qsoList[0]!.correct).toBe(false)
    })
})
