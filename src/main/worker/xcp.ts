/**
 * XCP (ASAM MCD-1 XCP) worker API — drive an XCP slave over CAN, UDP, or TCP from a user script.
 *
 * @remarks
 * All functions bridge to the main process via `emitWorkerEventWithReply('xcpApi', ...)`.
 * Use {@link XcpCreateConnection} to open a saved XCP connection or an inline CAN / UDP / TCP
 * target and obtain a handle, then pass that handle to the command helpers. Always call
 * {@link XcpCloseConnection} when done (unclosed handles are automatically released when the
 * project stops).
 *
 * Supports the XCP standard (STD), calibration/paging (CAL/PAG), data acquisition (DAQ),
 * and programming (PGM) command sets over XCP-on-CAN (classic & CAN-FD), XCP-on-UDP, and
 * XCP-on-TCP.
 *
 * @module xcp
 * @category XCP
 *
 * @example
 * ```ts
 * import { XcpCreateConnection, XcpConnect, XcpShortUpload, XcpCloseConnection } from 'ECB'
 *
 * Util.Init(async () => {
 *   const handle = await XcpCreateConnection({
 *     name: 'ecu',
 *     canIdCmd: 0x7e0,
 *     canIdResp: 0x7e1,
 *     padding: true
 *   })
 *   const info = await XcpConnect(handle)
 *   console.log('MAX_CTO', info.maxCto, 'MAX_DTO', info.maxDto)
 *   const bytes = await XcpShortUpload(handle, 4, 0x1000)
 *   console.log('mem', bytes)
 *   await XcpCloseConnection(handle)
 * })
 * ```
 */

import { emitWorkerEventWithReply } from './uds'
import type { XcpCanInline, XcpEthInline, XcpInlineAddr } from '../share/xcpConfig'
import type {
  A2lAxisDescr,
  A2lAxisPts,
  A2lCharacteristic,
  A2lCompuCoeffs,
  A2lCompuCoeffsLinear,
  A2lCompuMethod,
  A2lCompuTab,
  A2lCompuTabEntry,
  A2lCompuVtab,
  A2lCompuVtabEntry,
  A2lCompuVtabRange,
  A2lCompuVtabRangeEntry,
  A2lContent,
  A2lFncValues,
  A2lFunction,
  A2lGroup,
  A2lMeasurement,
  A2lMemorySegment,
  A2lModCommon,
  A2lModuleSummary,
  A2lRecordLayout,
  A2lSummary,
  A2lSymbol,
  A2lSymbolBrief,
  A2lSymbolQuery,
  A2lSymbolQueryResult,
  A2lVersionInfo,
  A2lXcpCanInfo,
  A2lXcpEthInfo,
  A2lXcpEvent,
  A2lXcpIfData
} from '../share/a2l'
import {
  AddressGranularity,
  ByteOrder,
  ChecksumType,
  XcpCommand,
  XcpErrorCode,
  XcpResponse
} from '../share/xcp'
import type {
  BuildChecksumResponse,
  ConnectResponse,
  DaqElement,
  GetCommModeInfoResponse,
  GetDaqEventInfoResponse,
  GetDaqProcessorInfoResponse,
  GetDaqResolutionInfoResponse,
  GetIdResponse,
  GetPagProcessorInfoResponse,
  GetSeedResponse,
  GetStatusResponse,
  GetVersionResponse,
  ResourceFlags,
  StartStopDaqListResponse
} from '../share/xcp'

/**
 * Byte sequence accepted by XCP worker write/key helpers.
 * @category XCP
 */
export type XcpByteInput = number[] | Uint8Array | Buffer

export { AddressGranularity, ByteOrder, ChecksumType, XcpCommand, XcpErrorCode, XcpResponse }

export type {
  BuildChecksumResponse,
  ConnectResponse,
  DaqElement,
  GetCommModeInfoResponse,
  GetDaqEventInfoResponse,
  GetDaqProcessorInfoResponse,
  GetDaqResolutionInfoResponse,
  GetIdResponse,
  GetPagProcessorInfoResponse,
  GetSeedResponse,
  GetStatusResponse,
  GetVersionResponse,
  ResourceFlags,
  StartStopDaqListResponse,
  XcpCanInline,
  XcpEthInline,
  XcpInlineAddr,
  A2lAxisDescr,
  A2lAxisPts,
  A2lCharacteristic,
  A2lCompuCoeffs,
  A2lCompuCoeffsLinear,
  A2lCompuMethod,
  A2lCompuTab,
  A2lCompuTabEntry,
  A2lCompuVtab,
  A2lCompuVtabEntry,
  A2lCompuVtabRange,
  A2lCompuVtabRangeEntry,
  A2lContent,
  A2lFncValues,
  A2lFunction,
  A2lGroup,
  A2lMeasurement,
  A2lMemorySegment,
  A2lModCommon,
  A2lModuleSummary,
  A2lRecordLayout,
  A2lSummary,
  A2lSymbol,
  A2lSymbolBrief,
  A2lSymbolQuery,
  A2lSymbolQueryResult,
  A2lVersionInfo,
  A2lXcpCanInfo,
  A2lXcpEthInfo,
  A2lXcpEvent,
  A2lXcpIfData
}

