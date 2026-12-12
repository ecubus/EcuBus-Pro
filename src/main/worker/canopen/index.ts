/**
 * CANopen API for worker scripts: the `canopen` npm package (node-canopen), version 7.
 *
 * @remarks
 * Scripts that were written for the version 6 API still build and run, because {@link Device}
 * here also accepts the version 6 forms. Each form is marked `@deprecated`. Use the version 7
 * form in new scripts. See
 * {@link https://github.com/Daxbot/node-canopen/blob/main/MIGRATION.md | MIGRATION.md}.
 *
 * Version 7 also changed some behavior that this module cannot translate, for example
 * `od.keys()` gives numbers and a synchronous RPDO writes its data at the next SYNC.
 * MIGRATION.md lists these changes.
 *
 * @module canopen
 * @category canopen
 */
import * as canopen from 'canopen'

// A list of names, because webpack drops `export *` from a CommonJS package in this namespace.
export {
  DataObject,
  ObjectDictionary,
  EdsError,
  SdoError,
  SdoCode,
  EmcyMessage,
  EmcyCode,
  EmcyType,
  AccessType,
  DataType,
  LssError,
  LssMode,
  NmtCommand,
  NmtState,
  ObjectType,
  calculateCrc,
  typeToRaw,
  rawToType,
  dateToTime,
  timeToDate
} from 'canopen'
/**
 * Version 6 name of `ObjectDictionary`.
 *
 * @deprecated Use `ObjectDictionary`.
 */
export { ObjectDictionary as Eds } from 'canopen'

const { NmtCommand, ObjectDictionary } = canopen

type V7 = canopen.Device
type Od = canopen.ObjectDictionary
type V7Args = NonNullable<ConstructorParameters<typeof canopen.Device>[0]>
type DataValue = Parameters<V7['setValue']>[2]
/** An index, or in the version 6 form the name of an entry. */
type Index = number | string

/** A module type with listener methods for its version 6 events. */
type WithEvents<M, E extends Record<string, unknown[]>> = M & {
  [K in 'on' | 'once' | 'addListener' | 'off' | 'removeListener']: <N extends keyof E>(
    event: N,
    listener: (...args: E[N]) => void
  ) => M
}

/** The NMT module, with the version 6 forms. */
export type NmtV6 = WithEvents<
  V7['nmt'],
  { heartbeat: [{ deviceId: number; state: number | null }]; timeout: [number] }
> & {
  /** @deprecated With no node-ID, use `sendInternalCommand(NmtCommand.ENTER_OPERATIONAL)`. */
  startNode(nodeId?: number): void
  /** @deprecated With no node-ID, use `sendInternalCommand(NmtCommand.ENTER_STOPPED)`. */
  stopNode(nodeId?: number): void
  /** @deprecated With no node-ID, use `sendInternalCommand(NmtCommand.ENTER_PRE_OPERATIONAL)`. */
  enterPreOperational(nodeId?: number): void
  /** @deprecated With no node-ID, use `sendInternalCommand(NmtCommand.RESET_NODE)`. */
  resetNode(nodeId?: number): void
  /** @deprecated With no node-ID, use `sendInternalCommand(NmtCommand.RESET_COMMUNICATION)`. */
  resetCommunication(nodeId?: number): void
  /** @deprecated Use `getNodeState(nodeId, { timeout })`. */
  getNodeState(deviceId: number, timeout: number): Promise<number>
  /** @deprecated Use `getNodeState(nodeId, { timeout })`. */
  getNodeState(args: { deviceId: number; timeout?: number }): Promise<number>
}

/** The names of the LSS services that had only a time-out argument in version 6. */
type LssInquire =
  | 'inquireVendorId'
  | 'inquireProductCode'
  | 'inquireRevisionNumber'
  | 'inquireSerialNumber'
  | 'storeConfiguration'

