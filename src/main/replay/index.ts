import path from 'path'
import { CAN_ID_TYPE, getTsUs } from '../share/can'
import type { LinMsg } from '../share/lin'
import type { ReplayCanFrame, ReplayFrame, ReplayLinFrame } from '../share/replay'
import { ReplayLOG } from '../log'
import type { ReplayItem, ReplayChannelMap, ReplayLogChannelScan } from 'src/preload/data'
import { AscReader } from './ascReader'
import { BlfReader } from './blfReader'
import { DOIP } from '../doip'
import { CanBase } from '../docan/base'
import LinBase from '../dolin/base'
import { EthBaseInfo } from '../share/doip'
import { PwmBase } from '../pwm'
import { VSomeIP_Client } from '../vsomeip'
import i18next from 'i18next'

export type { ReplayCanFrame, ReplayFrame, ReplayLinFrame } from '../share/replay'

/**
 * Reader interface for replay files
 */
export interface ReplayReader {
  init(): { total: number }
  /**
   * Read next frame with time-based backpressure
   * The reader will delay based on frame timestamps to simulate real-time playback
   */
  readFrame(): Promise<ReplayFrame | null>
  getProgress(): { current: number; total: number; percent: number }
  /** Set playback speed factor (1.0 = normal, 2.0 = 2x, 0 = as fast as possible) */
  setSpeedFactor(factor: number): void
  /** Pause the reader - readFrame() will block until resumed */
  pause(): void
  /** Resume the reader */
  resume(): void
  close(): void
  /** Measurement start time in ms since epoch (UTC), if available from file header */
  measurementStartTimeMs?: number
  /** ASC frames with symbolic names and no usable numeric CAN ID. */
  readonly skippedSymbolicFrames?: number
}

/**
 * Replay state
 */
export type ReplayState = 'idle' | 'running' | 'paused' | 'stopped' | 'completed'

/**
 * Main Replay class - orchestrates file reading
 * Time-based backpressure is handled internally by the readers
 */
export class Replay {
  private config: ReplayItem
  private reader: ReplayReader | null = null
  private log: ReplayLOG
  private state: ReplayState = 'idle'
  private currentRepeat: number = 0
  private speedFactor: number = 1.0
  private runningPromise: Promise<void> | null = null
  private lastProgressPercent: number | null = null
  private channelIdMap: Map<number, ReplayChannelMap | undefined> = new Map()
  private tsOffset: number = 0
  /** Log channels that already produced an unmapped-channel warning. */
  private warnedMissingChannels: Set<number> = new Set()
  private droppedUnmappedFrames = 0
  private dropSummaryEmitted = false
  /** Cache: `${databaseId}|${frameId}|${idType}` -> { database, name } or null (not found) */
  private frameDbInfoCache: Map<string, { database: string; name: string } | null> = new Map()
  constructor(
    config: ReplayItem,
    private projectInfo: { path: string; name: string },
    private canBaseMap: Map<string, CanBase>,
    private linBaseMap: Map<string, LinBase>,
    private doips: DOIP[],
    private ethBaseMap: Map<string, EthBaseInfo>,
    private pwmBaseMap: Map<string, PwmBase>,
    private someipMap: Map<string, VSomeIP_Client>
  ) {
    this.config = config
    this.speedFactor = config.speedFactor ?? 1.0
    this.log = new ReplayLOG(config.id)
    if (!path.isAbsolute(this.config.filePath)) {
      this.config.filePath = path.join(this.projectInfo.path, this.config.filePath)
    }
  }

  private createReader(): ReplayReader {
    switch (this.config.format) {
      case 'asc':
        return new AscReader(this.config.filePath, this.speedFactor)
      case 'blf':
        return new BlfReader(this.config.filePath, this.speedFactor)
      default:
        throw new Error(`Reader not implemented for format: ${this.config.format}`)
    }
  }