function toBytes(data: XcpByteInput): number[] {
  return Array.from(data)
}

async function xcpCommand<T>(handle: string, method: string, args: unknown[] = []): Promise<T> {
  return (await emitWorkerEventWithReply('xcpApi', {
    op: 'command',
    handle,
    method,
    args
  })) as T
}

/**
 * Open an XCP connection and return an opaque handle string.
 *
 * Pass a connection name saved in the XCP window (`XcpCreateConnection('ecu')`),
 * an inline XCP-on-CAN address object ({@link XcpCanInline}), or an inline
 * XCP-on-Ethernet address ({@link XcpEthInline}).
 *
 * @param addr - Saved connection name, or an inline CAN / UDP / TCP address.
 * @param device - Optional CAN channel name. Overrides the device on a CAN connection.
 * @returns Opaque handle string to pass to the other `Xcp*` functions.
 * @throws If the saved name is unknown, the configuration is invalid, or no matching CAN device is open.
 * @category XCP
 *
 * @example
 * ```ts
 * const handle = await XcpCreateConnection('ecu')
 * // Or inline UDP:
 * const eth = await XcpCreateConnection({ transport: 'udp', ip: '127.0.0.1', port: 5555 })
 * ```
 */
export async function XcpCreateConnection(
  addr: XcpInlineAddr | string,
  device?: string
): Promise<string> {
  const handle = await emitWorkerEventWithReply('xcpApi', {
    op: 'createConnection',
    addr: typeof addr === 'string' ? undefined : addr,
    name: typeof addr === 'string' ? addr : undefined,
    device
  })
  return handle as string
}

/**
 * Close an XCP connection previously opened with {@link XcpCreateConnection}.
 *
 * @remarks
 * Stopping the project automatically closes any handles the script has not closed yet.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @returns Resolves once the underlying transport has been closed.
 * @throws If the bridge call fails.
 * @category XCP
 */
export async function XcpCloseConnection(handle: string): Promise<void> {
  await emitWorkerEventWithReply('xcpApi', { op: 'closeConnection', handle })
}

/**
 * Send `CONNECT` to the slave and negotiate its capabilities (byte order, address granularity,
 * `MAX_CTO`, `MAX_DTO`, and available resources).
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param mode - Connection mode (`0` = normal, `1` = user-defined). Defaults to `0`.
 * @returns Parsed {@link ConnectResponse} with slave properties.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpConnect(handle: string, mode = 0): Promise<ConnectResponse> {
  return xcpCommand(handle, 'connect', [mode])
}

/**
 * Send `DISCONNECT` to end the XCP session with the slave.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @returns Raw positive response payload bytes.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpDisconnect(handle: string): Promise<number[]> {
  return xcpCommand(handle, 'disconnect')
}

/**
 * Send `GET_STATUS` to read the current session status and resource protection flags.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @returns Parsed {@link GetStatusResponse}.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpGetStatus(handle: string): Promise<GetStatusResponse> {
  return xcpCommand(handle, 'getStatus')
}

/**
 * Send `SYNCH` to synchronize command execution after an error or timeout.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @returns Response payload bytes (or `[0x00]` for the standard `ERR_CMD_SYNCH` acknowledgement).
 * @throws If the handle is unknown, the slave replies with another `ERR`, or the request times out.
 * @category XCP
 */
export function XcpSynch(handle: string): Promise<number[]> {
  return xcpCommand(handle, 'synch')
}

