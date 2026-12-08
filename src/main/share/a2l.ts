/**
 * Shared A2L (ASAM MCD-2 MC) parsed data types exchanged between the Rust N-API
 * addon, Electron main process, renderer UI, and worker scripts.
 *
 * @module a2lTypes
 * @category XCP
 */

/** ASAM ASAP2 specification version parsed from `ASAP2_VERSION`. @category XCP */
export interface A2lVersionInfo {
  major: number
  minor: number
}

/** XCP DAQ event channel extracted from `IF_DATA XCP` / `EVENT`. @category XCP */
export interface A2lXcpEvent {
  channel: number
  name: string
  shortName?: string
  timeCycle?: number
  timeUnit?: number
  priority?: number
  maxDaqList?: number
  daqEventType?: string
}

/** XCP-on-CAN transport settings extracted from `IF_DATA XCP`. @category XCP */
export interface A2lXcpCanInfo {
  canIdMaster?: number
  canIdSlave?: number
  baudrate?: number
  canFd?: boolean
}

/** XCP-on-Ethernet (UDP/TCP) settings extracted from `IF_DATA XCP`. @category XCP */
export interface A2lXcpEthInfo {
  transport: string
  ip?: string
  port?: number
}

/** Module-level XCP interface data extracted from `IF_DATA XCP` / `XCPplus`. @category XCP */
export interface A2lXcpIfData {
  can?: A2lXcpCanInfo
  udp?: A2lXcpEthInfo
  tcp?: A2lXcpEthInfo
  events: A2lXcpEvent[]
  /** Raw parsed `IF_DATA` tree converted to plain JSON values. */
  raw: unknown[]
}

/** Per-module counts returned in {@link A2lSummary}. @category XCP */
export interface A2lModuleSummary {
  name: string
  description: string
  measurementCount: number
  characteristicCount: number
  axisPtsCount: number
  compuMethodCount: number
  recordLayoutCount: number
  groupCount: number
  functionCount: number
  eventCount: number
}

/** Lightweight metadata summary of a parsed A2L file. @category XCP */
export interface A2lSummary {
  filePath?: string
  asap2Version?: A2lVersionInfo
  projectName: string
  projectDescription: string
  modules: A2lModuleSummary[]
  warnings: string[]
}

/** Module-wide defaults from `MOD_COMMON`. @category XCP */
export interface A2lModCommon {
  comment: string
  byteOrder?: string
  dataSize?: number
}

/** Parsed `MEASUREMENT` entry. @category XCP */
export interface A2lMeasurement {
  name: string
  description: string
  dataType: string
  /** Element size in bytes derived from {@link dataType}. */
  size: number
  conversion: string
  resolution: number
  accuracy: number
  lowerLimit: number
  upperLimit: number
  ecuAddress?: number
  ecuAddressExtension: number
  byteOrder?: string
  bitMask?: number
  arraySize?: number
  matrixDim?: number[]
  format?: string
  unit?: string
  displayIdentifier?: string
  symbolLink?: string
  readWrite: boolean
  eventChannel?: number
}

/** Axis description inside a `CHARACTERISTIC` (curve/map). @category XCP */
export interface A2lAxisDescr {
  attribute: string
  inputQuantity: string
  conversion: string
  maxAxisPoints: number
  lowerLimit: number
  upperLimit: number
  axisPtsRef?: string
  byteOrder?: string
  format?: string
  unit?: string
}

/** Parsed `CHARACTERISTIC` entry. @category XCP */
export interface A2lCharacteristic {
  name: string
  description: string
  characteristicType: string
  address: number
  ecuAddressExtension: number
  deposit: string
  dataType?: string
  size?: number
  maxDiff: number
  conversion: string
  lowerLimit: number
  upperLimit: number
  byteOrder?: string
  bitMask?: number
  number?: number
  matrixDim?: number[]
  format?: string
  unit?: string
  displayIdentifier?: string
  symbolLink?: string
  readOnly: boolean
  axisDescr: A2lAxisDescr[]
}

/** Parsed `AXIS_PTS` entry. @category XCP */
export interface A2lAxisPts {
  name: string
  description: string
  address: number
  ecuAddressExtension: number
  inputQuantity: string
  depositRecord: string
  maxDiff: number
  conversion: string
  maxAxisPoints: number
  lowerLimit: number
  upperLimit: number
  byteOrder?: string
  format?: string
  unit?: string
  readOnly: boolean
}

/** 6 rational conversion coefficients (`COEFFS`). @category XCP */
export interface A2lCompuCoeffs {
  a: number
  b: number
  c: number
  d: number
  e: number
  f: number
}

/** Linear conversion coefficients (`COEFFS_LINEAR`). @category XCP */
export interface A2lCompuCoeffsLinear {
  a: number
  b: number
}

/** Parsed `COMPU_METHOD` entry. @category XCP */
export interface A2lCompuMethod {
  name: string
  description: string
  conversionType: string
  format: string
  unit: string
  coeffs?: A2lCompuCoeffs
  coeffsLinear?: A2lCompuCoeffsLinear
  compuTabRef?: string
  formula?: string
  formulaInv?: string
}

