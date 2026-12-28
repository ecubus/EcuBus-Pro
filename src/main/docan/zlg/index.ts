import {
  CanAddr,
  CAN_ID_TYPE,
  CanMsgType,
  CAN_ERROR_ID,
  getLenByDlc,
  CanBaseInfo,
  CanDevice,
  getTsUs,
  CanMessage
} from '../../share/can'
import { EventEmitter } from 'events'
import { cloneDeep, set } from 'lodash'
import { addrToId, CanError } from '../../share/can'
import { CanLOG } from '../../log'
import ZLG from './../build/Release/zlg.node'
import { platform } from 'os'
import { CanBase } from '../base'
import { NativePeriodChannel } from '../nativePeriod'

interface CANFrame {
  canId: number
  msgType: CanMsgType
  data: Buffer
  isEcho: boolean
}

const deviceMap = new Map<string, { device: any; channel: ZLG_CAN[] }>()

export class ZLG_CAN extends CanBase {
  event: EventEmitter
  info: CanBaseInfo
  handle: number
  channel: number
  deviceIndex: number
  index: number
  deviceType: number
  closed = false
  cnt = 0
  id: string
  log: CanLOG
  canMiniBug = false
  startTime = getTsUs()
  tsOffset: number | undefined
  private readAbort = new AbortController()
  private readonly periods = new NativePeriodChannel(this, (ts) => ts)
  override get txConfirmation(): 'queued' | 'echo' {
    return this.canMiniBug ? 'queued' : 'echo'
  }
  pendingBaseCmds = new Map<
    string,
    {
      resolve: (value: number) => void
      reject: (reason: CanError) => void
      msgType: CanMsgType
      data: Buffer
      extra?: { database?: string; name?: string }
    }[]
  >()

  rejectBaseMap = new Map<
    number,
    {
      reject: (reason: CanError) => void
      msgType: CanMsgType
    }
  >()