/**
 * Send `GET_COMM_MODE_INFO` to query optional communication modes (`MAX_BS`, `MIN_ST`, queue size).
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @returns Parsed {@link GetCommModeInfoResponse}.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpGetCommModeInfo(handle: string): Promise<GetCommModeInfoResponse> {
  return xcpCommand(handle, 'getCommModeInfo')
}

/**
 * Send `GET_VERSION` (`0xC0 0x00`) to query protocol and transport layer major/minor versions.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @returns Parsed {@link GetVersionResponse}.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpGetVersion(handle: string): Promise<GetVersionResponse> {
  return xcpCommand(handle, 'getVersion')
}

/**
 * Send `GET_ID` to request slave identification metadata (e.g. A2L filename or ASCII text).
 *
 * @remarks
 * If `mode` bit 0 is clear, read the identification bytes afterwards with {@link XcpUpload}
 * or {@link XcpUploadBytes}, or use {@link XcpReadId} to perform both steps automatically.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param mode - Identification type requested (`0` = ASCII text, `1` = ASAM-MC2 filename without path/ext, etc.).
 * @returns Parsed {@link GetIdResponse}.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpGetId(handle: string, mode: number): Promise<GetIdResponse> {
  return xcpCommand(handle, 'getId', [mode])
}

/**
 * Send `GET_ID` and automatically upload the identification bytes if they were not returned inline.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param type - Identification type requested (same as `mode` in {@link XcpGetId}).
 * @returns Object containing `mode`, `length`, and the full identification `data` bytes.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpReadId(
  handle: string,
  type: number
): Promise<{ mode: number; length: number; data: number[] }> {
  return xcpCommand(handle, 'readId', [type])
}

/**
 * Send `SET_REQUEST` to request a persistent slave action (e.g. store calibration or DAQ config).
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param mode - Bit mask of requested actions (`0x01` store CAL, `0x02` store DAQ no-resume, `0x04` store DAQ resume, `0x08` clear DAQ).
 * @param sessionConfigurationId - 16-bit session configuration identifier (transmitted MSB-first per spec).
 * @returns Raw positive response payload bytes.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpSetRequest(
  handle: string,
  mode: number,
  sessionConfigurationId: number
): Promise<number[]> {
  return xcpCommand(handle, 'setRequest', [mode, sessionConfigurationId])
}

/**
 * Send `GET_SEED` to request a seed (or remaining part of a seed) for seed & key unlock.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param mode - `0` = first part of seed, `1` = remaining part of seed.
 * @param resource - Resource bit mask to unlock (`0x01` CAL/PAG, `0x04` DAQ, `0x08` STIM, `0x10` PGM).
 * @returns Parsed {@link GetSeedResponse} containing the remaining seed length and seed bytes.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpGetSeed(
  handle: string,
  mode: number,
  resource: number
): Promise<GetSeedResponse> {
  return xcpCommand(handle, 'getSeed', [mode, resource])
}

/**
 * Send `UNLOCK` with the computed key to unlock a protected slave resource.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param length - Remaining key length in bytes (including the bytes in this packet).
 * @param key - Key bytes for this packet (`number[]`, `Uint8Array`, or `Buffer`).
 * @returns Updated {@link ResourceFlags} showing which resources remain protected.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpUnlock(
  handle: string,
  length: number,
  key: XcpByteInput
): Promise<ResourceFlags> {
  return xcpCommand(handle, 'unlock', [length, toBytes(key)])
}

/**
 * Send `SET_MTA` to set the slave Memory Transfer Address pointer.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param address - 32-bit target memory address.
 * @param addressExtension - 8-bit address extension byte. Defaults to `0`.
 * @returns Raw positive response payload bytes.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpSetMta(
  handle: string,
  address: number,
  addressExtension = 0
): Promise<number[]> {
  return xcpCommand(handle, 'setMta', [address, addressExtension])
}

/**
 * Send `UPLOAD` to read `count` address-granularity elements starting at the current MTA.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param count - Number of elements to upload (integer `0..255`, must fit in `MAX_CTO`).
 * @returns Uploaded data bytes (with CAN/CAN-FD padding and AG alignment bytes removed).
 * @throws If `count` is out of range, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpUpload(handle: string, count: number): Promise<number[]> {
  return xcpCommand(handle, 'upload', [count])
}

/**
 * Upload `totalBytes` starting at the current MTA, automatically chunking across multiple
 * `UPLOAD` commands to respect `MAX_CTO` and the slave's address granularity.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param totalBytes - Total number of bytes to read (must be a non-negative multiple of address granularity).
 * @returns Concatenated uploaded data bytes.
 * @throws If `totalBytes` is invalid, the slave replies with `ERR`, or a request times out.
 * @category XCP
 */
export function XcpUploadBytes(handle: string, totalBytes: number): Promise<number[]> {
  return xcpCommand(handle, 'uploadBytes', [totalBytes])
}