  private findChannelMap(logChannel: number): ReplayChannelMap | undefined {
    if (this.channelIdMap.has(logChannel)) {
      return this.channelIdMap.get(logChannel)
    }
    const channelMap = this.config.channelMap?.find((m) => m.logChannel === logChannel)
    // Cache misses too. A log on the wrong channel can be hundreds of thousands of frames.
    this.channelIdMap.set(logChannel, channelMap)
    return channelMap
  }

  private mappedChannelList(): string {
    const mapped = [...new Set((this.config.channelMap ?? []).map((item) => item.logChannel))].sort(
      (a, b) => a - b
    )
    if (mapped.length === 0) {
      return i18next.t('uds.network.replayConfig.messages.noMappedChannels')
    }
    return mapped.join(', ')
  }

  private emitReplayWarning(msg: string): void {
    this.log.warn(msg)
    global.sysLog.warn(msg)
  }

  /**
   * Frames with no matching target are ignored. Warn once per missing channel so a
   * long log does not flood the system log, and count the drops for the summary.
   */
  private noteUnmappedFrame(
    logChannel: number,
    reason: 'unmappedChannel' | 'noLinTarget' = 'unmappedChannel'
  ): void {
    this.droppedUnmappedFrames++
    if (this.warnedMissingChannels.has(logChannel)) return
    this.warnedMissingChannels.add(logChannel)
    this.emitReplayWarning(
      i18next.t(`uds.network.replayConfig.messages.${reason}`, {
        name: this.config.name,
        channel: logChannel,
        mapped: this.mappedChannelList()
      })
    )
  }

  private finishDropReport(): void {
    if (this.dropSummaryEmitted) return
    this.dropSummaryEmitted = true
    if (this.droppedUnmappedFrames === 0) return
    const channels = [...this.warnedMissingChannels].sort((a, b) => a - b).join(', ')
    this.emitReplayWarning(
      i18next.t('uds.network.replayConfig.messages.droppedFrames', {
        name: this.config.name,
        count: this.droppedUnmappedFrames,
        channels
      })
    )
  }

  /**
   * Get DBC or LDF information by frame ID. Uses cache to avoid repeated lookups.
   * Returns undefined if base has no database or frame id not found in database.
   */
  private getFrameDbInfo(
    databaseId: string,
    frame: ReplayCanFrame | LinMsg
  ): { database: string; name: string } | undefined {
    const cacheKey =
      'frameId' in frame
        ? `${databaseId}|${frame.frameId}|LIN`
        : `${databaseId}|${frame.id}|${frame.msgType.idType}`
    const cached = this.frameDbInfoCache.get(cacheKey)
    if (cached !== undefined) {
      return cached ?? undefined
    }
    const db = global.dataSet?.database
    let name: string | undefined
    if ('frameId' in frame) {
      const frames = db?.lin?.[databaseId]?.frames
      name = frames && Object.values(frames).find((f) => f.id === frame.frameId)?.name
    } else {
      const isExtended = frame.msgType.idType === CAN_ID_TYPE.EXTENDED
      name = db?.can?.[databaseId]?.messages.find(
        (m) => m.id === frame.id && m.is_extended_frame === isExtended
      )?.name
    }
    const result = name !== undefined ? { database: databaseId, name } : null
    this.frameDbInfoCache.set(cacheKey, result)
    return result ?? undefined
  }

  /**
   * Start replay
   */
  start() {
    if (this.state === 'running') {
      return
    }

    try {
      this.reader = this.createReader()
      this.reader.init()
      this.channelIdMap.clear()
      this.frameDbInfoCache.clear()
      this.warnedMissingChannels.clear()
      this.droppedUnmappedFrames = 0
      this.dropSummaryEmitted = false

      this.state = 'running'
      this.currentRepeat = 0
      this.tsOffset = getTsUs() - global.startTs
      // Run the replay loop
      this.runningPromise = this.runLoop()
      this.log.start(this.config.filePath, this.config.format)
    } catch (error: any) {
      global.sysLog.error(
        i18next.t('uds.network.replayConfig.messages.startFailed', { msg: error.message })
      )
      this.stop(error.message)
      throw error
    }
  }

