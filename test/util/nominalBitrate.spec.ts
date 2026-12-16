import { describe, expect, it } from 'vitest'
import {
  bitrateMismatch,
  formatBitrateMismatch,
  kvaserBusTiming,
  kvaserClassicQuantaError,
  kvaserNominalTiming,
  nominalBitrateHz,
  planNominalUpdate,
  prescalerForRequestedRate,
  type CanBitrate
} from '../../src/main/share/can'

function row(partial: Partial<CanBitrate>): CanBitrate {
  return {
    freq: 0,
    timeSeg1: 25,
    timeSeg2: 6,
    sjw: 1,
    preScaler: 2,
    clock: '16',
    ...partial
  }
}

describe('nominalBitrateHz', () => {
  it('matches the device-table baudrate for the CTIS Kvaser timing', () => {
    expect(nominalBitrateHz(row({ freq: 500000 }))).toBe(250000)
    expect(nominalBitrateHz(row({ preScaler: 1, freq: 250000 }))).toBe(500000)
  })

  it('uses the nominal clock for a CAN FD data-phase row', () => {
    expect(nominalBitrateHz(row({ clock: '80', preScaler: 4, timeSeg1: 7, timeSeg2: 2 }), 16)).toBe(
      400000
    )
  })
})

describe('bitrate validation', () => {
  it.each(['', '  ', 'bad', 0, -1, NaN, Infinity])('rejects invalid frequency %j', (freq) => {
    const mismatch = bitrateMismatch(row({ freq: freq as number }))
    expect(mismatch).toBeDefined()
    expect(formatBitrateMismatch('Vector', mismatch!)).toMatch(/positive/)
  })

  it('validates the FD data rate against the arbitration clock', () => {
    const data = row({ clock: '16', timeSeg1: 7, timeSeg2: 2, preScaler: 4, freq: 2000000 })
    expect(bitrateMismatch(data, 80)).toBeUndefined()
    expect(bitrateMismatch({ ...data, freq: 0 }, 80)).toEqual({
      frequencyHz: 0,
      timingHz: 2000000
    })
  })
})

describe('kvaserBusTiming', () => {
  it('preserves FD arbitration and limits only classic Leaf Light channels', () => {
    const arb = row({ clock: '80', preScaler: 4, timeSeg1: 31, timeSeg2: 8, sjw: 4, freq: 500000 })
    const expected = { freq: 500000, tseg1: 31, tseg2: 8, sjw: 4 }
    expect(kvaserNominalTiming(arb, true, 'Kvaser Leaf Light v2')).toEqual(expected)
    expect(kvaserNominalTiming(arb, false, 'Kvaser Leaf Pro HS v2')).toEqual(expected)
    expect(
      kvaserNominalTiming(row({ freq: 250000 }), false, 'Kvaser Leaf Light v2 (Channel 0)')
    ).toEqual({ freq: 250000, tseg1: 12, tseg2: 3, sjw: 1 })
  })

  it('only rejects unfittable timing when the Leaf Light limit applies', () => {
    const long = row({ clock: '17', timeSeg1: 13, timeSeg2: 3, freq: 500000 })
    expect(() => kvaserNominalTiming(long, false, 'Kvaser Leaf Light v2')).toThrow(/16/)
    expect(kvaserNominalTiming(long, true, 'Kvaser Leaf Light v2').tseg1).toBe(13)
  })

  it('keeps 250 kbit/s and shortens the CTIS 32-quanta setting to 16', () => {
    expect(kvaserBusTiming(row({ freq: 500000 }))).toEqual({
      freq: 250000,
      tseg1: 12,
      tseg2: 3,
      sjw: 1
    })
  })

  it('keeps 500 kbit/s when the clock changes from 16 MHz to 80 MHz', () => {
    const quanta = 13 + 2 + 1
    expect(prescalerForRequestedRate(80, 500000, quanta)).toBe(10)
    expect(
      nominalBitrateHz(row({ clock: '80', preScaler: 10, timeSeg1: 13, timeSeg2: 2, freq: 500000 }))
    ).toBe(500000)
  })

  it('changes only the prescaler when the requested rate is not an exact timing step', () => {
    expect(prescalerForRequestedRate(16, 220000, 16)).toBe(5)
    expect(prescalerForRequestedRate(16, 400000, 16)).toBe(3)
    expect(
      nominalBitrateHz(row({ clock: '16', preScaler: 5, timeSeg1: 13, timeSeg2: 2, freq: 220000 }))
    ).toBe(200000)
    expect(
      nominalBitrateHz(row({ clock: '16', preScaler: 3, timeSeg1: 13, timeSeg2: 2, freq: 400000 }))
    ).toBe(333333)
  })

  it('reports a Vector frequency that does not match its timing', () => {
    expect(
      bitrateMismatch(row({ clock: '16', preScaler: 2, timeSeg1: 13, timeSeg2: 2, freq: 250000 }))
    ).toEqual({ timingHz: 500000, frequencyHz: 250000 })
    expect(
      bitrateMismatch(row({ clock: '16', preScaler: 4, timeSeg1: 12, timeSeg2: 3, freq: 250000 }))
    ).toBeUndefined()
  })

  it('does not shorten a CAN FD data-phase timing that already divides the clock', () => {
    expect(
      kvaserBusTiming(
        row({ clock: '80', preScaler: 2, timeSeg1: 15, timeSeg2: 4, freq: 2000000, sjw: 1 }),
        80,
        { limitQuanta: false }
      )
    ).toEqual({ freq: 2000000, tseg1: 15, tseg2: 4, sjw: 1 })
  })

  it('leaves a 16-quanta 500 kbit/s setting unchanged', () => {
    expect(kvaserBusTiming(row({ timeSeg1: 13, timeSeg2: 2, preScaler: 2, freq: 250000 }))).toEqual(
      {
        freq: 500000,
        tseg1: 13,
        tseg2: 2,
        sjw: 1
      }
    )
  })

  it('rejects a classic timing that still cannot fit in 16 quanta', () => {
    const timing = kvaserBusTiming(row({ preScaler: 3, timeSeg1: 25, timeSeg2: 6, freq: 500000 }))
    expect(timing.tseg1 + timing.tseg2 + 1).toBeGreaterThan(16)
    expect(kvaserClassicQuantaError(timing.tseg1, timing.tseg2)).toMatch(/16/)
    const fitted = kvaserBusTiming(row({ freq: 500000 }))
    expect(kvaserClassicQuantaError(fitted.tseg1, fitted.tseg2)).toBeUndefined()
  })
})