/**
 * Send `SHORT_UPLOAD` to read `count` elements from an explicit address in a single command.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param count - Number of elements to upload (integer `0..255`, must fit in `MAX_CTO`).
 * @param address - 32-bit source memory address.
 * @param addressExtension - 8-bit address extension byte. Defaults to `0`.
 * @returns Uploaded data bytes (with CAN/CAN-FD padding and AG alignment bytes removed).
 * @throws If `count` is out of range, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpShortUpload(
  handle: string,
  count: number,
  address: number,
  addressExtension = 0
): Promise<number[]> {
  return xcpCommand(handle, 'shortUpload', [count, address, addressExtension])
}

/**
 * Send `BUILD_CHECKSUM` to compute a checksum over a memory block starting at the current MTA.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param blockSize - Number of address-granularity elements to include in the checksum.
 * @returns Parsed {@link BuildChecksumResponse} with algorithm type and checksum value.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpBuildChecksum(
  handle: string,
  blockSize: number
): Promise<BuildChecksumResponse> {
  return xcpCommand(handle, 'buildChecksum', [blockSize])
}

/**
 * Send `DOWNLOAD` to write `data` to the slave starting at the current MTA.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param data - Payload bytes to write (`number[]`, `Uint8Array`, or `Buffer`). Length must be a multiple of address granularity and fit in `MAX_CTO`.
 * @returns Raw positive response payload bytes.
 * @throws If `data` exceeds `MAX_CTO` or violates alignment, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpDownload(handle: string, data: XcpByteInput): Promise<number[]> {
  return xcpCommand(handle, 'download', [toBytes(data)])
}

/**
 * Send `DOWNLOAD_NEXT` as part of a master block-mode download sequence.
 *
 * @remarks
 * For intermediate packets (`remainingBlockLength > elements in data`), no slave response is
 * expected and an empty array is returned immediately. For the final packet of the block, the
 * slave `RES` payload is returned.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param remainingBlockLength - Total elements remaining in the block, including this packet.
 * @param data - Payload bytes for this packet (`number[]`, `Uint8Array`, or `Buffer`).
 * @returns Empty array for intermediate packets, or raw positive response payload bytes for the final packet.
 * @throws If `data` or `remainingBlockLength` is invalid, `MAX_BS` is exceeded, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpDownloadNext(
  handle: string,
  remainingBlockLength: number,
  data: XcpByteInput
): Promise<number[]> {
  return xcpCommand(handle, 'downloadNext', [remainingBlockLength, toBytes(data)])
}

/**
 * Send `SHORT_DOWNLOAD` to write `data` to an explicit address in a single command.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param address - 32-bit destination memory address.
 * @param addressExtension - 8-bit address extension byte.
 * @param data - Payload bytes to write (`number[]`, `Uint8Array`, or `Buffer`).
 * @returns Raw positive response payload bytes.
 * @throws If `data` exceeds `MAX_CTO` or violates alignment, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpShortDownload(
  handle: string,
  address: number,
  addressExtension: number,
  data: XcpByteInput
): Promise<number[]> {
  return xcpCommand(handle, 'shortDownload', [address, addressExtension, toBytes(data)])
}

/**
 * Send `MODIFY_BITS` to perform an atomic read-modify-write on a 32-bit word at the current MTA.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param shiftValue - Bit shift count (`0..31`).
 * @param andMask - 16-bit AND mask (shifted left by `shiftValue`).
 * @param xorMask - 16-bit XOR mask (shifted left by `shiftValue`).
 * @returns Raw positive response payload bytes.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpModifyBits(
  handle: string,
  shiftValue: number,
  andMask: number,
  xorMask: number
): Promise<number[]> {
  return xcpCommand(handle, 'modifyBits', [shiftValue, andMask, xorMask])
}

/**
 * Send `SET_CAL_PAGE` to activate a calibration data page for the given segment.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param mode - Page switch mode bit mask (`0x01` ECU, `0x02` XCP, `0x80` all segments).
 * @param segment - Logical data segment number.
 * @param page - Logical data page number.
 * @returns Raw positive response payload bytes.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpSetCalPage(
  handle: string,
  mode: number,
  segment: number,
  page: number
): Promise<number[]> {
  return xcpCommand(handle, 'setCalPage', [mode, segment, page])
}

/**
 * Send `GET_CAL_PAGE` to read the active calibration page of a segment.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param mode - Access mode (`0x01` ECU access, `0x02` XCP access).
 * @param segment - Logical data segment number.
 * @returns Active logical data page number.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpGetCalPage(handle: string, mode: number, segment: number): Promise<number> {
  return xcpCommand(handle, 'getCalPage', [mode, segment])
}

/**
 * Send `COPY_CAL_PAGE` to copy calibration data from one segment/page to another.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param srcSegment - Source logical data segment number.
 * @param srcPage - Source logical data page number.
 * @param dstSegment - Destination logical data segment number.
 * @param dstPage - Destination logical data page number.
 * @returns Raw positive response payload bytes.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpCopyCalPage(
  handle: string,
  srcSegment: number,
  srcPage: number,
  dstSegment: number,
  dstPage: number
): Promise<number[]> {
  return xcpCommand(handle, 'copyCalPage', [srcSegment, srcPage, dstSegment, dstPage])
}

/**
 * Send `GET_PAG_PROCESSOR_INFO` to query the number of calibration segments and paging properties.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @returns Parsed {@link GetPagProcessorInfoResponse}.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpGetPagProcessorInfo(handle: string): Promise<GetPagProcessorInfoResponse> {
  return xcpCommand(handle, 'getPagProcessorInfo')
}

/**
 * Send `SET_DAQ_PTR` to select a DAQ list, ODT, and ODT entry for subsequent {@link XcpWriteDaq} calls.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param daqListNumber - 16-bit DAQ list index.
 * @param odtNumber - Relative ODT index within the DAQ list.
 * @param odtEntryNumber - ODT entry index within the ODT.
 * @returns Raw positive response payload bytes.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpSetDaqPtr(
  handle: string,
  daqListNumber: number,
  odtNumber: number,
  odtEntryNumber: number
): Promise<number[]> {
  return xcpCommand(handle, 'setDaqPtr', [daqListNumber, odtNumber, odtEntryNumber])
}

/**
 * Send `WRITE_DAQ` to configure the ODT entry currently selected by {@link XcpSetDaqPtr}.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param bitOffset - Bit offset (`0..31`, or `0xFF` to ignore bit offset).
 * @param size - Size of the DAQ element in address-granularity units.
 * @param addressExtension - 8-bit address extension byte.
 * @param address - 32-bit address of the signal to measure/stimulate.
 * @returns Raw positive response payload bytes.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpWriteDaq(
  handle: string,
  bitOffset: number,
  size: number,
  addressExtension: number,
  address: number
): Promise<number[]> {
  return xcpCommand(handle, 'writeDaq', [bitOffset, size, addressExtension, address])
}

/**
 * Send `SET_DAQ_LIST_MODE` to bind a DAQ list to an event channel, prescaler, and priority.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param mode - DAQ list mode flags (e.g. `0x10` timestamp, `0x02` STIM direction).
 * @param daqListNumber - 16-bit DAQ list index.
 * @param eventChannelNumber - 16-bit event channel number.
 * @param prescaler - Transmission rate prescaler (`>= 1`).
 * @param priority - DAQ list priority (`0..255`).
 * @returns Raw positive response payload bytes.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpSetDaqListMode(
  handle: string,
  mode: number,
  daqListNumber: number,
  eventChannelNumber: number,
  prescaler: number,
  priority: number
): Promise<number[]> {
  return xcpCommand(handle, 'setDaqListMode', [
    mode,
    daqListNumber,
    eventChannelNumber,
    prescaler,
    priority
  ])
}

/**
 * Send `START_STOP_DAQ_LIST` to stop (`0`), start (`1`), or select (`2`) a single DAQ list.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param mode - `0` = stop, `1` = start, `2` = select for synchronous start/stop.
 * @param daqListNumber - 16-bit DAQ list index.
 * @returns Parsed {@link StartStopDaqListResponse} containing `firstPid`.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpStartStopDaqList(
  handle: string,
  mode: number,
  daqListNumber: number
): Promise<StartStopDaqListResponse> {
  return xcpCommand(handle, 'startStopDaqList', [mode, daqListNumber])
}

/**
 * Send `START_STOP_SYNCH` to start or stop all selected DAQ lists synchronously.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param mode - `0` = stop all, `1` = start selected, `2` = stop selected.
 * @returns Raw positive response payload bytes.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpStartStopSynch(handle: string, mode: number): Promise<number[]> {
  return xcpCommand(handle, 'startStopSynch', [mode])
}

/**
 * Send `GET_DAQ_CLOCK` to read the current slave DAQ timestamp clock.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @returns Slave timestamp value (32-bit, or 64-bit safe integer for XCP 1.4 extended format).
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpGetDaqClock(handle: string): Promise<number> {
  return xcpCommand(handle, 'getDaqClock')
}

/**
 * Send `GET_DAQ_PROCESSOR_INFO` to query slave DAQ capabilities and list/event counts.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @returns Parsed {@link GetDaqProcessorInfoResponse}.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpGetDaqProcessorInfo(handle: string): Promise<GetDaqProcessorInfoResponse> {
  return xcpCommand(handle, 'getDaqProcessorInfo')
}

/**
 * Send `GET_DAQ_RESOLUTION_INFO` to query ODT granularity, max sizes, and timestamp format.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @returns Parsed {@link GetDaqResolutionInfoResponse}.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpGetDaqResolutionInfo(handle: string): Promise<GetDaqResolutionInfoResponse> {
  return xcpCommand(handle, 'getDaqResolutionInfo')
}

/**
 * Send `GET_DAQ_EVENT_INFO` to query properties of a specific DAQ event channel.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param eventChannelNumber - 16-bit event channel index.
 * @returns Parsed {@link GetDaqEventInfoResponse}.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpGetDaqEventInfo(
  handle: string,
  eventChannelNumber: number
): Promise<GetDaqEventInfoResponse> {
  return xcpCommand(handle, 'getDaqEventInfo', [eventChannelNumber])
}

/**
 * Wait for one asynchronous DAQ, EVENT (`0xFD`), or SERV (`0xFC`) packet from the slave.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param timeout - Maximum time to wait in milliseconds. Defaults to `1000`.
 * @returns Raw packet bytes, or `null` if `timeout` elapses with no packet received.
 * @throws If the handle is unknown or the transport does not support asynchronous indications.
 * @category XCP
 */
