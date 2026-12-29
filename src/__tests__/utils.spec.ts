import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildMorseTimeline } from '@/utils/morseTimeline'
import { normalizeProsigns } from '@/utils/prosigns'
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
