import { describe, expect, it } from 'vitest'
import {
  bitrateMismatch,
  kvaserBusTiming,
  nominalBitrateHz,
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

describe('kvaserBusTiming', () => {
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
})
