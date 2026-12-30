import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildMorseTimeline } from '@/utils/morseTimeline'
import { normalizeProsigns } from '@/utils/prosigns'
import { bandpassKernel, passband, FILTER_WIDE } from '@/audio/receiver'
import { answerChance, peakToSignal, signalToGain } from '@/audio/signal'
import { useQsoUtils } from '@/composables/useQsoUtils'

describe('buildMorseTimeline', () => {
    it('times PARIS plus a word gap at exactly 50 dits', () => {
        const dit = 1.2 / 20
        expect(buildMorseTimeline('PARIS', 20).duration + 7 * dit).toBeCloseTo(50 * dit)
    })

    it('reveals a character only when its last element has finished', () => {
        const { elements, reveals, duration } = buildMorseTimeline('E T', 20)
        expect(reveals.map(r => r.length)).toEqual([1, 3])
        expect(reveals[0]!.time).toBeCloseTo(elements[0]!.duration)
        expect(reveals[1]!.time).toBe(duration)
    })

    it('reveals a prosign as one unit', () => {
        expect(buildMorseTimeline('<BK> E', 20).reveals.map(r => r.length)).toEqual([4, 6])
    })
})

describe('normalizeProsigns', () => {
    it('handles both typed and keyed BK', () => {
        expect(normalizeProsigns('BK TU <BK>')).toBe('<BK> TU <BK>')
        expect(normalizeProsigns('W1BK')).toBe('W1BK')
    })
})

describe('receiver filter', () => {
    const RATE = 48000
    // Gain of the filter at one frequency, in dB
    function response(width: number, center: number, freq: number): number {
        const kernel = bandpassKernel(RATE, ...passband({ width, center }))
        let re = 0, im = 0
        kernel.forEach((k, n) => {
            re += k * Math.cos(2 * Math.PI * freq * n / RATE)
            im += k * Math.sin(2 * Math.PI * freq * n / RATE)
        })
        return 20 * Math.log10(Math.hypot(re, im))
    }

    it('passes a station on pitch at full strength at every width', () => {
        for (const width of [FILTER_WIDE, 500, 250, 100]) expect(response(width, 600, 600)).toBeCloseTo(0, 0)
    })

    it('removes a neighbour outside a narrow filter but keeps it when wide', () => {
        expect(response(100, 600, 700)).toBeLessThan(-50)
        expect(response(FILTER_WIDE, 600, 700)).toBeCloseTo(0, 1)
    })
})

describe('signal scale', () => {
    it('the meter reads back the strength a station was given', () => {
        for (let s = 1; s <= 9; s++) expect(peakToSignal(signalToGain(s))).toBeCloseTo(s)
        expect(peakToSignal(0)).toBe(0)
    })

    it('everyone hears 100 W and some hear 5 W', () => {
        expect(answerChance(100)).toBe(1)
        expect(answerChance(5)).toBeCloseTo(0.4)
    })
})

describe('validateRST', () => {
    const { validateRST } = useQsoUtils()
    it.each(['599', '5NN', '5nn', '57N', '339'])('accepts %s', v => expect(validateRST(v)).toBe(true))
    it.each(['N99', '59', '5999', '509'])('rejects %s', v => expect(validateRST(v)).toBe(false))
})

describe('saved volume', () => {
    beforeEach(() => { vi.resetModules(); localStorage.clear() })

    it.each([['0', 0], ['0.35', 0.35], [null, 0.8], ['junk', 0.8]])('%s loads as %s', async (saved, expected) => {
        if (saved !== null) localStorage.setItem('cw-pota-volume', saved)
        const { useMorse } = await import('@/composables/useMorse')
        expect(useMorse().volume.value).toBe(expected)
    })
})
