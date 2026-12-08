import { describe, expect, it } from 'vitest'
import {
  isVectorCanChannel,
  isVectorLinChannel,
  isVectorVirtualChannel,
  XL_BUS_ACTIVE_CAP_CAN,
  XL_BUS_ACTIVE_CAP_LIN,
  XL_BUS_COMPATIBLE_CAN,
  XL_BUS_COMPATIBLE_LIN,
  XL_BUS_TYPE_CAN,
  XL_BUS_TYPE_LIN,
  XL_BUS_TYPE_NONE,
  XL_HWTYPE_VIRTUAL
} from '../../src/main/docan/vector/channel'

const XL_BUS_TYPE_DAIO = 0x00000040
const XL_BUS_TYPE_ETHERNET = 0x00001000
const XL_BUS_ACTIVE_CAP_DAIO = XL_BUS_TYPE_DAIO << 16
const XL_BUS_ACTIVE_CAP_ETHERNET = XL_BUS_TYPE_ETHERNET << 16
const XL_HWTYPE_CANCASEXL = 21

describe('Vector channel capability detection', () => {
  it('recognizes CANcaseXL with a LIN piggyback when busParams.busType is NONE', () => {
    const channel = {
      name: 'CANcaseXL Channel 2',
      hwType: XL_HWTYPE_CANCASEXL,
      // Hardware slot supports CAN + LIN, active piggyback is LIN
      channelBusCapabilities: XL_BUS_COMPATIBLE_CAN | XL_BUS_COMPATIBLE_LIN | XL_BUS_ACTIVE_CAP_LIN,
      channelBusActiveCapabilities: 0,
      busParams: { busType: XL_BUS_TYPE_NONE }
    }

    expect(isVectorLinChannel(channel)).toBe(true)
    expect(isVectorCanChannel(channel)).toBe(false)
  })

  it('recognizes CANcaseXL with a LIN piggyback even if busParams.busType is stale CAN', () => {
    const channel = {
      name: 'CANcaseXL Channel 1',
      hwType: XL_HWTYPE_CANCASEXL,
      channelBusCapabilities: XL_BUS_COMPATIBLE_CAN | XL_BUS_COMPATIBLE_LIN | XL_BUS_ACTIVE_CAP_LIN,
      channelBusActiveCapabilities: XL_BUS_TYPE_LIN,
      busParams: { busType: XL_BUS_TYPE_CAN }
    }

    expect(isVectorLinChannel(channel)).toBe(true)
    expect(isVectorCanChannel(channel)).toBe(false)
  })

  it('recognizes CANcaseXL with a CAN piggyback as CAN and not LIN', () => {
    const channel = {
      name: 'CANcaseXL Channel 1',
      hwType: XL_HWTYPE_CANCASEXL,
      // Hardware slot supports CAN + LIN, active piggyback is CAN
      channelBusCapabilities: XL_BUS_COMPATIBLE_CAN | XL_BUS_COMPATIBLE_LIN | XL_BUS_ACTIVE_CAP_CAN,
      channelBusActiveCapabilities: XL_BUS_TYPE_CAN,
      busParams: { busType: XL_BUS_TYPE_CAN }
    }

    expect(isVectorCanChannel(channel)).toBe(true)
    expect(isVectorLinChannel(channel)).toBe(false)
  })

  it('rejects CANcaseXL empty piggyback slot for both CAN and LIN', () => {
    const channel = {
      name: 'CANcaseXL Channel 2',
      hwType: XL_HWTYPE_CANCASEXL,
      // Compatible with CAN/LIN in theory, but no active piggyback attached
      channelBusCapabilities: XL_BUS_COMPATIBLE_CAN | XL_BUS_COMPATIBLE_LIN,
      channelBusActiveCapabilities: 0,
      busParams: { busType: XL_BUS_TYPE_NONE }
    }

    expect(isVectorCanChannel(channel)).toBe(false)
    expect(isVectorLinChannel(channel)).toBe(false)
  })

  it('recognizes FPGA-based LIN piggyback reported via channelBusActiveCapabilities', () => {
    const channel = {
      name: 'VN1640A Channel 3',
      hwType: 59,
      channelBusCapabilities: XL_BUS_COMPATIBLE_CAN | XL_BUS_COMPATIBLE_LIN,
      channelBusActiveCapabilities: XL_BUS_TYPE_LIN,
      busParams: { busType: XL_BUS_TYPE_NONE }
    }

    expect(isVectorLinChannel(channel)).toBe(true)
    expect(isVectorCanChannel(channel)).toBe(false)
  })

  it('filters out VN5620 Ethernet and VN1640 DAIO channels from CAN and LIN', () => {
    const ethChannel = {
      name: 'VN5620 Channel 1',
      hwType: 100,
      channelBusCapabilities: XL_BUS_TYPE_ETHERNET | XL_BUS_ACTIVE_CAP_ETHERNET,
      channelBusActiveCapabilities: XL_BUS_TYPE_ETHERNET,
      busParams: { busType: XL_BUS_TYPE_ETHERNET }
    }
    const daioChannel = {
      name: 'VN1640A IO',
      hwType: 59,
      channelBusCapabilities: XL_BUS_TYPE_DAIO | XL_BUS_ACTIVE_CAP_DAIO,
      channelBusActiveCapabilities: XL_BUS_TYPE_DAIO,
      busParams: { busType: XL_BUS_TYPE_DAIO }
    }

    expect(isVectorCanChannel(ethChannel)).toBe(false)
    expect(isVectorLinChannel(ethChannel)).toBe(false)
    expect(isVectorCanChannel(daioChannel)).toBe(false)
    expect(isVectorLinChannel(daioChannel)).toBe(false)
  })

  it('treats Vector Virtual channels as CAN only', () => {
    const virtualChannel = {
      name: 'Virtual Channel 1',
      hwType: XL_HWTYPE_VIRTUAL,
      channelBusCapabilities: XL_BUS_COMPATIBLE_CAN | XL_BUS_ACTIVE_CAP_CAN,
      channelBusActiveCapabilities: 0,
      busParams: { busType: XL_BUS_TYPE_NONE }
    }

    expect(isVectorVirtualChannel(virtualChannel)).toBe(true)
    expect(isVectorCanChannel(virtualChannel)).toBe(true)
    expect(isVectorLinChannel(virtualChannel)).toBe(false)
  })

  it('falls back to busParams.busType when active capability fields are zero', () => {
    const legacyLinChannel = {
      name: 'VN1611 Channel 2',
      hwType: 55,
      channelBusCapabilities: 0,
      channelBusActiveCapabilities: 0,
      busParams: { busType: XL_BUS_TYPE_LIN }
    }
    const legacyCanChannel = {
      name: 'VN1611 Channel 1',
      hwType: 55,
      channelBusCapabilities: 0,
      channelBusActiveCapabilities: 0,
      busParams: { busType: XL_BUS_TYPE_CAN }
    }

    expect(isVectorLinChannel(legacyLinChannel)).toBe(true)
    expect(isVectorCanChannel(legacyLinChannel)).toBe(false)
    expect(isVectorCanChannel(legacyCanChannel)).toBe(true)
    expect(isVectorLinChannel(legacyCanChannel)).toBe(false)
  })
})
