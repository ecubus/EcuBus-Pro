import type { CanInterAction, CanDB } from 'src/main/share/can'
import type { Param, UdsDevice } from 'src/main/share/uds'
import type { TesterInfo } from 'src/main/share/tester'
import type { LDF } from 'src/renderer/src/database/ldfParse'
// import type { DBC } from 'src/renderer/src/database/dbc/dbcVisitor'
import type { SomeipInfo, SomeipMessageType } from 'nodeCan/someip'
import type { ORTIFile } from 'src/renderer/src/database/ortiParse'

import type { YAXisOption, XAXisOption, LineSeriesOption, GaugeSeriesOption } from 'echarts'

export interface CanInter {
  type: 'can'
  id: string
  name: string
  devices: string[]
  action: CanInterAction[]
}

export interface VarValueNumber {
  type: 'number'
  value?: number
  initValue?: number
  min?: number
  max?: number
  unit?: string
  enum?: { name: string; value: number }[]
}
export interface VarValueString {
  type: 'string'
  value?: string
  initValue?: string
}

export interface VarValueArray {
  type: 'array'
  value?: number[]
  initValue?: number[]
}

export interface VarItem {
  type: 'user' | 'system'
  id: string
  name: string
  desc?: string
  value?: VarValueNumber | VarValueString | VarValueArray
  parentId?: string
}

export interface LinInter {
  id: string
  name: string
  devices: string[]
  type: 'lin'
  action: any[]
}

export interface PwmInter {
  id: string
  name: string
  devices: string[]
  type: 'pwm'
  action: any[]
}

export interface SomeipAction {
  uuid: string
  trigger: {
    type: 'manual' | 'periodic'
    period?: number
    onKey?: string
  }
  reliable?: boolean
  name: string
  database?: string
  serviceId: string
  instanceId: string
  methodId: string
  /** Event group id (hex string) for subscribe / unsubscribe */
  eventGroupId?: string
  /**
   * vSomeIP event_type_e for request_event: 0=ET_EVENT, 1=ET_SELECTIVE_EVENT, 2=ET_FIELD, 255=ET_UNKNOWN
   * @default 2 (ET_FIELD)
   */
  someipEventType?: number
  /**
   * send: request / notification send path;
   * subscribe: vSomeIP subscribe(service, instance, eventgroup, major, event);
   * unsubscribe: vSomeIP unsubscribe
   */
  someipOp?: 'send' | 'subscribe' | 'unsubscribe'
  protocolVersion?: number
  interfaceVersion?: number
  channel: string
  messageType: SomeipMessageType
  params: Param[]
  respParams: Param[]
  responseTimeout?: number
  major?: number
  minor?: number
}

export interface SomeipInter {
  id: string
  name: string
  devices: string[]
  type: 'someip'
  action: SomeipAction[]
}

export type Inter = CanInter | LinInter | PwmInter | SomeipInter
export interface NodeItem {
  disabled?: boolean
  id: string
  name: string
  channel: string[]
  script?: string
  workNode?: string
  isTest?: boolean
  reportPath?: string
}

export type GraphBindSignalValue = {
  dbName: string
  dbKey: string
  signalName: string
  bitLength: number
  stringRange?: { name: string; value: number }[]
} & (
  | { frameId: number; startBit: number; a2l?: never }
  | { frameId?: never; startBit?: never; a2l: import('nodeCan/a2lSignal').A2lSignalRef }
)

export type GraphBindFrameValue = {
  frameInfo: any
  dbName: string
  dbKey: string
}
export type GraphBindVariableValue = {
  variableId: string
  variableType: 'user' | 'system'
  variableName: string
  variableFullName: string
  variableValueType?: 'number' | 'string' | 'array'
  stringRange?: { name: string; value: number }[]
}

export type GraphNode<T, S = any> = {
  enable: boolean
  id: string
  name: string
  color: string
  graph?: {
    id: string
  }
  disZoom?: boolean
  yAxis?: YAXisOption
  xAxis?: XAXisOption
  tooltip?: {
    show: boolean
  }
  series?: S
  type: 'signal' | 'variable' | 'frame'
  bindValue: T
}