/** Numeric lookup entry inside a `COMPU_TAB`. @category XCP */
export interface A2lCompuTabEntry {
  inVal: number
  outVal: number
}

/** Parsed `COMPU_TAB` entry. @category XCP */
export interface A2lCompuTab {
  name: string
  description: string
  conversionType: string
  entries: A2lCompuTabEntry[]
  defaultValue?: string
  defaultValueNumeric?: number
}

/** Verbal enum entry inside a `COMPU_VTAB`. @category XCP */
export interface A2lCompuVtabEntry {
  inVal: number
  outVal: string
}

/** Parsed `COMPU_VTAB` entry. @category XCP */
export interface A2lCompuVtab {
  name: string
  description: string
  entries: A2lCompuVtabEntry[]
  defaultValue?: string
}

/** Verbal range entry inside a `COMPU_VTAB_RANGE`. @category XCP */
export interface A2lCompuVtabRangeEntry {
  min: number
  max: number
  outVal: string
}

/** Parsed `COMPU_VTAB_RANGE` entry. @category XCP */
export interface A2lCompuVtabRange {
  name: string
  description: string
  entries: A2lCompuVtabRangeEntry[]
  defaultValue?: string
}

/** `FNC_VALUES` layout entry inside a `RECORD_LAYOUT`. @category XCP */
export interface A2lFncValues {
  position: number
  dataType: string
  size: number
  indexMode: string
  addressType: string
}

/** Parsed `RECORD_LAYOUT` entry. @category XCP */
export interface A2lRecordLayout {
  name: string
  fncValues?: A2lFncValues
}

/** Parsed `GROUP` hierarchy node. @category XCP */
export interface A2lGroup {
  name: string
  description: string
  isRoot: boolean
  subGroups: string[]
  refMeasurements: string[]
  refCharacteristics: string[]
}

/** Parsed `FUNCTION` block. @category XCP */
export interface A2lFunction {
  name: string
  description: string
  subFunctions: string[]
  inMeasurements: string[]
  outMeasurements: string[]
  locMeasurements: string[]
  defCharacteristics: string[]
  refCharacteristics: string[]
}

/** Parsed `MEMORY_SEGMENT` entry from `MOD_PAR`. @category XCP */
export interface A2lMemorySegment {
  name: string
  description: string
  prgType: string
  memoryType: string
  attribute: string
  address: number
  size: number
}

/** Full structured content of an A2L module. @category XCP */
export interface A2lContent {
  filePath?: string
  asap2Version?: A2lVersionInfo
  projectName: string
  projectDescription: string
  moduleName: string
  moduleDescription: string
  modCommon?: A2lModCommon
  measurements: A2lMeasurement[]
  characteristics: A2lCharacteristic[]
  axisPts: A2lAxisPts[]
  compuMethods: A2lCompuMethod[]
  compuTabs: A2lCompuTab[]
  compuVtabs: A2lCompuVtab[]
  compuVtabRanges: A2lCompuVtabRange[]
  recordLayouts: A2lRecordLayout[]
  groups: A2lGroup[]
  functions: A2lFunction[]
  memorySegments: A2lMemorySegment[]
  xcpEvents: A2lXcpEvent[]
  xcpIfData?: A2lXcpIfData
  warnings: string[]
}

/** Resolved single symbol lookup result from an A2L module. @category XCP */
export interface A2lSymbol {
  kind: 'measurement' | 'characteristic' | 'axis'
  name: string
  description: string
  address?: number
  ecuAddressExtension: number
  dataType?: string
  size?: number
  byteOrder?: string
  conversion: string
  unit?: string
  lowerLimit: number
  upperLimit: number
  measurement?: A2lMeasurement
  characteristic?: A2lCharacteristic
  axisPts?: A2lAxisPts
  compuMethod?: A2lCompuMethod
}

/** Compact symbol row returned by {@link A2lSymbolQueryResult}. @category XCP */
export interface A2lSymbolBrief {
  kind: 'measurement' | 'characteristic' | 'axis'
  name: string
  description: string
  address?: number
  ecuAddressExtension: number
  dataType?: string
  size?: number
  conversion: string
  unit?: string
  lowerLimit: number
  upperLimit: number
}

/** Filter and pagination parameters for querying A2L symbols. @category XCP */
export interface A2lSymbolQuery {
  query?: string
  kind?: 'all' | 'measurement' | 'characteristic' | 'axis'
  moduleName?: string
  group?: string
  offset?: number
  limit?: number
}

/** Paginated symbol query response. @category XCP */
export interface A2lSymbolQueryResult {
  total: number
  items: A2lSymbolBrief[]
}

/** Result returned by the renderer IPC `ipc-xcp-parse-a2l` handler. @category XCP */
export interface A2lParsePreview {
  resolvedPath: string
  summary: A2lSummary
  xcpIfData?: A2lXcpIfData | null
}