  rejectMap = new Map<number, Function>()
  constructor(info: CanBaseInfo) {
    super()
    this.id = info.id
    this.info = info

    const devices = ZLG_CAN.getValidDevices()
    const target = devices.find((item) => item.handle == info.handle)
    if (!target) {
      throw new Error('Invalid handle')
    }
    this.event = new EventEmitter()
    this.log = new CanLOG('ZLG', info.name, this.id, this.event)

    this.deviceType = parseInt(info.handle.split('_')[0])
    this.index = parseInt(info.handle.split('_')[1])
    this.deviceIndex = parseInt(info.handle.split('_')[2])
    const targetDevice = deviceMap.get(`${this.deviceType}_${this.index}`)
    if (targetDevice) {
      this.handle = targetDevice.device
      targetDevice.channel.push(this)
    } else {
      this.handle = ZLG.ZCAN_OpenDevice(this.deviceType, this.index, 0)

      deviceMap.set(`${this.deviceType}_${this.index}`, { device: this.handle, channel: [this] })
    }
    let ret
    let canFdAbility = false
    const detailInfo = ZLG_CAN.getValidDevices().find((item) => item.handle === info.handle)
    if (!detailInfo) {
      throw new Error('Invalid device info')
    }
    if (detailInfo.label.includes('FD')) {
      canFdAbility = true
    }

    if (canFdAbility) {
      ZLG.ZCAN_SetValue(this.handle, `${this.deviceIndex}/canfd_standard`, '0')
    }
    // if (ret != 1) {
    //   throw new Error('Set canfd standard failed')
    // }
    // ret = ZLG.ZCAN_SetValue(this.handle, `${this.deviceIndex}/set_device_recv_merge`, '1')
    // if (ret != 1) {
    //   throw new Error('Set device recv merge failed')
    // }

    ZLG.ZCAN_SetValue(
      this.handle,
      `${this.deviceIndex}/initenal_resistance`,
      info.zlgRes ? '1' : '0'
    )

    if (info.bitrate.zlgSpec) {
      const path = `${this.deviceIndex}/baud_rate_custom`
      ret = ZLG.ZCAN_SetValue(this.handle, path, info.bitrate.zlgSpec)
      if (ret != 1) {
        // ZLG.ZCAN_CloseDevice(this.handle)
        throw new Error('Set custom baud rate failed')
      }
    } else {
      if (canFdAbility) {
        const path1 = `${this.deviceIndex}/canfd_abit_baud_rate`

        ret = ZLG.ZCAN_SetValue(this.handle, path1, `${info.bitrate.freq}`)
        if (ret != 1) {
          //close device

          throw new Error('Set abit baud rate failed')
        }
        if (info.canfd && info.bitratefd) {
          const path2 = `${this.deviceIndex}/canfd_dbit_baud_rate`
          ret = ZLG.ZCAN_SetValue(this.handle, path2, `${info.bitratefd.freq}`)
          if (ret != 1) {
            throw new Error('Set dbit baud rate failed')
          }
        } else {
          const path2 = `${this.deviceIndex}/canfd_dbit_baud_rate`
          ret = ZLG.ZCAN_SetValue(this.handle, path2, `${info.bitrate.freq}`)
          if (ret != 1) {
            throw new Error('Set dbit baud rate failed')
          }
        }
      } else {
        //TIPS:ZLG CAN MINI device echo can't received, use some workarout to avoid it.
        this.canMiniBug = true
        //can device not support canfd
        const path3 = `${this.deviceIndex}/baud_rate`
        ret = ZLG.ZCAN_SetValue(this.handle, path3, `${info.bitrate.freq}`)
        if (ret != 1) {
          throw new Error('Set baud rate failed')
        }
      }
    }
    const cfg = new ZLG.ZCAN_CHANNEL_INIT_CONFIG()
    cfg.can_type = canFdAbility ? 1 : 0
    cfg.info.can.mode = 0

    this.channel = ZLG.ZCAN_InitCAN(this.handle, this.deviceIndex, cfg)
    const numHandle = new ZLG.U32Array(2)

    ZLG.handleConver(this.channel, numHandle.cast())

    if (numHandle.getitem(0) == 0 && numHandle.getitem(1) == 0) {
      throw new Error(`Init channel ${this.deviceIndex} failed`)
    }

    ret = ZLG.ZCAN_StartCAN(this.channel)
    if (ret != 1) {
      throw new Error(`Start channel ${this.deviceIndex} failed`)
    }

    ZLG.CreateTSFN(
      numHandle.getitem(0),
      numHandle.getitem(1),
      this.id,
      this.id + 'fd',
      this.callback.bind(this),
      this.callbackFd.bind(this),
      this.id + 'error',
      this.callbackError.bind(this),
      this.periods.api,
      this.canMiniBug,
      getTsUs() - this.startTime
    )
    this.periods.attach()
    this.attachCanMessage(this.busloadCb)
  }
  callbackError() {
    if (this.closed) return
    this.log.error(getTsUs() - this.startTime, 'bus error')
    this.close(true)
  }
  static loadDllPath(dllPath: string) {
    if (process.platform == 'win32') {
      ZLG.LoadDll(dllPath)
    }
  }
  _read(frame: CANFrame, ts: number) {
    if (this.canMiniBug) {
      ts = getTsUs() - this.startTime
    } else {
      if (this.tsOffset == undefined) {
        this.tsOffset = ts - (getTsUs() - this.startTime)
      }
      ts = ts - this.tsOffset
    }

    const cmdId = this.getReadBaseId(frame.canId, frame.msgType)
    if (frame.isEcho) {
      //tx confirm
      const items = this.pendingBaseCmds.get(cmdId)
      if (items?.length) {
        if (
          !frame.msgType.remote &&
          !frame.data.equals(items[0].data) &&
          this.periods.emitEcho(frame.canId, frame.msgType, frame.data, ts)
        )
          return
        const item = items.shift()!
        frame.msgType.uuid = item.msgType.uuid
        if (items.length == 0) {
          this.pendingBaseCmds.delete(cmdId)
        }

        const message: CanMessage = {
          device: this.info.name,
          dir: 'OUT',
          id: frame.canId,
          data: frame.data,
          ts: ts,
          msgType: frame.msgType,
          database: item.extra?.database,
          name: item.extra?.name
        }
        this.log.canBase(message)
        this.event.emit(this.getReadBaseId(frame.canId, message.msgType), message)
        item.resolve(ts)
      } else {
        this.periods.emitEcho(frame.canId, frame.msgType, frame.data, ts)
      }
    } else {
      //rx
      const message: CanMessage = {
        device: this.info.name,
        dir: 'IN',
        id: frame.canId,
        data: frame.data,
        ts: ts,
        msgType: frame.msgType,
        database: this.info.database
      }
      this.log.canBase(message)
      this.event.emit(cmdId, message)
    }
    // console.log('read',id.value(),dlc.value(),flag.value(),time.value())
  }
  async callback(num: number) {
    if (num == 0 || this.closed) {
      return
    }
    const frames = new ZLG.ReceiveDataArray(num)
    const ret = ZLG.ZCAN_Receive(this.channel, frames.cast(), num, 0)
    if (ret > 0) {
      for (let i = 0; i < ret; i++) {
        if (this.closed) {
          return
        }
        const frame = frames.getitem(i)
        const id = frame.frame.can_id
        const data = Buffer.alloc(frame.frame.can_dlc)
        const b = ZLG.ByteArray.frompointer(frame.frame.data)
        for (let j = 0; j < frame.frame.can_dlc; j++) {
          data[j] = b.getitem(j)
        }
        const jsFrame: CANFrame = {
          canId: id & 0x1fffffff,
          msgType: {
            idType: id & 0x80000000 ? CAN_ID_TYPE.EXTENDED : CAN_ID_TYPE.STANDARD,
            brs: false,
            canfd: false,
            remote: id & 0x40000000 ? true : false
          },
          data: data,
          isEcho: frame.frame.__pad & 0x20 ? true : false
        }
        this._read(jsFrame, frame.timestamp)
        //让出时间片
        await new Promise((resolve) => {
          setImmediate(() => {
            resolve(null)
          })
        })
        // console.log(jsFrame)
      }
      // setImmediate(()=>{this.callback(100)})
    }
  }
  async callbackFd(num: number) {
    if (num == 0 || this.closed) {
      return
    }
    const frames = new ZLG.ReceiveFDDataArray(num)
    const ret = ZLG.ZCAN_ReceiveFD(this.channel, frames.cast(), num, 0)
    if (ret > 0) {
      for (let i = 0; i < ret; i++) {
        if (this.closed) {
          return
        }
        const frame = frames.getitem(i)
        const id = frame.frame.can_id
        const data = Buffer.alloc(frame.frame.len)
        const b = ZLG.ByteArray.frompointer(frame.frame.data)
        for (let j = 0; j < data.length; j++) {
          data[j] = b.getitem(j)
        }
        const jsFrame: CANFrame = {
          canId: id & 0x1fffffff,
          msgType: {
            idType: id & 0x80000000 ? CAN_ID_TYPE.EXTENDED : CAN_ID_TYPE.STANDARD,
            brs: frame.frame.flags & 0x01 ? true : false,
            canfd: true,
            remote: id & 0x40000000 ? true : false
          },
          data: data,
          isEcho: frame.frame.flags & 0x20 ? true : false
        }
        this._read(jsFrame, frame.timestamp)
        //让出时间片
        await new Promise((resolve) => {
          setImmediate(() => {
            resolve(null)
          })
        })
      }
      // setImmediate(()=>{this.callbackFd(100)})
    }
  }
  setOption(cmd: string, val: any): any {
    return this._setOption(cmd, val)
  }
  static override getValidDevices(): CanDevice[] {
    if (process.platform == 'win32') {
      const zcanArray: CanDevice[] = [
        {
          label: 'ZCAN_USBCANFD_200U_INDEX_0_CHANNEL_0',
          id: 'ZCAN_USBCANFD_200U_INDEX_0_CHANNEL_0',
          handle: `${ZLG.ZCAN_USBCANFD_200U}_0_0`
        },
        {
          label: 'ZCAN_USBCANFD_200U_INDEX_0_CHANNEL_1',
          id: 'ZCAN_USBCANFD_200U_INDEX_0_CHANNEL_1',
          handle: `${ZLG.ZCAN_USBCANFD_200U}_0_1`
        },
        {
          label: 'ZCAN_USBCANFD_200U_INDEX_1_CHANNEL_0',
          id: 'ZCAN_USBCANFD_200U_INDEX_1_CHANNEL_0',
          handle: `${ZLG.ZCAN_USBCANFD_200U}_1_0`
        },
        {
          label: 'ZCAN_USBCANFD_200U_INDEX_1_CHANNEL_1',
          id: 'ZCAN_USBCANFD_200U_INDEX_1_CHANNEL_1',
          handle: `${ZLG.ZCAN_USBCANFD_200U}_1_1`
        },
        {
          label: 'ZCAN_USBCANFD_100U_INDEX_0_CHANNEL_0',
          id: 'ZCAN_USBCANFD_100U_INDEX_0_CHANNEL_0',
          handle: `${ZLG.ZCAN_USBCANFD_100U}_0_0`
        },
        {
          label: 'ZCAN_USBCANFD_100U_INDEX_1_CHANNEL_0',
          id: 'ZCAN_USBCANFD_100U_INDEX_1_CHANNEL_0',
          handle: `${ZLG.ZCAN_USBCANFD_100U}_1_0`
        },
        //can_fd_mini
        {
          label: 'ZCAN_USBCANFD_MINI_INDEX_0_CHANNEL_0',
          id: 'ZCAN_USBCANFD_MINI_INDEX_0_CHANNEL_0',
          handle: `${ZLG.ZCAN_USBCANFD_MINI}_0_0`
        },
        {
          label: 'ZCAN_USBCANFD_MINI_INDEX_1_CHANNEL_0',
          id: 'ZCAN_USBCANFD_MINI_INDEX_1_CHANNEL_0',
          handle: `${ZLG.ZCAN_USBCANFD_MINI}_1_0`
        },
        //can_e_mini
        {
          label: 'ZCAN_USBCAN_E_MINI_INDEX_0_CHANNEL_0',
          id: 'ZCAN_USBCAN_E_MINI_INDEX_0_CHANNEL_0',
          handle: `${ZLG.ZCAN_USBCAN_E_U}_0_0`
        },
        {
          label: 'ZCAN_USBCAN_E_MINI_INDEX_1_CHANNEL_0',
          id: 'ZCAN_USBCAN_E_MINI_INDEX_1_CHANNEL_0',
          handle: `${ZLG.ZCAN_USBCAN_E_U}_1_0`
        },
        //USBCAN2 (USBCAN-II)
        {
          label: 'ZCAN_USBCAN2_INDEX_0_CHANNEL_0',
          id: 'ZCAN_USBCAN2_INDEX_0_CHANNEL_0',
          handle: `${ZLG.ZCAN_USBCAN2}_0_0`
        },
        {
          label: 'ZCAN_USBCAN2_INDEX_0_CHANNEL_1',
          id: 'ZCAN_USBCAN2_INDEX_0_CHANNEL_1',
          handle: `${ZLG.ZCAN_USBCAN2}_0_1`
        },
        {
          label: 'ZCAN_USBCAN2_INDEX_1_CHANNEL_0',
          id: 'ZCAN_USBCAN2_INDEX_1_CHANNEL_0',
          handle: `${ZLG.ZCAN_USBCAN2}_1_0`
        },
        {
          label: 'ZCAN_USBCAN2_INDEX_1_CHANNEL_1',
          id: 'ZCAN_USBCAN2_INDEX_1_CHANNEL_1',
          handle: `${ZLG.ZCAN_USBCAN2}_1_1`
        },
        //USBCAN-2E-U
        {
          label: 'ZCAN_USBCAN_2E_U_INDEX_0_CHANNEL_0',
          id: 'ZCAN_USBCAN_2E_U_INDEX_0_CHANNEL_0',
          handle: `${ZLG.ZCAN_USBCAN_2E_U}_0_0`
        },
        {
          label: 'ZCAN_USBCAN_2E_U_INDEX_0_CHANNEL_1',
          id: 'ZCAN_USBCAN_2E_U_INDEX_0_CHANNEL_1',
          handle: `${ZLG.ZCAN_USBCAN_2E_U}_0_1`
        },
        {
          label: 'ZCAN_USBCAN_2E_U_INDEX_1_CHANNEL_0',
          id: 'ZCAN_USBCAN_2E_U_INDEX_1_CHANNEL_0',
          handle: `${ZLG.ZCAN_USBCAN_2E_U}_1_0`
        },
        {
          label: 'ZCAN_USBCAN_2E_U_INDEX_1_CHANNEL_1',
          id: 'ZCAN_USBCAN_2E_U_INDEX_1_CHANNEL_1',
          handle: `${ZLG.ZCAN_USBCAN_2E_U}_1_1`
        },
        //USBCANFD-400U
        {
          label: 'ZCAN_USBCANFD_400U_INDEX_0_CHANNEL_0',
          id: 'ZCAN_USBCANFD_400U_INDEX_0_CHANNEL_0',
          handle: `${ZLG.ZCAN_USBCANFD_400U}_0_0`
        },
        {
          label: 'ZCAN_USBCANFD_400U_INDEX_0_CHANNEL_1',
          id: 'ZCAN_USBCANFD_400U_INDEX_0_CHANNEL_1',
          handle: `${ZLG.ZCAN_USBCANFD_400U}_0_1`
        },
        {
          label: 'ZCAN_USBCANFD_400U_INDEX_0_CHANNEL_2',
          id: 'ZCAN_USBCANFD_400U_INDEX_0_CHANNEL_2',
          handle: `${ZLG.ZCAN_USBCANFD_400U}_0_2`
        },
        {
          label: 'ZCAN_USBCANFD_400U_INDEX_0_CHANNEL_3',
          id: 'ZCAN_USBCANFD_400U_INDEX_0_CHANNEL_3',
          handle: `${ZLG.ZCAN_USBCANFD_400U}_0_3`
        },
        {
          label: 'ZCAN_USBCANFD_400U_INDEX_1_CHANNEL_0',
          id: 'ZCAN_USBCANFD_400U_INDEX_1_CHANNEL_0',
          handle: `${ZLG.ZCAN_USBCANFD_400U}_1_0`
        },
        {
          label: 'ZCAN_USBCANFD_400U_INDEX_1_CHANNEL_1',
          id: 'ZCAN_USBCANFD_400U_INDEX_1_CHANNEL_1',
          handle: `${ZLG.ZCAN_USBCANFD_400U}_1_1`
        },
        {
          label: 'ZCAN_USBCANFD_400U_INDEX_1_CHANNEL_2',
          id: 'ZCAN_USBCANFD_400U_INDEX_1_CHANNEL_2',
          handle: `${ZLG.ZCAN_USBCANFD_400U}_1_2`
        },
        {
          label: 'ZCAN_USBCANFD_400U_INDEX_1_CHANNEL_3',
          id: 'ZCAN_USBCANFD_400U_INDEX_1_CHANNEL_3',
          handle: `${ZLG.ZCAN_USBCANFD_400U}_1_3`
        }
      ]
      return zcanArray
    }
    return []
  }

