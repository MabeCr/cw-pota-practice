import type { Activation, QSO, GroundTruthEntry, QsoValidationMode } from '@/types/activation'

// Everything that can happen to an activation's log, as plain functions on the record.
// They don't know about storage: saved activations and in-memory practice sessions
// share them, and whoever owns the record decides whether to persist it.

// crypto.randomUUID() requires a secure context (HTTPS/localhost).
// When the dev server is accessed via a LAN IP over plain HTTP, fall back
// to a UUID v4 built from getRandomValues(), which has no such restriction.
function generateId(): string {
    if (typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID()
    }
    const b = new Uint8Array(16)
    crypto.getRandomValues(b)
    b[6] = (b[6]! & 0x0f) | 0x40
    b[8] = (b[8]! & 0x3f) | 0x80
    const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
    return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`
}

export interface NewActivation {
    parkReference: string
    parkName: string
    parkState?: string
    callsign: string
    validationMode: QsoValidationMode
}

export function createActivationRecord(fields: NewActivation): Activation {
    return {
        id: generateId(),
        ...fields,
        startedAt: new Date().toISOString(),
        endedAt: null,
        qsoList: [],
        chatHistory: [],
        activeHunters: [],
        qsoGroundTruth: [],
    }
}

// ── Validation ────────────────────────────────────────────────────────────────

function normalizeRst(s: string): string {
    return s.toUpperCase().replace(/N/g, '9')
}

function normalizePark(ref: string): string {
    const upper = ref.trim().toUpperCase()
    if (upper.startsWith('US-')) return upper
    if (upper.startsWith('K-')) return `US-${upper.slice(2)}`
    if (/^K\d/.test(upper)) return `US-${upper.slice(1)}`
    return upper
}

function findGroundTruth(activation: Activation, callsign: string): GroundTruthEntry | undefined {
    const norm = callsign.toUpperCase()
    const entries = (activation.qsoGroundTruth ?? []).filter(g => g.callsign.toUpperCase() === norm)
    return entries[entries.length - 1]
}

// The report you send is a judgement call, so allow for some error reading the meter
const SENT_S_TOLERANCE = 2

function validate(activation: Activation, qso: QSO): QSO {
    const mistakes: string[] = []
    const gt = findGroundTruth(activation, qso.theirCall)
    if (!gt) {
        // Miscopied, or never worked
        mistakes.push('Callsign')
    } else {
        if (normalizeRst(qso.receivedRST) !== normalizeRst(gt.rst)) mistakes.push('Rcvd RST')
        if (gt.signal !== undefined) {
            const sentS = Number(normalizeRst(qso.sentRST)[1])
            if (Math.abs(sentS - gt.signal) > SENT_S_TOLERANCE) mistakes.push(`Sent RST (they were S${gt.signal})`)
        }
        if (qso.theirState.toUpperCase() !== gt.stateCode.toUpperCase()) mistakes.push('State')
        if (gt.park2parkId && normalizePark(qso.theirPark ?? '') !== normalizePark(gt.park2parkId)) mistakes.push('Park')
    }
    return { ...qso, correct: mistakes.length === 0, mistakes }
}

function annotateQso(activation: Activation, qso: QSO): QSO {
    const mode = activation.validationMode
    if (!mode || mode === 'none') return qso
    // completed: reveal only after activation has ended
    const revealed = mode === 'immediate' || activation.endedAt !== null
    return revealed ? validate(activation, qso) : { ...qso, correct: null }
}

// ── Log changes ───────────────────────────────────────────────────────────────

export function addQso(activation: Activation, qso: QSO): void {
    activation.qsoList.push(annotateQso(activation, qso))
}

export function updateQso(activation: Activation, index: number, qso: QSO): void {
    if (index < 0 || index >= activation.qsoList.length) return
    activation.qsoList[index] = annotateQso(activation, qso)
}

export function deleteQso(activation: Activation, index: number): void {
    if (index < 0 || index >= activation.qsoList.length) return
    activation.qsoList.splice(index, 1)
}

export function addGroundTruth(activation: Activation, entry: GroundTruthEntry): void {
    activation.qsoGroundTruth = [...(activation.qsoGroundTruth ?? []), entry]
}

export function endActivation(activation: Activation): void {
    activation.endedAt = new Date().toISOString()
    if (activation.validationMode !== 'completed') return
    // Reveal the QSOs still pending (null); undefined means they were never validated
    activation.qsoList = activation.qsoList.map(qso =>
        qso.correct === null ? validate(activation, qso) : qso
    )
}

export function reopenActivation(activation: Activation): void {
    activation.endedAt = null
}
