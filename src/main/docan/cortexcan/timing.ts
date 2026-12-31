import { CanBaseInfo, CanBitrate, CORTEXCAN_NAME, nominalBitrateHz } from '../../share/can'
import type { CortexCanTiming } from './native'

export const CORTEXCAN_CLOCK_MHZ = 120
export const CORTEXCAN_MIN_NOMINAL_BITRATE = 10000
export const CORTEXCAN_MAX_NOMINAL_BITRATE = 1000000
export const CORTEXCAN_MIN_DATA_BITRATE = 100000
export const CORTEXCAN_MAX_DATA_BITRATE = 10000000

export interface PhaseTiming {
  bitrate: number
  samplePermille: number
  sjwPermille: number
}

/**
 * Convert EcuBus bit-timing fields to the CortexCAN START timing request.
 * CortexCAN derives its own prescaler/TSEG from these values on the 120 MHz FDCAN clock.
 */
export function cortexcanBitrateToTiming(bitrate: CanBitrate, label: string): PhaseTiming {
  if (!bitrate) throw new Error(`${CORTEXCAN_NAME} ${label} bitrate is missing`)
  const clock = Number(bitrate.clock)
  if (clock !== CORTEXCAN_CLOCK_MHZ) {
    throw new Error(
      `${CORTEXCAN_NAME} ${label} clock must be ${CORTEXCAN_CLOCK_MHZ} MHz, got ${bitrate.clock ?? 'undefined'}`
    )
  }
  const tseg1 = Number(bitrate.timeSeg1)
  const tseg2 = Number(bitrate.timeSeg2)
  const preScaler = Number(bitrate.preScaler)
  const sjw = Number(bitrate.sjw)
  if (
    !Number.isInteger(tseg1) ||
    !Number.isInteger(tseg2) ||
    !Number.isInteger(preScaler) ||
    !Number.isFinite(sjw) ||
    tseg1 < 1 ||
    tseg2 < 1 ||
    preScaler < 1 ||
    sjw < 1
  ) {
    throw new Error(`${CORTEXCAN_NAME} ${label} bit timing has invalid segment values`)
  }
  const quanta = tseg1 + tseg2 + 1
  const rate = nominalBitrateHz(bitrate, CORTEXCAN_CLOCK_MHZ)
  if (!Number.isFinite(rate) || rate <= 0) {
    throw new Error(`${CORTEXCAN_NAME} ${label} bitrate is invalid`)
  }
  const requested = Number(bitrate.freq)
  if (Number.isFinite(requested) && requested > 0 && Math.round(requested) !== rate) {
    throw new Error(
      `${CORTEXCAN_NAME} ${label} frequency ${requested} Hz does not match bit timing at 120 MHz (${rate} Hz)`
    )
  }
  const samplePermille = Math.round(((tseg1 + 1) * 1000) / quanta)
  if (samplePermille < 500 || samplePermille > 950) {
    throw new Error(
      `${CORTEXCAN_NAME} ${label} sample point ${(samplePermille / 10).toFixed(1)}% must be between 50% and 95%`
    )
  }
  const sjwPermille = Math.min(500, Math.max(50, Math.round((sjw * 1000) / quanta)))
  return { bitrate: rate, samplePermille, sjwPermille }
}

export function cortexcanTiming(info: CanBaseInfo): CortexCanTiming {
  const nominal = cortexcanBitrateToTiming(info.bitrate, 'nominal')
  if (
    nominal.bitrate < CORTEXCAN_MIN_NOMINAL_BITRATE ||
    nominal.bitrate > CORTEXCAN_MAX_NOMINAL_BITRATE
  ) {
    throw new Error(
      `${CORTEXCAN_NAME} nominal bitrate ${nominal.bitrate} bit/s must be between 10 kbit/s and 1 Mbit/s`
    )
  }
  let data: PhaseTiming = { bitrate: 0, samplePermille: 0, sjwPermille: 0 }
  if (info.canfd) {
    if (!info.bitratefd) throw new Error('CAN FD is enabled but the data bitrate is missing')
    data = cortexcanBitrateToTiming(info.bitratefd, 'data')
    if (data.bitrate < CORTEXCAN_MIN_DATA_BITRATE || data.bitrate > CORTEXCAN_MAX_DATA_BITRATE) {
      throw new Error(
        `${CORTEXCAN_NAME} data bitrate ${data.bitrate} bit/s must be between 100 kbit/s and 10 Mbit/s`
      )
    }
  }
  return {
    nominal: nominal.bitrate,
    nominalSample: nominal.samplePermille,
    nominalSjw: nominal.sjwPermille,
    data: data.bitrate,
    dataSample: data.samplePermille,
    dataSjw: data.sjwPermille
  }
}