/** The LSS module, with the version 6 forms. */
export type LssV6 = WithEvents<V7['lss'], { changeDeviceId: [number] }> & {
  /** @deprecated Give the time-out as `{ timeout }`. */
  [K in LssInquire]: (timeout: number) => ReturnType<V7['lss'][K]>
} & {
  /** @deprecated Use `configureNodeId(nodeId, { timeout })`. */
  configureNodeId(nodeId: number, timeout: number): Promise<void>
  /** @deprecated Use `configureBitTiming(tableSelector, tableIndex, { timeout })`. */
  configureBitTiming(tableSelect: number, tableIndex: number, timeout: number): Promise<void>
  /** @deprecated Use `switchModeSelective(lssAddress, { timeout })`. */
  switchModeSelective(
    vendorId: number,
    productCode: number,
    revisionNumber: number,
    serialNumber: number,
    timeout?: number
  ): Promise<void>
  /** @deprecated Use `switchModeSelective(lssAddress, { timeout })`. */
  switchModeSelective(
    lssAddress: Parameters<V7['lss']['switchModeSelective']>[0] & { timeout?: number }
  ): Promise<void>
}

/** The EMCY module, with the version 6 forms. */
export type EmcyV6 = V7['emcy'] & {
  /** @deprecated Use `write(code, { info })`. */
  write(code: number, info: Buffer): void
  /** @deprecated Use `write(code, { info })`. */
  write(args: { code: number; info?: Buffer }): void
}

type SdoArgsV6<K extends 'upload' | 'download'> = Omit<
  NonNullable<Parameters<V7['sdoClient'][K]>[0]>,
  'nodeId'
> & { serverId?: number; deviceId?: number }

/** The SDO client module, with the version 6 forms. */
export type SdoClientV6 = V7['sdoClient'] & {
  /** @deprecated Use `nodeId` in place of `serverId` or `deviceId`. */
  upload(args: SdoArgsV6<'upload'>): ReturnType<V7['sdoClient']['upload']>
  /** @deprecated Use `nodeId` in place of `serverId` or `deviceId`. */
  download(args: SdoArgsV6<'download'>): ReturnType<V7['sdoClient']['download']>
}

/** The arguments of {@link Device}, with the version 6 names. */
export type DeviceArgs = V7Args & {
  /** @deprecated Use `nodeId`. */
  id?: number
  /** @deprecated Use `od`. A string is the path of an EDS file. */
  eds?: Od | string
}

/** Give an object dictionary for the version 6 `eds` argument. */
function toOd(eds: Od | string | undefined): Od | undefined {
  return typeof eds === 'string' ? ObjectDictionary.fromFile(eds) : eds
}

/**
 * Make the protocol modules of a device accept the version 6 forms. A call in the version 7
 * form goes to the module with no change.
 */