  /**
   * Main replay loop - reads frames with time-based backpressure from reader
   */
  private async runLoop(): Promise<void> {
    while (this.state === 'running' && this.reader) {
      try {
        // Reader handles time-based backpressure internally
        const frame = await this.reader.readFrame()

        if (frame === null) {
          // End of file
          await this.handleStreamEnd()
          if (this.state !== 'running') {
            break
          }
          continue
        }
        this.processReplayFrame(frame)
      } catch (error: any) {
        this.log.error(error.message)
        this.stop()
        break
      }
    }
  }

  private processReplayFrame(frame: ReplayFrame): void {
    if (this.reader) {
      const progress = this.reader.getProgress()
      const intPercent = Math.floor(progress.percent)
      if (this.lastProgressPercent === null || intPercent !== this.lastProgressPercent) {
        this.lastProgressPercent = intPercent
        this.log.progress(progress.current, progress.total, intPercent, this.currentRepeat)
      }
    }
    const channelMap = this.findChannelMap(frame.channel)
    if (!channelMap) {
      this.noteUnmappedFrame(frame.channel)
      return
    }
    // Replay is offline only, including projects saved with the old online default.
    const ts = frame.ts + this.tsOffset
    const startMs = this.reader?.measurementStartTimeMs ?? 0
    const isMessage = frame.bus === 'lin' ? frame.method === 'linBase' : !frame.isError
    const useOriginalTime = isMessage && this.config.useOriginalTime !== false && startMs > 0
    const absTimeStr = useOriginalTime
      ? new Date(startMs + frame.ts / 1000).toISOString().slice(0, 23).replace('T', ' ')
      : undefined

    if (frame.bus === 'lin') {
      this.processLinFrame(frame, channelMap.deviceIds, ts, absTimeStr)
      return
    }
    for (const deviceId of channelMap.deviceIds) {
      const base = this.canBaseMap.get(deviceId)
      if (!base) continue
      if (frame.isError) {
        base.log.error(ts, 'error frame')
        continue
      }

      const message = { ...frame, ts }
      // canBase emits synchronously. A listener must not change another target's frame.
      if (channelMap.deviceIds.length > 1) {
        message.msgType = { ...frame.msgType }
        message.data = Buffer.from(frame.data)
      }
      if (useOriginalTime) {
        message.originalTs = frame.ts
        message.absTimeStr = absTimeStr
      }
      if (base.info.database) {
        const dbInfo = this.getFrameDbInfo(base.info.database, frame)
        if (dbInfo) {
          message.database = dbInfo.database
          message.name = dbInfo.name
        }
      }
      base.log.canBase(message)
    }
  }

  private processLinFrame(
    frame: ReplayLinFrame,
    deviceIds: string[],
    ts: number,
    absTimeStr?: string
  ): void {
    let delivered = false
    for (const deviceId of deviceIds) {
      // A numeric channel can carry both CAN and LIN. Only notify matching LIN listeners.
      const base = this.linBaseMap.get(deviceId)
      if (!base) continue
      delivered = true
      if (frame.method === 'linEvent') {
        base.log.sendEvent(frame.msg, ts)
        continue
      }
      const message = frame.message && { ...frame.message, ts, device: base.info.name }
      if (message && deviceIds.length > 1) message.data = Buffer.from(message.data)
      if (frame.method === 'linError') {
        base.log.error(ts, frame.msg, message)
      } else if (message) {
        if (absTimeStr) {
          message.originalTs = frame.ts
          message.absTimeStr = absTimeStr
        }
        if (base.info.database) {
          const dbInfo = this.getFrameDbInfo(base.info.database, message)
          if (dbInfo) Object.assign(message, dbInfo)
        }
        base.log.linBase(message)
      }
    }
    if (!delivered) this.noteUnmappedFrame(frame.channel, 'noLinTarget')
  }