describe('planNominalUpdate', () => {
  it('keeps a saved frequency while the form is loading', () => {
    const saved = planNominalUpdate({
      held: true,
      clockMHz: 16,
      prev: ['80', 10, 13, 2, 500000],
      next: ['16', 2, 13, 2, 250000]
    })
    expect(saved).toEqual({ holdEcho: false })
    const opened = planNominalUpdate({
      held: false,
      clockMHz: 16,
      prev: ['80', 10, 13, 2, 500000],
      next: ['16', 2, 13, 2, 250000]
    })
    expect(opened.nominalFreq).toBe(500000)
  })

  it('changes the prescaler for a typed rate and does not write that rate back', () => {
    for (const [typed, prescaler] of [
      [220000, 5],
      [400000, 3]
    ] as const) {
      const plan = planNominalUpdate({
        held: false,
        clockMHz: 16,
        prev: ['16', 2, 13, 2, 500000],
        next: ['16', 2, 13, 2, typed]
      })
      expect(plan.nominalPrescaler).toBe(prescaler)
      expect(plan.nominalFreq).toBeUndefined()
      expect(plan.holdEcho).toBe(true)
      const echo = planNominalUpdate({
        held: true,
        clockMHz: 16,
        prev: ['16', 2, 13, 2, typed],
        next: ['16', prescaler, 13, 2, typed]
      })
      expect(echo.nominalFreq).toBeUndefined()
      expect(echo.nominalPrescaler).toBeUndefined()
    }
  })

  it('updates the frequency when the user edits the timing', () => {
    const plan = planNominalUpdate({
      held: false,
      clockMHz: 16,
      prev: ['16', 2, 13, 2, 500000],
      next: ['16', 4, 12, 3, 500000]
    })
    expect(plan.nominalFreq).toBe(250000)
    expect(plan.holdEcho).toBe(false)
  })

  it('keeps a typed CAN FD data rate when the prescaler is rounded', () => {
    const typed = planNominalUpdate({
      held: false,
      clockMHz: 80,
      prev: ['80', 10, 13, 2, 500000, 4, 7, 2, 2000000],
      next: ['80', 10, 13, 2, 500000, 4, 7, 2, 1500000]
    })
    expect(typed.fdPrescaler).toBe(5)
    expect(typed.fdFreq).toBeUndefined()
    const echo = planNominalUpdate({
      held: true,
      clockMHz: 80,
      prev: ['80', 10, 13, 2, 500000, 4, 7, 2, 1500000],
      next: ['80', 10, 13, 2, 500000, 5, 7, 2, 1500000]
    })
    expect(echo.fdFreq).toBeUndefined()
    const mismatch = bitrateMismatch(
      row({ clock: '16', preScaler: 2, timeSeg1: 13, timeSeg2: 2, freq: 250000 })
    )
    expect(formatBitrateMismatch('Kvaser', mismatch!)).toContain('250000')
    expect(formatBitrateMismatch('Kvaser', mismatch!)).toContain('500000')
  })
})