export function XcpReadIndication(handle: string, timeout = 1000): Promise<number[] | null> {
  return xcpCommand(handle, 'readIndication', [timeout])
}

/**
 * Send `CLEAR_DAQ_LIST` to clear all ODT entries of a DAQ list.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param daqListNumber - 16-bit DAQ list index to clear.
 * @returns Raw positive response payload bytes.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpClearDaqList(handle: string, daqListNumber: number): Promise<number[]> {
  return xcpCommand(handle, 'clearDaqList', [daqListNumber])
}

/**
 * Send `FREE_DAQ` to release all dynamically allocated DAQ lists on the slave.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @returns Raw positive response payload bytes.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpFreeDaq(handle: string): Promise<number[]> {
  return xcpCommand(handle, 'freeDaq')
}

/**
 * Send `ALLOC_DAQ` to dynamically allocate `daqCount` DAQ lists on the slave.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param daqCount - Number of DAQ lists to allocate.
 * @returns Raw positive response payload bytes.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpAllocDaq(handle: string, daqCount: number): Promise<number[]> {
  return xcpCommand(handle, 'allocDaq', [daqCount])
}

/**
 * Send `ALLOC_ODT` to dynamically allocate ODTs for a DAQ list.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param daqListNumber - 16-bit DAQ list index.
 * @param odtCount - Number of ODTs to allocate in that list.
 * @returns Raw positive response payload bytes.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpAllocOdt(
  handle: string,
  daqListNumber: number,
  odtCount: number
): Promise<number[]> {
  return xcpCommand(handle, 'allocOdt', [daqListNumber, odtCount])
}

/**
 * Send `ALLOC_ODT_ENTRY` to dynamically allocate ODT entries inside an ODT.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param daqListNumber - 16-bit DAQ list index.
 * @param odtNumber - Relative ODT index within the DAQ list.
 * @param odtEntriesCount - Number of ODT entries to allocate.
 * @returns Raw positive response payload bytes.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpAllocOdtEntry(
  handle: string,
  daqListNumber: number,
  odtNumber: number,
  odtEntriesCount: number
): Promise<number[]> {
  return xcpCommand(handle, 'allocOdtEntry', [daqListNumber, odtNumber, odtEntriesCount])
}

/**
 * Send `PROGRAM_START` to enter flash programming mode on the slave.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @returns Raw positive response payload bytes (contains `COMM_MODE_PGM`, `MAX_CTO_PGM`, `MAX_BS_PGM`, `MIN_ST_PGM`, `QUEUE_SIZE_PGM`).
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpProgramStart(handle: string): Promise<number[]> {
  return xcpCommand(handle, 'programStart')
}

/**
 * Send `PROGRAM_CLEAR` to erase a range of non-volatile memory starting at the current MTA.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param mode - `0x00` = absolute access (byte/element count), `0x01` = functional access (bit mask).
 * @param clearRange - 32-bit length or functional erase mask.
 * @returns Raw positive response payload bytes.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpProgramClear(
  handle: string,
  mode: number,
  clearRange: number
): Promise<number[]> {
  return xcpCommand(handle, 'programClear', [mode, clearRange])
}

/**
 * Send `PROGRAM` to program `data` to non-volatile memory at the current MTA.
 *
 * @remarks
 * If `numberOfElements` is larger than the elements in `data`, this starts a master block-mode
 * programming transfer (returns an empty array immediately; follow up with {@link XcpProgramNext}).
 * Passing `numberOfElements = 0` and empty `data` signals the end of programming.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param numberOfElements - Total elements in this command or block.
 * @param data - Payload bytes to program (`number[]`, `Uint8Array`, or `Buffer`).
 * @returns Raw positive response payload bytes (or empty array for an intermediate block packet).
 * @throws If `data` exceeds `MAX_CTO` or violates alignment, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpProgram(
  handle: string,
  numberOfElements: number,
  data: XcpByteInput
): Promise<number[]> {
  return xcpCommand(handle, 'program', [numberOfElements, toBytes(data)])
}

/**
 * Send `PROGRAM_NEXT` to continue a master block-mode programming sequence.
 *
 * @remarks
 * Intermediate packets (`remainingBlockLength > elements in data`) are transmitted without
 * waiting for a response and return an empty array; the final packet waits for the slave `RES`.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param remainingBlockLength - Total elements remaining in the block, including this packet.
 * @param data - Payload bytes for this packet (`number[]`, `Uint8Array`, or `Buffer`).
 * @returns Empty array for intermediate packets, or raw positive response payload bytes for the final packet.
 * @throws If `data` or `remainingBlockLength` is invalid, `MAX_BS` is exceeded, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpProgramNext(
  handle: string,
  remainingBlockLength: number,
  data: XcpByteInput
): Promise<number[]> {
  return xcpCommand(handle, 'programNext', [remainingBlockLength, toBytes(data)])
}

/**
 * Send `PROGRAM_RESET` to end the programming sequence and reset the slave.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @returns Raw positive response payload bytes.
 * @throws If the handle is unknown, the slave replies with `ERR`, or the request times out.
 * @category XCP
 */