  static override getLibVersion(): string {
    if (process.platform == 'win32') {
      return '25.3.17.16'
    }
    return 'only support windows'
  }

  close(isReset = false, msg?: string) {
    if (this.closed) return
    if (!isReset) {
      this.closed = true
      this._close()
      ZLG.FreeTSFN(this.id)
    }

    this.readAbort.abort()

    for (const [key, value] of this.rejectBaseMap) {
      value.reject(new CanError(CAN_ERROR_ID.CAN_BUS_CLOSED, value.msgType))
    }
    this.rejectBaseMap.clear()

    //pendingBaseCmds
    for (const [key, vals] of this.pendingBaseCmds) {
      for (const val of vals) {
        val.reject(new CanError(CAN_ERROR_ID.CAN_BUS_CLOSED, val.msgType))
      }
    }
    this.pendingBaseCmds.clear()

    ZLG.ZCAN_ClearBuffer(this.channel)
    ZLG.ZCAN_ResetCAN(this.channel)
    if (isReset) {
      ZLG.ZCAN_StartCAN(this.channel)
      //this._close(CAN_ERROR_ID.CAN_BUS_CLOSED, msg)
    } else {
      this.log.close()

      const target = deviceMap.get(`${this.deviceType}_${this.index}`)
      if (target) {
        //remove this channel

        target.channel = target.channel.filter((item) => item != this)
        if (target.channel.length == 0) {
          //close device
          ZLG.ZCAN_CloseDevice(this.handle)
          deviceMap.delete(`${this.deviceType}_${this.index}`)
        }
      }
    }
  }

