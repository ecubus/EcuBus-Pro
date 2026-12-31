import { CAN_ID_TYPE, CanMessage, CanMsgType, getTsUs } from '../share/can'
import type { CanBase } from './base'

type NativePeriodApi = {
  start(
    frame: {
      id: number
      extendId: boolean
      remoteFrame: boolean
      brs: boolean
      canfd: boolean
      data: Buffer
    },
    periodSec: number
  ): string
  change(taskId: string, data: Buffer): void
  stop(taskId: string): boolean | void
  delayUs(taskId: string): number
  notify(taskId: string, error: string | null, data?: Buffer, ts?: number): void
}

/** Optional native API populated by CreateTSFN on a single CAN channel. */
export class NativePeriodChannel {
  private readonly tasks = new Map<string, CanMessage>()
  private readonly startTime = getTsUs()
  readonly api: Partial<NativePeriodApi> = {
    notify: (taskId, error, data, ts) => {
      const msg = this.tasks.get(taskId)
      if (!msg) return
      if (error) {
        this.base.log.error(
          getTsUs() - this.startTime,
          `Periodic CAN TX 0x${msg.id.toString(16)} failed: ${error}`
        )
      } else if (data && ts !== undefined && this.txTime) {
        this.emit(msg, data, this.txTime(ts))
      }
    }
  }

  constructor(
    private readonly base: CanBase,
    // Only for devices that return a timestamp directly instead of an echo.
    private readonly txTime?: (timestamp: number) => number,
    private readonly publish?: (frame: CanMessage) => void
  ) {}

  attach() {
    const { start, stop, change, delayUs } = this.api
    if (!start || !stop || !change || !delayUs) return
    this.base.startPeriodSend = (message, period) => {
      const { msgType } = message
      if (this.base.info.silent) throw new Error('CAN channel is in silent mode')
      if (msgType.canfd && !this.base.info.canfd) throw new Error('CAN FD is disabled')
      const id = start(
        {
          id: message.id,
          extendId: msgType.idType === CAN_ID_TYPE.EXTENDED,
          remoteFrame: !!msgType.remote,
          brs: !!msgType.brs,
          canfd: !!msgType.canfd,
          data: message.data
        },
        period / 1000
      )
      this.tasks.set(id, { ...message, msgType: { ...msgType } })
      return id
    }
    this.base.stopPeriodSend = (id) => {
      const msg = this.tasks.get(id)
      if (!msg) return true
      this.tasks.delete(id)
      if (stop(id) === false) {
        this.base.log.error(
          getTsUs() - this.startTime,
          `Cannot confirm periodic CAN 0x${msg.id.toString(16)} stopped. Check the device.`
        )
        return false
      }
      return true
    }
    this.base.changePeriodData = (id, data) => {
      const message = this.tasks.get(id)
      if (message) {
        change(id, data)
        message.data = data
      }
    }
    this.base.getPeriodDelayUs = delayUs
  }

  /** A physical echo carries the actual transmitted data, even after an update. */
  emitEcho(id: number, type: CanMsgType, data: Buffer, ts: number, dlc?: number) {
    let candidate: CanMessage | undefined
    for (const msg of this.tasks.values()) {
      if (
        msg.id !== id ||
        msg.msgType.idType !== type.idType ||
        msg.msgType.canfd !== type.canfd ||
        msg.msgType.remote !== type.remote ||
        (type.canfd && msg.msgType.brs !== type.brs)
      )
        continue
      candidate = msg
      if (data.equals(msg.data)) break
    }
    if (!candidate) return false
    this.emit(candidate, data, ts, dlc, type)
    return true
  }

  private emit(msg: CanMessage, data: Buffer, ts: number, dlc?: number, type?: CanMsgType) {
    const frame: CanMessage = {
      device: this.base.info.name,
      dir: 'OUT',
      id: msg.id,
      data,
      dlc,
      ts,
      msgType: { ...msg.msgType, ...type, uuid: msg.msgType.uuid },
      database: msg.database,
      name: msg.name
    }
    if (this.publish) return this.publish(frame)
    this.base.log.canBase(frame)
    this.base.event.emit(this.base.getReadBaseId(frame.id, frame.msgType), frame)
  }
}
