import { defineStore } from 'pinia'
import type { Activation, QSO, GroundTruthEntry } from '../types/activation'
import * as log from '@/session/activationRecord'
import { useSettingsStore } from './settingsStore'

const STORAGE_KEY = 'cw-pota-activations'

function load(): Activation[] {
    try {
        const raw = localStorage.getItem(STORAGE_KEY)
        return raw ? (JSON.parse(raw) as Activation[]) : []
    } catch {
        return []
    }
}

// The logbook: every saved activation. Operating one goes through ActivationSession.
export const useActivationStore = defineStore('activations', {
    state: () => ({
        activations: load(),
    }),
    getters: {
        getById: (state) => (id: string): Activation | null =>
            state.activations.find(a => a.id === id) ?? null,
        inProgress: (state): Activation[] =>
            state.activations.filter(a => a.endedAt === null),
        ended: (state): Activation[] =>
            state.activations.filter(a => a.endedAt !== null),
    },
    actions: {
        persist(): void {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(this.activations))
        },

        createActivation(parkReference: string, parkName: string, callsign: string, parkState?: string): string {
            const record = log.createActivationRecord({
                parkReference,
                parkName,
                parkState,
                callsign,
                validationMode: useSettingsStore().qsoValidation,
            })
            this.activations.push(record)
            this.persist()
            return record.id
        },

        addQso(id: string, qso: QSO): void {
            const a = this.getById(id)
            if (!a) return
            log.addQso(a, qso)
            this.persist()
        },

        addGroundTruth(id: string, entry: GroundTruthEntry): void {
            const a = this.getById(id)
            if (!a) return
            log.addGroundTruth(a, entry)
            this.persist()
        },

        deleteQso(id: string, index: number): void {
            const a = this.getById(id)
            if (!a) return
            log.deleteQso(a, index)
            this.persist()
        },

        updateActivation(id: string, fields: { parkReference?: string; parkName?: string; parkState?: string; callsign?: string }): void {
            const a = this.getById(id)
            if (!a) return
            if (fields.parkReference !== undefined) a.parkReference = fields.parkReference
            if (fields.parkName      !== undefined) a.parkName      = fields.parkName
            if (fields.parkState     !== undefined) a.parkState     = fields.parkState
            if (fields.callsign      !== undefined) a.callsign      = fields.callsign
            this.persist()
        },

        deleteActivation(id: string): void {
            this.activations = this.activations.filter(x => x.id !== id)
            this.persist()
        },
    },
})