  writeBase(
    id: number,
    msgType: CanMsgType,
    data: Buffer,
    extra?: { database?: string; name?: string }
  ) {
    let maxLen = msgType.canfd ? 64 : 8
    if (data.length > maxLen) {
      throw new CanError(CAN_ERROR_ID.CAN_PARAM_ERROR, msgType, data)
    }
    if (msgType.canfd) {
      //detect data.length range by dlc
      if (data.length > 8 && data.length <= 12) {
        maxLen = 12
      } else if (data.length > 12 && data.length <= 16) {
        maxLen = 16
      } else if (data.length > 16 && data.length <= 20) {
        maxLen = 20
      } else if (data.length > 20 && data.length <= 24) {
        maxLen = 24
      } else if (data.length > 24 && data.length <= 32) {
        maxLen = 32
      } else if (data.length > 32 && data.length <= 48) {
        maxLen = 48
      } else if (data.length > 48) {
        maxLen = 64
      } else {
        maxLen = data.length
      }
      data = Buffer.concat([data, Buffer.alloc(maxLen - data.length).fill(0)])
    }

    const cmdId = this.getReadBaseId(id, msgType)
    //queue
    return this._writeBase(id, msgType, cmdId, data, extra)
  }
  _writeBase(
    id: number,
    msgType: CanMsgType,
    cmdId: string,
    data: Buffer,
    extra?: { database?: string; name?: string }
  ) {
    return new Promise<number>(
      (resolve: (value: number) => void, reject: (reason: CanError) => void) => {
        const item = this.pendingBaseCmds.get(cmdId)
        if (item) {
          item.push({ resolve, reject, data, msgType, extra })
        } else {
          this.pendingBaseCmds.set(cmdId, [{ resolve, reject, data, msgType, extra }])
        }

        if (msgType.canfd) {
          const frame = new ZLG.ZCAN_TransmitFD_Data()
          frame.transmit_type = 0
          let rid = id

          if (msgType.idType == CAN_ID_TYPE.EXTENDED) {
            rid += 0x80000000
          }
          if (msgType.remote) {
            rid += 0x40000000
          }
          frame.frame.can_id = rid
          //TX_ECHO_FLAG
          frame.frame.flags |= 0x20
          if (msgType.brs) {
            frame.frame.flags |= 0x01
          }
          frame.frame.len = data.length
          const b = ZLG.ByteArray.frompointer(frame.frame.data)

          for (let i = 0; i < data.length; i++) {
            b.setitem(i, data[i])
          }
          const len = ZLG.ZCAN_TransmitFD(this.channel, frame, 1)
          if (len != 1) {
            this.pendingBaseCmds.get(cmdId)?.pop()
            // const err = this.getError()
            // this.close(true)
            reject(new CanError(CAN_ERROR_ID.CAN_INTERNAL_ERROR, msgType, data))
            // this.log.error((getTsUs() - this.startTime),'bus error')
          }
        } else {
          const frame = new ZLG.ZCAN_Transmit_Data()
          frame.transmit_type = 0
          let rid = id

          if (msgType.idType == CAN_ID_TYPE.EXTENDED) {
            rid += 0x80000000
          }
          if (msgType.remote) {
            rid += 0x40000000
          }
          frame.frame.can_id = rid
          //TX_ECHO_FLAG
          frame.frame.__pad = 0x20
          if (this.canMiniBug) {
            frame.frame.__pad = 0x00
          }
          frame.frame.can_dlc = data.length
          const b = ZLG.ByteArray.frompointer(frame.frame.data)

          for (let i = 0; i < data.length; i++) {
            b.setitem(i, data[i])
          }
          const len = ZLG.ZCAN_Transmit(this.channel, frame, 1)
          if (len != 1) {
            this.pendingBaseCmds.get(cmdId)?.pop()
            // const msg = this.getError()
            reject(new CanError(CAN_ERROR_ID.CAN_INTERNAL_ERROR, msgType, data))
            // this.close(true)
            // this.log.error((getTsUs() - this.startTime),'bus error')
          } else {
            if (this.canMiniBug) {
              this._read(
                {
                  canId: id,
                  msgType: msgType,
                  isEcho: true,
                  data
                },
                getTsUs() - this.startTime
              )
            }
          }
        }
      }
    )
  }
  getError() {
    const errInfo = new ZLG.ZCAN_CHANNEL_ERR_INFO()
    ZLG.ZCAN_ReadChannelErrInfo(this.channel, errInfo)
    const errCode = errInfo.error_code
    let msg = ''
    if (errCode & 0x0001) {
      msg += 'ZCAN_ERROR_CAN_OVERFLOW '
    }
    if (errCode & 0x0002) {
      msg += 'ZCAN_ERROR_CAN_ERRALARM '
    }
    if (errCode & 0x0004) {
      msg += 'ZCAN_ERROR_CAN_PASSIVE '
    }
    if (errCode & 0x0008) {
      msg += 'ZCAN_ERROR_CAN_LOSE '
    }
    if (errCode & 0x0010) {
      msg += 'ZCAN_ERROR_CAN_BUSERR '
    }
    if (errCode & 0x0020) {
      msg += 'ZCAN_ERROR_CAN_BUSOFF '
    }
    if (errCode & 0x0040) {
      msg += 'ZCAN_ERROR_CAN_BUFFER_OVERFLOW '
    }
    if (errCode & 0x0100) {
      msg += 'ZCAN_ERROR_DEVICEOPENED '
    }
    if (errCode & 0x0200) {
      msg += 'ZCAN_ERROR_DEVICEOPEN '
    }
    if (errCode & 0x0400) {
      msg += 'ZCAN_ERROR_DEVICENOTOPEN '
    }
    if (errCode & 0x0800) {
      msg += 'ZCAN_ERROR_BUFFEROVERFLOW '
    }
    if (errCode & 0x1000) {
      msg += 'ZCAN_ERROR_DEVICENOTEXIST '
    }
    if (errCode & 0x2000) {
      msg += 'ZCAN_ERROR_LOADKERNELDLL '
    }
    if (errCode & 0x4000) {
      msg += 'ZCAN_ERROR_CMDFAILED '
    }
    if (errCode & 0x8000) {
      msg += 'ZCAN_ERROR_BUFFERCREATE '
    }
    return msg
  }
  getReadBaseId(id: number, msgType: CanMsgType): string {
    return `${id}-${msgType.canfd ? msgType.brs : false}-${msgType.remote}-${msgType.canfd}-${msgType.idType}`
  }
  readBase(id: number, msgType: CanMsgType, timeout: number) {
    return new Promise<{ data: Buffer; ts: number }>(
      (
        resolve: (value: { data: Buffer; ts: number }) => void,
        reject: (reason: CanError) => void
      ) => {
        const cmdId = this.getReadBaseId(id, msgType)
        const cnt = this.cnt
        this.cnt++
        this.rejectBaseMap.set(cnt, { reject, msgType })

        this.readAbort.signal.addEventListener('abort', () => {
          if (this.rejectBaseMap.has(cnt)) {
            this.rejectBaseMap.delete(cnt)
            reject(new CanError(CAN_ERROR_ID.CAN_BUS_CLOSED, msgType))
          }
          this.event.off(cmdId, readCb)
        })

        const readCb = (val: any) => {
          // clearTimeout(timer)
          if (this.rejectBaseMap.has(cnt)) {
            if (val instanceof CanError) {
              reject(val)
            } else {
              resolve({ data: val.data, ts: val.ts })
            }
            this.rejectBaseMap.delete(cnt)
          }
        }
        // const timer = setTimeout(() => {
        //   this.event.off(cmdId, readCb)
        //   if (this.rejectBaseMap.has(cnt)) {
        //     this.rejectBaseMap.delete(cnt)
        //     reject(new CanError(CAN_ERROR_ID.CAN_READ_TIMEOUT, msgType))
        //   }
        // }, timeout)
        this.event.once(cmdId, readCb)
      }
    )
  }
}
