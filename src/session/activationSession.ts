import { effectScope, reactive, ref, watch, type Ref } from 'vue'
import type { Activation, ChatMessage, QSO } from '@/types/activation'
import type { Station } from '@/types/station'
import type { GuidePhase } from '@/composables/useQsoGuide'
import { useActivationStore } from '@/stores/activationStore'
import { HunterEngine, type HunterScript } from './hunterEngine'
import * as log from './activationRecord'

export interface SessionOptions {
    // Called after every change to the record. Leave out for a practice session
    // that lives only in memory and never reaches the logbook.
    persist?: () => void
    // Fixed hunters in place of random ones, e.g. for a tutorial
    script?: HunterScript
}

export interface StationVoice { frequency: number; wpm: number; signal?: number }

// One activation being operated: its log, its conversation and the hunters on
// frequency. Holds no app-wide state, so separate sessions can't affect each other.
export class ActivationSession {
    readonly record: Activation
    // Kept here so the guide survives leaving the page and coming back
    readonly guidePhase: Ref<GuidePhase> = ref({ phase: 'cq' })

    private readonly engine: HunterEngine
    private readonly persist: () => void
    private readonly scope = effectScope(true) // detached — outlives the page showing it
    private readonly voices = new Map<string, StationVoice>()

    constructor(record: Activation, options: SessionOptions = {}) {
        this.record = reactive(record)
        this.record.activeHunters ??= []
        this.persist = options.persist ?? (() => {})
        this.engine = new HunterEngine({
            record: this.record,
            say: (station, message) => this.receive(station, message),
            recordExchange: (entry) => {
                log.addGroundTruth(this.record, entry)
                this.persist()
            },
        }, options.script)

        // Persist whenever hunters come or go, or move to another step of the exchange
        this.scope.run(() => {
            watch(() => this.record.activeHunters, () => this.persist(), { deep: true })
        })
    }

    get messages(): ChatMessage[] { return this.record.chatHistory }
    get hunters(): Station[]      { return this.record.activeHunters ?? [] }
    get readonly(): boolean       { return this.record.endedAt !== null }

    // Transmit as the activator
    send(message: string): void {
        this.record.chatHistory.push({ originator: 'You', message })
        this.persist()
        this.engine.hear(message)
    }

    // How a station sounds. Still known after they sign off and leave the frequency.
    voiceOf(callsign: string): StationVoice | undefined {
        return this.voices.get(callsign)
    }

    addQso(qso: QSO): void                   { log.addQso(this.record, qso);           this.persist() }
    updateQso(index: number, qso: QSO): void { log.updateQso(this.record, index, qso); this.persist() }
    deleteQso(index: number): void           { log.deleteQso(this.record, index);      this.persist() }
    end(): void                              { log.endActivation(this.record);         this.persist() }
    reopen(): void                           { log.reopenActivation(this.record);      this.persist() }

    // Stop for good: replies still pending are dropped
    dispose(): void {
        this.engine.stop()
        this.scope.stop()
    }

    private receive(station: Station, message: string): void {
        this.voices.set(station.callsign, { frequency: station.frequency, wpm: station.wpm, signal: station.signal })
        this.record.chatHistory.push({ originator: station.callsign, message })
        this.persist()
    }
}

// ── The saved activation currently on the air ─────────────────────────────────

let current: ActivationSession | null = null

// Reopening the same activation (e.g. back from Preferences) returns the live session,
// so the QSO in progress carries on. Opening a different one stops the previous.
export function openSavedSession(id: string, script?: HunterScript): ActivationSession | null {
    if (current?.record.id === id) return current
    closeSavedSession()
    const store = useActivationStore()
    const record = store.getById(id)
    if (record) current = new ActivationSession(record, { persist: () => store.persist(), script })
    return current
}

export function closeSavedSession(): void {
    current?.dispose()
    current = null
}