  private async handleStreamEnd(): Promise<void> {
    if (this.state !== 'running') return

    const repeatCount = this.config.repeatCount ?? 1
    this.currentRepeat++
    const skipped = this.reader?.skippedSymbolicFrames
    if (this.currentRepeat === 1 && skipped) {
      this.emitReplayWarning(
        i18next.t('uds.network.replayConfig.messages.skippedSymbolicFrames', {
          name: this.config.name,
          count: skipped
        })
      )
    }

    if (repeatCount === 0 || this.currentRepeat < repeatCount) {
      // Repeat: close current reader and create new one
      this.reader?.close()
      this.reader = this.createReader()
      this.reader.init()
      this.tsOffset = getTsUs() - global.startTs
    } else {
      // Completed
      this.finishDropReport()
      this.state = 'completed'
      this.log.stop('completed')
      this.cleanup()
    }
  }

  /**
   * Stop replay
   */
  stop(reason?: string): void {
    if (this.state === 'stopped' || this.state === 'idle') {
      return
    }

    this.finishDropReport()
    this.state = 'stopped'
    this.log.stop(reason || 'user stopped')
    this.cleanup()
  }

  /**
   * Pause replay - reader will block on next readFrame()
   */
  pause(): void {
    if (this.state !== 'running') return

    this.state = 'paused'
    this.log.pause()
    this.reader?.pause()
  }

  /**
   * Resume replay
   */
  resume(): void {
    if (this.state !== 'paused') return

    this.state = 'running'
    this.log.resume()
    this.reader?.resume()
  }

  /**
   * Set speed factor - affects reader's time-based backpressure
   */
  setSpeedFactor(factor: number): void {
    this.speedFactor = factor
    this.reader?.setSpeedFactor(factor)
  }

  getState(): ReplayState {
    return this.state
  }

  getProgress(): { current: number; total: number; percent: number; repeat: number } {
    const progress = this.reader?.getProgress() || { current: 0, total: 0, percent: 0 }
    return { ...progress, repeat: this.currentRepeat }
  }

  private cleanup(): void {
    if (this.reader) {
      this.reader.close()
      this.reader = null
    }
  }

  close(): void {
    this.stop('closed')
    this.log.close()
  }
}

export default Replay

/** Frames inspected when suggesting channel-map rows from a log file. */
export const REPLAY_CHANNEL_SCAN_LIMIT = 4096

/**
 * Collect distinct CAN and LIN log channels from the start of a replay file.
 * Stops after `limit` frames so picking a large BLF does not read the whole log.
 */
export async function scanReplayLogChannels(
  filePath: string,
  format: 'asc' | 'blf',
  limit = REPLAY_CHANNEL_SCAN_LIMIT
): Promise<ReplayLogChannelScan> {
  const reader: ReplayReader =
    format === 'asc' ? new AscReader(filePath, 0) : new BlfReader(filePath, 0)
  const channels = new Set<number>()
  const linChannels = new Set<number>()
  let scanned = 0
  try {
    reader.init()
    // Include one extra frame to distinguish an exact-size file from a partial scan.
    while (scanned <= limit) {
      const frame = await reader.readFrame()
      if (!frame) break
      channels.add(frame.channel)
      if (frame.bus === 'lin') linChannels.add(frame.channel)
      scanned++
    }
    const truncated = scanned > limit
    const result: ReplayLogChannelScan = {
      channels: [...channels].sort((a, b) => a - b),
      truncated,
      scanned
    }
    if (linChannels.size) result.linChannels = [...linChannels].sort((a, b) => a - b)
    // The transform can read ahead. Only a complete scan has an exact count.
    if (!truncated && reader.skippedSymbolicFrames) {
      result.skippedSymbolicFrames = reader.skippedSymbolicFrames
    }
    return result
  } finally {
    reader.close()
  }
}