export type PanelItem = {
  id: string
  name: string
  rule: any[]
  options: Object
  document?: import('./panel').PanelDocument
}

export type LogItem = {
  disabled?: boolean
  id: string
  name: string
  type: 'file'
  format: string
  path: string
  channel: string[]
  method: string[]
  compression?: number
}

export type TraceColumnConfig = {
  key: string
  visible: boolean
  width: number
}

export type TraceChannelMap = {
  logChannel: number
  deviceId: string
}

export type TraceItem = {
  id: string
  name: string
  filter?: string[]
  filterDevice?: string[]
  filterId?: string[]
  columnConfig?: TraceColumnConfig[]
  channelMap?: TraceChannelMap[]
}

/**
 * Supported replay file formats
 */
export type ReplayFileFormat = 'blf' | 'asc' | 'csv' | 'trc' | 'log' | 'mf4'

/**
 * The legacy online value is accepted for project compatibility.
 */
export type ReplayMode = 'online' | 'offline'

/**
 * Replay item configuration for replaying BLF, ASC, and other log files
 */
/**
 * Channel mapping from log file channel to device channels
 */
export type ReplayChannelMap = {
  /** Channel number/index in the log file */
  logChannel: number
  /** Device IDs to replay to (supports multiple targets) */
  deviceIds: string[]
}

/** Distinct log channels seen while sampling the start of a replay file. */
export type ReplayLogChannelScan = {
  channels: number[]
  /** Numbers with LIN records, which can also have CAN frames in a mixed ASC. */
  linChannels?: number[]
  truncated: boolean
  scanned: number
  skippedSymbolicFrames?: number
}

export type ReplayItem = {
  id: string
  name: string
  disabled?: boolean
  /** File path to the replay file */
  filePath: string
  /** File format (auto-detected if not specified) */
  format: ReplayFileFormat
  /** Target channels to replay to */
  channel: string[]
  /**
   * Channel mapping from log file to connected devices
   * Maps log file channel numbers to device IDs
   */
  channelMap?: ReplayChannelMap[]
  /**
   * Replay runs offline even if a legacy project omits the mode or specifies 'online'.
   */
  mode?: ReplayMode
  /**
   * Speed factor for replay
   * 1.0 = original speed, 2.0 = 2x speed, 0.5 = half speed, 0 = as fast as possible
   */
  speedFactor?: number
  /**
   * Number of times to repeat the replay
   * undefined/1 = play once, 0 = infinite loop
   */
  repeatCount?: number
  /**
   * Use original recording time from log file for UTC Time display
   * When true, UTC Time shows the original measurement time from the log file
   * When false, UTC Time shows wall clock time relative to Start
   */
  useOriginalTime?: boolean
}

export interface DataSet {
  devices: Record<string, UdsDevice>
  tester: Record<string, TesterInfo>
  /** XCP connections edited in the XCP window. Absent in projects saved before this field existed. */
  xcp?: Record<string, import('nodeCan/xcpConfig').XcpConnectionConfig>
  subFunction: Record<string, { name: string; subFunction: string }[]>
  nodes: Record<string, NodeItem>
  ia: Record<string, Inter>
  database: {
    lin: Record<string, LDF>
    can: Record<string, CanDB>
    orti: Record<string, ORTIFile>
  }
  graphs: Record<string, GraphNode<GraphBindSignalValue | GraphBindVariableValue, LineSeriesOption>>
  guages: Record<
    string,
    GraphNode<GraphBindSignalValue | GraphBindVariableValue, GaugeSeriesOption>
  >
  datas: Record<string, GraphNode<GraphBindSignalValue | GraphBindVariableValue>>
  vars: Record<string, VarItem>
  panels: Record<string, PanelItem>
  logs: Record<string, LogItem>
  traces: Record<string, TraceItem>
  replays: Record<string, ReplayItem>
  pluginData: Record<string, any>
}
