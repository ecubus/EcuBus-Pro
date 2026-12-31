import { describe, expect, it } from 'vitest'
import {
  CORTEXCAN_CLOCK_MHZ,
  cortexcanBitrateToTiming,
  cortexcanTiming
} from '../../src/main/docan/cortexcan/timing'
import type { CanBaseInfo, CanBitrate } from '../../src/main/share/can'

const bitrate = (overrides: Partial<CanBitrate> = {}): CanBitrate => ({
  sjw: 1,
  timeSeg1: 15,
  timeSeg2: 4,
  preScaler: 12,
  freq: 500000,
  clock: String(CORTEXCAN_CLOCK_MHZ),
  ...overrides
})

const info = (overrides: Partial<CanBaseInfo> = {}): CanBaseInfo => ({
  id: 'id',
  name: 'CORTEXCAN_0',
  handle: 'path|0',
  vendor: 'cortexcan',
  canfd: false,
  bitrate: bitrate(),
  ...overrides
})

describe('CortexCAN timing conversion', () => {
  it('maps the default 500 kbit/s timing to 80% sample point', () => {
    expect(cortexcanBitrateToTiming(bitrate(), 'nominal')).toEqual({
      bitrate: 500000,
      samplePermille: 800,
      sjwPermille: 50
    })
  })

  it('maps CAN FD data timing independently', () => {
    const fd = bitrate({ sjw: 1, timeSeg1: 11, timeSeg2: 3, preScaler: 4, freq: 2000000 })
    expect(cortexcanBitrateToTiming(fd, 'data')).toEqual({
      bitrate: 2000000,
      samplePermille: 800,
      sjwPermille: 67
    })
    expect(cortexcanTiming(info({ canfd: true, bitrate: bitrate(), bitratefd: fd }))).toEqual({
      nominal: 500000,
      nominalSample: 800,
      nominalSjw: 50,
      data: 2000000,
      dataSample: 800,
      dataSjw: 67
    })
  })

  it('supports the 8 Mbit/s data phase timing used by the solver', () => {
    const fd = bitrate({ sjw: 1, timeSeg1: 3, timeSeg2: 1, preScaler: 3, freq: 8000000 })
    expect(cortexcanBitrateToTiming(fd, 'data')).toEqual({
      bitrate: 8000000,
      samplePermille: 800,
      sjwPermille: 200
    })
  })

  it('ignores a stale data bitrate when CAN FD is disabled', () => {
    expect(cortexcanTiming(info({ canfd: false, bitratefd: bitrate({ clock: '80' }) }))).toEqual({
      nominal: 500000,
      nominalSample: 800,
      nominalSjw: 50,
      data: 0,
      dataSample: 0,
      dataSjw: 0
    })
  })

  it('requires a data bitrate when CAN FD is enabled', () => {
    expect(() => cortexcanTiming(info({ canfd: true }))).toThrow(/data bitrate is missing/)
  })

  it('rejects a clock other than the fixed 120 MHz FDCAN clock', () => {
    expect(() => cortexcanBitrateToTiming(bitrate({ clock: '80' }), 'nominal')).toThrow(
      /clock must be 120 MHz/
    )
  })

  it('rejects frequency that does not match the timing fields', () => {
    expect(() => cortexcanBitrateToTiming(bitrate({ freq: 250000 }), 'nominal')).toThrow(
      /does not match bit timing/
    )
  })

  it('rejects nominal and data bitrates outside firmware limits', () => {
    expect(() =>
      cortexcanTiming(
        info({ bitrate: bitrate({ timeSeg1: 15, timeSeg2: 4, preScaler: 6, freq: 1000000 }) })
      )
    ).not.toThrow()
    const slow = bitrate({ sjw: 1, timeSeg1: 15, timeSeg2: 4, preScaler: 1200, freq: 5000 })
    expect(() => cortexcanTiming(info({ bitrate: slow }))).toThrow(/nominal bitrate/)
    const fastData = bitrate({ sjw: 1, timeSeg1: 3, timeSeg2: 1, preScaler: 2, freq: 12000000 })
    expect(() =>
      cortexcanTiming(info({ bitrate: bitrate(), canfd: true, bitratefd: fastData }))
    ).toThrow(/data bitrate/)
  })

  it('rejects sample points outside 50%..95%', () => {
    expect(() =>
      cortexcanBitrateToTiming(
        bitrate({
          sjw: 1,
          timeSeg1: 2,
          timeSeg2: 8,
          preScaler: 1,
          freq: Math.round(120000000 / 11)
        }),
        'nominal'
      )
    ).toThrow(/sample point/)
  })
})