function acceptV6Forms(device: V7) {
  const { nmt, lss, emcy, pdo, sdoClient, od } = device as any

  // NMT: a node control service with no node-ID changed only the state of the device itself.
  const commands = {
    startNode: NmtCommand.ENTER_OPERATIONAL,
    stopNode: NmtCommand.ENTER_STOPPED,
    enterPreOperational: NmtCommand.ENTER_PRE_OPERATIONAL,
    resetNode: NmtCommand.RESET_NODE,
    resetCommunication: NmtCommand.RESET_COMMUNICATION
  }
  for (const [name, command] of Object.entries(commands)) {
    const service = nmt[name].bind(nmt)
    nmt[name] = (nodeId?: number) =>
      nodeId === undefined ? nmt.sendInternalCommand(command) : service(nodeId)
  }
  const getNodeState = nmt.getNodeState.bind(nmt)
  nmt.getNodeState = (nodeId: any, options: any) => {
    if (nodeId !== null && typeof nodeId === 'object') {
      return getNodeState(nodeId.deviceId, { timeout: nodeId.timeout })
    }
    return getNodeState(nodeId, typeof options === 'number' ? { timeout: options } : options)
  }
  nmt.on('heartbeatEvent', (e: any) => {
    if (e.reason === 'stateChange') {
      nmt.emit('heartbeat', { deviceId: e.nodeId, state: e.nmtState })
    } else if (e.state === 'occurred') {
      nmt.emit('timeout', e.nodeId)
    }
  })

  // LSS: the time-out was the last positional argument.
  lss.on('changeNodeId', (nodeId: number) => lss.emit('changeDeviceId', nodeId))
  const timeoutAt: Record<string, number> = {
    inquireVendorId: 0,
    inquireProductCode: 0,
    inquireRevisionNumber: 0,
    inquireSerialNumber: 0,
    storeConfiguration: 0,
    configureNodeId: 1,
    configureBitTiming: 2
  }
  for (const [name, position] of Object.entries(timeoutAt)) {
    const service = lss[name].bind(lss)
    lss[name] = (...args: any[]) => {
      if (typeof args[position] === 'number') {
        args[position] = { timeout: args[position] }
      }
      return service(...args)
    }
  }
  const switchModeSelective = lss.switchModeSelective.bind(lss)
  lss.switchModeSelective = (...args: any[]) => {
    if (typeof args[0] === 'number') {
      const [vendorId, productCode, revisionNumber, serialNumber, timeout] = args
      args = [{ vendorId, productCode, revisionNumber, serialNumber, timeout }]
    }
    const { timeout, ...lssAddress } = args[0] ?? {}
    return switchModeSelective(lssAddress, timeout === undefined ? args[1] : { timeout })
  }

  // EMCY: write(code, info) and write({ code, info }).
  const emcyWrite = emcy.write.bind(emcy)
  emcy.write = (code: any, options: any) => {
    if (code !== null && typeof code === 'object') {
      return emcyWrite(code.code, { info: code.info })
    }
    return emcyWrite(code, Buffer.isBuffer(options) ? { info: options } : options)
  }

  // PDO: write(cobId). A number that is the COB-ID of a TPDO selects that TPDO.
  const pdoWrite = pdo.write.bind(pdo)
  pdo.write = (target: any) => {
    const isCobId = od.getTransmitPdos().some((tpdo: { cobId: number }) => tpdo.cobId === target)
    return pdoWrite(isCobId ? { cobId: target } : target)
  }

  // SDO client: serverId and deviceId.
  for (const name of ['upload', 'download']) {
    const service = sdoClient[name].bind(sdoClient)
    sdoClient[name] = (args: any) => {
      if (args === null || typeof args !== 'object') {
        return service(args)
      }
      const { serverId, deviceId, ...rest } = args
      return service({ nodeId: serverId ?? deviceId, ...rest })
    }
  }
}

/** The members of the version 7 `Device` that {@link Device} gives again. */
type Replaced =
  | 'nmt'
  | 'lss'
  | 'emcy'
  | 'sdoClient'
  | 'receive'
  | 'mapRemoteNode'
  | 'getValue'
  | 'getRaw'
  | 'getScale'
  | 'setValue'
  | 'setRaw'
  | 'setScale'

/** The version 7 `Device`, with modules that also accept the version 6 forms. */
type BaseV6 = Omit<V7, Replaced> & {
  readonly nmt: NmtV6
  readonly lss: LssV6
  readonly emcy: EmcyV6
  readonly sdoClient: SdoClientV6
}

// Version 7 declares `id` and `sdo` as private members that throw. A subclass cannot give
// a private member again, so the base class has the type of the public members only.
const Base = canopen.Device as unknown as new (args?: V7Args) => BaseV6
/** The version 7 methods, for the methods that {@link Device} gives again. */
const v7: Record<string, (...args: any[]) => any> = canopen.Device.prototype as any

/**
 * A CANopen device. It is the `Device` of node-canopen version 7, and it also accepts the
 * version 6 forms of the API.
 *
 * @example
 * ```typescript
 * import { canopen } from 'ECB'
 *
 * const device = new canopen.Device({ nodeId: 0xb })
 * ```
 */
export class Device extends Base {
  constructor(args: DeviceArgs = {}) {
    const { id, eds, ...rest } = args
    super({ ...rest, nodeId: rest.nodeId ?? id, od: rest.od ?? toOd(eds) })
    acceptV6Forms(this as unknown as V7)
    // Version 6 started the layer setting services in the constructor.
    if (args.enableLss ?? this.od.lssSupported) {
      this.lss.start()
    }
  }

  /** @deprecated Use `od`. */
  get eds(): Od {
    return this.od
  }

  /** @deprecated Use `nodeId`. */
  get id(): number | undefined {
    return this.nodeId
  }

  set id(value: number | undefined) {
    this.nodeId = value
  }

  /** @deprecated Use `sdoClient`. */
  get sdo(): SdoClientV6 {
    return this.sdoClient
  }

