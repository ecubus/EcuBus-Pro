export const XL_BUS_TYPE_NONE = 0x00000000
export const XL_BUS_TYPE_CAN = 0x00000001
export const XL_BUS_TYPE_LIN = 0x00000002

export const XL_BUS_COMPATIBLE_CAN = XL_BUS_TYPE_CAN
export const XL_BUS_COMPATIBLE_LIN = XL_BUS_TYPE_LIN

// Upper 16 bits of channelBusCapabilities indicate bus types usable with the current cab / piggy
export const XL_BUS_ACTIVE_CAP_CAN = XL_BUS_COMPATIBLE_CAN << 16
export const XL_BUS_ACTIVE_CAP_LIN = XL_BUS_COMPATIBLE_LIN << 16
const XL_BUS_ACTIVE_CAP_MASK = 0xffff0000

export const XL_HWTYPE_VIRTUAL = 1

export interface VectorChannelConfigLike {
  name?: string
  hwType?: number
  channelBusCapabilities?: number
  channelBusActiveCapabilities?: number
  busParams?: {
    busType?: number
  }
}

export function isVectorVirtualChannel(channel: VectorChannelConfigLike): boolean {
  return channel.hwType === XL_HWTYPE_VIRTUAL || (channel.name ?? '').includes('Virtual')
}

export function isVectorCanChannel(channel: VectorChannelConfigLike): boolean {
  if (isVectorVirtualChannel(channel)) {
    return true
  }

  const channelBusCapabilities = channel.channelBusCapabilities ?? 0
  const channelBusActiveCapabilities = channel.channelBusActiveCapabilities ?? 0

  if ((channelBusCapabilities & XL_BUS_ACTIVE_CAP_CAN) !== 0) {
    return true
  }
  if ((channelBusActiveCapabilities & XL_BUS_TYPE_CAN) !== 0) {
    return true
  }
  if (
    (channelBusCapabilities & XL_BUS_ACTIVE_CAP_MASK) === 0 &&
    channelBusActiveCapabilities === 0
  ) {
    return channel.busParams?.busType === XL_BUS_TYPE_CAN
  }
  return false
}

export function isVectorLinChannel(channel: VectorChannelConfigLike): boolean {
  if (isVectorVirtualChannel(channel)) {
    return false
  }

  const channelBusCapabilities = channel.channelBusCapabilities ?? 0
  const channelBusActiveCapabilities = channel.channelBusActiveCapabilities ?? 0

  if ((channelBusCapabilities & XL_BUS_ACTIVE_CAP_LIN) !== 0) {
    return true
  }
  if ((channelBusActiveCapabilities & XL_BUS_TYPE_LIN) !== 0) {
    return true
  }
  if (
    (channelBusCapabilities & XL_BUS_ACTIVE_CAP_MASK) === 0 &&
    channelBusActiveCapabilities === 0
  ) {
    return channel.busParams?.busType === XL_BUS_TYPE_LIN
  }
  return false
}