export function XcpProgramReset(handle: string): Promise<number[]> {
  return xcpCommand(handle, 'programReset')
}

/**
 * Send `PROGRAM_VERIFY` to run the slave's internal programming verification routine.
 *
 * @param handle - Connection handle returned by {@link XcpCreateConnection}.
 * @param mode - `0x00` = request to start internal routine, `0x01` = request to verify using `verificationValue`.
 * @param verificationType - 16-bit verification type / algorithm identifier.
 * @param verificationValue - 32-bit expected checksum / verification value.
 * @returns Raw positive response payload bytes.
 * @throws If the handle is unknown, the slave replies with `ERR` (e.g. `ERR_VERIFY`), or the request times out.
 * @category XCP
 */
export function XcpProgramVerify(
  handle: string,
  mode: number,
  verificationType: number,
  verificationValue: number
): Promise<number[]> {
  return xcpCommand(handle, 'programVerify', [mode, verificationType, verificationValue])
}

/**
 * Options for reading an A2L file via {@link XcpGetA2l}, {@link XcpGetA2lSymbol}, or {@link XcpGetA2lIfData}.
 * @category XCP
 */
export interface XcpA2lOptions {
  /** Target MODULE name inside the A2L project. Defaults to the first module. */
  moduleName?: string
  /** Enable strict ASAM A2L syntax checking (default `false`). */
  strict?: boolean
}