  /**
   * Call with each CAN frame from the bus.
   *
   * @param message - the frame. The version 6 frame had a `len` property, which is not used.
   */
  receive(message: Parameters<V7['receive']>[0] & { len?: number }): void {
    v7.receive.call(this, message)
  }

  /**
   * Map the object dictionary of a remote node on to this device.
   *
   * @param args - the arguments of version 7. The version 6 form has `id` and `eds` in place
   * of `nodeId` and `od`.
   */
  mapRemoteNode(
    args: Omit<NonNullable<Parameters<V7['mapRemoteNode']>[0]>, 'od' | 'nodeId'> & {
      nodeId?: number
      od?: Od
      id?: number
      eds?: Od | string
    }
  ): void {
    const { id, eds, ...rest } = args
    v7.mapRemoteNode.call(this, { ...rest, nodeId: rest.nodeId ?? id, od: rest.od ?? toOd(eds) })
  }

  /** Give the index of an entry. In version 6, the name of an entry was also an index. */
  private indexOf(index: Index): number {
    if (typeof index !== 'string') {
      return index
    }
    const [entry] = this.od.findEntry(index)
    if (!entry) {
      throw new canopen.EdsError(`entry ${index} does not exist`)
    }
    return entry.index
  }

  /** Get the value of an entry. */
  getValue(index: Index, subIndex?: number): DataValue {
    return v7.getValue.call(this, this.indexOf(index), subIndex)
  }

  /** Get the raw data of an entry. */
  getRaw(index: Index, subIndex?: number): Buffer {
    return v7.getRaw.call(this, this.indexOf(index), subIndex)
  }

  /** Get the scale factor of an entry. */
  getScale(index: Index, subIndex?: number): ReturnType<V7['getScale']> {
    return v7.getScale.call(this, this.indexOf(index), subIndex)
  }

  /** Set the value of an entry. */
  setValue(index: number, subIndex: number, value: DataValue): void
  /** @deprecated Use `setValue(index, 0, value)`. */
  setValue(index: Index, value: DataValue): void
  setValue(index: Index, ...args: [DataValue] | [number, DataValue]): void {
    v7.setValue.call(this, this.indexOf(index), ...(args.length === 1 ? [0, args[0]] : args))
  }

  /** Set the raw data of an entry. */
  setRaw(index: number, subIndex: number, raw: Buffer): void
  /** @deprecated Use `setRaw(index, 0, raw)`. */
  setRaw(index: Index, raw: Buffer): void
  setRaw(index: Index, ...args: [Buffer] | [number, Buffer]): void {
    v7.setRaw.call(this, this.indexOf(index), ...(args.length === 1 ? [0, args[0]] : args))
  }

  /** Set the scale factor of an entry. */
  setScale(index: number, subIndex: number, scaleFactor: number): void
  /** @deprecated Use `setScale(index, 0, scaleFactor)`. */
  setScale(index: Index, scaleFactor: number): void
  setScale(index: Index, ...args: [number] | [number, number]): void {
    v7.setScale.call(this, this.indexOf(index), ...(args.length === 1 ? [0, args[0]] : args))
  }

  /** @deprecated Use `getValue(index, subIndex)`. */
  getValueArray(index: Index, subIndex: number): DataValue {
    return this.getValue(index, subIndex)
  }

  /** @deprecated Use `getRaw(index, subIndex)`. */
  getRawArray(index: Index, subIndex: number): Buffer {
    return this.getRaw(index, subIndex)
  }

  /** @deprecated Use `getScale(index, subIndex)`. */
  getScaleArray(index: Index, subIndex: number): ReturnType<V7['getScale']> {
    return this.getScale(index, subIndex)
  }

  /** @deprecated Use `setValue(index, subIndex, value)`. */
  setValueArray(index: Index, subIndex: number, value: DataValue): void {
    this.setValue(this.indexOf(index), subIndex, value)
  }

  /** @deprecated Use `setRaw(index, subIndex, raw)`. */
  setRawArray(index: Index, subIndex: number, raw: Buffer): void {
    this.setRaw(this.indexOf(index), subIndex, raw)
  }

  /** @deprecated Use `setScale(index, subIndex, scaleFactor)`. */
  setScaleArray(index: Index, subIndex: number, scaleFactor: number): void {
    this.setScale(this.indexOf(index), subIndex, scaleFactor)
  }
}