/**
 * Parse and return the structured content of an ASAM A2L file associated with an XCP connection
 * or given directly by file path.
 *
 * @remarks
 * The `target` parameter accepts:
 * - An open XCP connection handle returned by {@link XcpCreateConnection} (uses its configured `a2lFile`),
 * - A saved XCP connection name from the XCP configuration window (uses its configured `a2lFile`), or
 * - A direct `.a2l` file path (absolute or relative to the project directory).
 *
 * Parsed A2L documents are cached in the main process by file path and modification timestamp.
 * For very large A2L files, prefer {@link XcpGetA2lSummary}, {@link XcpQueryA2lSymbols},
 * or {@link XcpGetA2lSymbol} to avoid transferring tens of thousands of symbols at once.
 *
 * @param target - Open XCP connection handle, saved XCP connection name, or A2L file path.
 * @param options - Optional module selector and strictness flag.
 * @returns Full structured {@link A2lContent} for the selected module.
 * @throws If no A2L file is configured on the connection, the file cannot be read, or parsing fails.
 * @category XCP
 *
 * @example
 * ```ts
 * import { XcpCreateConnection, XcpGetA2l, XcpShortUpload, XcpCloseConnection } from 'ECB'
 *
 * Util.Init(async () => {
 *   const handle = await XcpCreateConnection('ecu')
 *   const a2l = await XcpGetA2l(handle)
 *   const speed = a2l.measurements.find((m) => m.name === 'EngineSpeed')
 *   if (speed?.ecuAddress != null) {
 *     const raw = await XcpShortUpload(handle, speed.size, speed.ecuAddress, speed.ecuAddressExtension)
 *     console.log('raw', raw)
 *   }
 *   await XcpCloseConnection(handle)
 * })
 * ```
 */
export async function XcpGetA2l(target: string, options?: XcpA2lOptions): Promise<A2lContent> {
  return (await emitWorkerEventWithReply('xcpApi', {
    op: 'getA2l',
    target,
    moduleName: options?.moduleName,
    strict: options?.strict
  })) as A2lContent
}

/**
 * Return lightweight metadata and object counts for an A2L file without transferring all symbols.
 *
 * @param target - Open XCP connection handle, saved XCP connection name, or A2L file path.
 * @param options - Optional strictness flag.
 * @returns {@link A2lSummary} with project info, per-module counts, and parser warnings.
 * @throws If no A2L file is configured on the connection, the file cannot be read, or parsing fails.
 * @category XCP
 */
export async function XcpGetA2lSummary(
  target: string,
  options?: Pick<XcpA2lOptions, 'strict'>
): Promise<A2lSummary> {
  return (await emitWorkerEventWithReply('xcpApi', {
    op: 'getA2lSummary',
    target,
    strict: options?.strict
  })) as A2lSummary
}

/**
 * Look up a single measurement, characteristic, or axis_pts definition by exact name.
 *
 * @param target - Open XCP connection handle, saved XCP connection name, or A2L file path.
 * @param name - Exact A2L identifier of the measurement, characteristic, or axis_pts.
 * @param options - Optional module selector and strictness flag.
 * @returns Resolved {@link A2lSymbol} (including its resolved `compuMethod`), or `null` if not found.
 * @throws If no A2L file is configured on the connection, the file cannot be read, or parsing fails.
 * @category XCP
 *
 * @example
 * ```ts
 * const sym = await XcpGetA2lSymbol(handle, 'EngineSpeed')
 * if (sym?.address != null && sym.size) {
 *   const bytes = await XcpShortUpload(handle, sym.size, sym.address, sym.ecuAddressExtension)
 * }
 * ```
 */
export async function XcpGetA2lSymbol(
  target: string,
  name: string,
  options?: XcpA2lOptions
): Promise<A2lSymbol | null> {
  return (await emitWorkerEventWithReply('xcpApi', {
    op: 'getA2lSymbol',
    target,
    name,
    moduleName: options?.moduleName,
    strict: options?.strict
  })) as A2lSymbol | null
}

/**
 * Search and paginate symbols (`MEASUREMENT`, `CHARACTERISTIC`, `AXIS_PTS`) inside an A2L file.
 *
 * @param target - Open XCP connection handle, saved XCP connection name, or A2L file path.
 * @param filter - Optional substring query, symbol kind filter, group name, offset, and limit.
 * @param options - Optional strictness flag.
 * @returns {@link A2lSymbolQueryResult} with total matches and the requested page of items.
 * @throws If no A2L file is configured on the connection, the file cannot be read, or parsing fails.
 * @category XCP
 */
export async function XcpQueryA2lSymbols(
  target: string,
  filter?: A2lSymbolQuery,
  options?: Pick<XcpA2lOptions, 'strict'>
): Promise<A2lSymbolQueryResult> {
  return (await emitWorkerEventWithReply('xcpApi', {
    op: 'queryA2lSymbols',
    target,
    filter,
    strict: options?.strict
  })) as A2lSymbolQueryResult
}

/**
 * Extract XCP transport parameters (CAN IDs, UDP/TCP IP & port) and DAQ events from `IF_DATA XCP`.
 *
 * @param target - Open XCP connection handle, saved XCP connection name, or A2L file path.
 * @param options - Optional module selector and strictness flag.
 * @returns Parsed {@link A2lXcpIfData}, or `null` if the module contains no XCP `IF_DATA` blocks.
 * @throws If no A2L file is configured on the connection, the file cannot be read, or parsing fails.
 * @category XCP
 */
export async function XcpGetA2lIfData(
  target: string,
  options?: XcpA2lOptions
): Promise<A2lXcpIfData | null> {
  return (await emitWorkerEventWithReply('xcpApi', {
    op: 'getA2lIfData',
    target,
    moduleName: options?.moduleName,
    strict: options?.strict
  })) as A2lXcpIfData | null
}
