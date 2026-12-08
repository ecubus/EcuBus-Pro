import {
  getPID,
  LIN_ERROR_ID,
  LIN_SCH_TYPE,
  LinBaseInfo,
  LinChecksumType,
  LinDevice,
  LinDirection,
  LinError,
  LinMode,
  LinMsg
} from '../../share/lin'
import { VECTOR, VECTOR_CAN } from '../../docan/vector'
import { isVectorLinChannel, XL_BUS_TYPE_LIN } from '../../docan/vector/channel'
import { v4 } from 'uuid'
import { queue, QueueObject } from 'async'
import { LinLOG } from 'src/main/log'
import EventEmitter from 'events'
import LinBase, { LinWriteOpt, QueueItem } from '../base'
import { getTsUs } from 'src/main/share/can'
import { LDF } from 'src/renderer/src/database/ldfParse'

export class VectorLin extends LinBase {
  queue = queue((task: QueueItem, cb) => {
    if (task.discard) {
      cb()
    } else {
      this._write(task.data).then(task.resolve).catch(task.reject).finally(cb)
    }
  }, 1)
  private lastFrame: Map<number, LinMsg> = new Map()
  event = new EventEmitter()
  pendingPromise?: {
    resolve: (msg: LinMsg) => void
    reject: (error: LinError) => void
    sendMsg: LinMsg
  }

  static loadDllPath(dllPath: string) {
    VECTOR_CAN.loadDllPath(dllPath)
  }

  static getLibVersion() {
    return VECTOR_CAN.getLibVersion()
  }

  startTs: number
  offsetTs = 0
  offsetInit = false
  log: LinLOG
  db?: LDF

  handle: number
  channel: number = 0
  index: number //设备索引
  deviceType: number //设备类型
  deviceIndex: number
  private channelConfig: any
  private channelMask = 0
  private PermissionMask = new VECTOR.XLACCESS()
  private PortHandle = new VECTOR.XLPORTHANDLE()
  private portOpened = false
  private tsfnCreated = false
  constructor(public info: LinBaseInfo) {
    super(info)

    //'0:0' = 第几路总线：通道索引
    this.index = parseInt(info.device.handle.split(':')[1]) //通道索引： :0
    this.deviceType = parseInt(info.device.handle.split('_')[0]) //父类中设备类型：XL_HWTYPE_VN1611
    this.deviceIndex = parseInt(info.device.handle.split('_')[2]) //通道索引：_0

    this.handle = 1
    // 驱动初始化

    let xlStatus = 0
    const DrvConfig = new VECTOR.XL_DRIVER_CONFIG()
    xlStatus = VECTOR.xlGetDriverConfig(DrvConfig) //获取/打印硬件配置g_xlDrvConfig
    if (xlStatus !== 0) {
      throw new Error(this.getError(xlStatus))
    } else {
      if (Number.isNaN(this.index) || this.index < 0 || this.index >= DrvConfig.channelCount) {
        throw new Error(`Invalid Vector LIN channel handle: ${info.device.handle}`)
      }
      const channles = VECTOR.CHANNEL_CONFIG.frompointer(DrvConfig.channel) //通道配置
      this.channelConfig = channles.getitem(this.index) //通道数组索引
    }

    if (!isVectorLinChannel(this.channelConfig)) {
      const channelName = String(this.channelConfig.name ?? '').replace(/\0/g, '')
      throw new Error(`Vector channel ${channelName || this.index} does not support LIN`)
    }

    // 通道掩码计算
    this.channelMask = VECTOR.xlGetChannelMask(
      this.channelConfig.hwType,
      this.channelConfig.hwIndex,
      this.channelConfig.hwChannel
    )

    // 总线类型处理
    try {
      this.PermissionMask.assign(this.channelMask)
      xlStatus = VECTOR.xlOpenPort(
        this.PortHandle.cast(),
        'EcuBus-Pro',
        this.channelMask,
        this.PermissionMask.cast(),
        256,
        3,
        XL_BUS_TYPE_LIN
      )
      if (xlStatus !== 0) {
        VECTOR.xlClosePort(this.PortHandle.value())
        throw new Error(this.getError(xlStatus))
      }
      this.portOpened = true
      if (this.PermissionMask.value() == 0) {
        throw new Error('PermissionMask failed')
      }

      const baudRate = Number(info.baudRate)
      if (!Number.isFinite(baudRate) || baudRate <= 0) {
        throw new Error(`Invalid LIN baud rate: ${info.baudRate}`)
      }

      const LinStatPar = new VECTOR.XLlinStatPar()
      LinStatPar.LINMode = info.mode == LinMode.MASTER ? 1 : 2
      LinStatPar.baudrate = baudRate
      LinStatPar.LINVersion = 3
      LinStatPar.reserved = 0
      xlStatus = VECTOR.xlLinSetChannelParams(
        this.PortHandle.value(),
        this.channelMask,
        LinStatPar
      )
      if (xlStatus !== 0) {
        throw new Error(this.getError(xlStatus))
      }

      const LinDLC = new VECTOR.UINT8ARRAY(64)
      for (let j = 0; j < 64; j++) {
        LinDLC.setitem(j, 8)
      }
      xlStatus = VECTOR.xlLinSetDLC(this.PortHandle.value(), this.channelMask, LinDLC.cast())
      if (xlStatus !== 0) {
        throw new Error(this.getError(xlStatus))
      }

      xlStatus = VECTOR.xlActivateChannel(
        this.PortHandle.value(),
        this.channelMask,
        XL_BUS_TYPE_LIN,
        8
      )
      if (xlStatus !== 0) {
        throw new Error(this.getError(xlStatus))
      }

      xlStatus = VECTOR.xlFlushReceiveQueue(this.PortHandle.value())
      if (xlStatus !== 0) {
        throw new Error(this.getError(xlStatus))
      }

      VECTOR.CreateTSFN(
        this.PortHandle.value(),
        this.info.id,
        this.callback.bind(this),
        this.channelMask,
        false
      )
      this.tsfnCreated = true

      this.log = new LinLOG('VECTOR', info.name, this.info.device.id, this.event)
      this.startTs = getTsUs()

      if (info.database) {
        this.db = global.dataSet.database.lin[info.database]
      }

      for (let i = 0; i <= 0x3f; i++) {
        const checksum = i == 0x3c || i == 0x3d ? LinChecksumType.CLASSIC : LinChecksumType.ENHANCED
        this.setEntry(i, 8, LinDirection.RECV_AUTO_LEN, checksum, Buffer.alloc(8), 0)
      }
      // this.getEntrys()
      // this.wakeup()
    } catch (error) {
      if (this.tsfnCreated) {
        VECTOR.FreeTSFN(this.info.id)
        this.tsfnCreated = false
      }
      if (this.portOpened) {
        VECTOR.xlDeactivateChannel(this.PortHandle.value(), this.channelMask)
        VECTOR.xlClosePort(this.PortHandle.value())
        this.portOpened = false
      }
      throw error
    }
  }

  setEntry(
    frameId: number,
    length: number,
    dir: LinDirection,
    checksumType: LinChecksumType,
    initData: Buffer,
    flag: number
  ) {
    if (this.info.mode == LinMode.SLAVE) {
      //从机模式，仅回复数据
      let xlStatus = 0
      const framedata = new VECTOR.s_xl_lin_msg()
      framedata.id = frameId
      framedata.dlc = length
      const b = VECTOR.UINT8ARRAY.frompointer(framedata.data)
      for (let i = 0; i < length; i++) {
        b.setitem(i, initData[i])
      }
      xlStatus = VECTOR.xlLinSetSlave(
        this.PortHandle.value(),
        this.channelMask,
        framedata.id,
        framedata.data,
        framedata.dlc,
        checksumType == LinChecksumType.ENHANCED ? 0x200 : 0x100
      )
      if (xlStatus !== 0) {
        // throw new Error(this.getError(xlStatus))
      }
    }
  }

  async callback() {
    let num = 100
    let xlStatus = 0
    const len = new VECTOR.UINT32()
    len.assign(num)
    const frames = new VECTOR.XLEVENT(num)

    xlStatus = VECTOR.xlReceive(this.PortHandle.value(), len, frames.cast())
    if (xlStatus === 10) {
      return
    }
    num = len.value()
    if (xlStatus === 10) {
      return
    }
    for (let i = 0; i < num; i++) {
      const recvxlevent = frames.getitem(i)
      let ts = recvxlevent.timeStamp
      if (!this.offsetInit) {
        this.offsetTs = ts - (getTsUs() - this.startTs)
        this.offsetInit = true
      }
      ts -= this.offsetTs

      if (recvxlevent.tag == 20) {
        const recvMsg = recvxlevent.tagData.linMsgApi
        const data = Buffer.alloc(recvMsg.linMsg.dlc)
        const b = VECTOR.UINT8ARRAY.frompointer(recvMsg.linMsg.data)
        for (let j = 0; j < recvMsg.linMsg.dlc; j++) {
          data[j] = b.getitem(j)
        }
        const frameId = recvMsg.linMsg.id & 0x3f
        const msg: LinMsg = {
          frameId: frameId,
          data: data,
          direction: recvMsg.linMsg.flags == 0x40 ? LinDirection.SEND : LinDirection.RECV,
          checksumType:
            this.pendingPromise?.sendMsg.checksumType ||
            (frameId == 0x3c || frameId == 0x3d
              ? LinChecksumType.CLASSIC
              : LinChecksumType.ENHANCED),
          checksum: recvMsg.linMsg.crc,
          database: this.info.database,
          device: this.info.name
        }

        let error = false
        if ((recvMsg.linMsg.flags & 0x81) == 0) {
          this.lastFrame.set(msg.frameId, msg)
        } else {
          error = true
        }

        let isEvent = false
        if (this.pendingPromise && this.pendingPromise.sendMsg.frameId == (msg.frameId & 0x3f)) {
          this.pendingPromise.sendMsg.data = msg.data
          this.pendingPromise.sendMsg.ts = ts
          this.pendingPromise.sendMsg.device = msg.device

          if (error) {
            this.log.error(ts, 'checksum error', this.pendingPromise.sendMsg)
            this.pendingPromise.reject(
              new LinError(
                LIN_ERROR_ID.LIN_BUS_ERROR,
                this.pendingPromise.sendMsg,
                'checksum error'
              )
            )
          } else {
            this.log.linBase(this.pendingPromise.sendMsg)
            this.event.emit(`${msg.frameId}`, this.pendingPromise.sendMsg)
            this.pendingPromise.resolve(this.pendingPromise.sendMsg)
          }
          this.pendingPromise = undefined
        } else {
          //slave
          msg.ts = ts
          if (this.db) {
            // Find matching frame or event frame
            let frameName: string | undefined

            let publish: string | undefined

            // Check regular frames
            for (const fname in this.db.frames) {
              if (this.db.frames[fname].id === msg.frameId) {
                frameName = fname
                publish = this.db.frames[fname].publishedBy
                break
              }
            }

            // Check event triggered frames
            if (!frameName) {
              for (const ename in this.db.eventTriggeredFrames) {
                const eventFrame = this.db.eventTriggeredFrames[ename]
                if (eventFrame.frameId === msg.frameId) {
                  frameName = ename
                  isEvent = true
                  break
                }
              }
            }

            // Enrich message with database info if frame found
            if (frameName) {
              msg.name = frameName
              msg.workNode = publish
              msg.isEvent = isEvent
            }
          }
          if (error) {
            this.log.error(ts, 'checksum error', msg)
          } else {
            if (isEvent && this.db) {
              const pid = msg.data[0] & 0x3f
              for (const fname in this.db.frames) {
                if (this.db.frames[fname].id === pid) {
                  msg.workNode = this.db.frames[fname].publishedBy
                  break
                }
              }
            }
            this.log.linBase(msg)
            this.event.emit(`${msg.frameId}`, msg)
          }
        }
      } else if (recvxlevent.tag == 25) {
        this.log.sendEvent('busSleep', ts)
      } else if (recvxlevent.tag == 24) {
        this.log.sendEvent('busWakeUp', ts)
      } else if (recvxlevent.tag == 21 || recvxlevent.tag == 22 || recvxlevent.tag == 23) {
        //error msg
        const msg =
          recvxlevent.tag == 21
            ? 'message error'
            : recvxlevent.tag == 22
              ? 'sync error'
              : 'no answer'

        if (this.pendingPromise) {
          this.pendingPromise.sendMsg.ts = ts

          this.log.error(ts, msg, this.pendingPromise.sendMsg)
          this.pendingPromise.reject(
            new LinError(LIN_ERROR_ID.LIN_BUS_ERROR, this.pendingPromise.sendMsg, msg)
          )

          this.pendingPromise = undefined
        }
      } else if (recvxlevent.tag == 26) {
        const recvMsg = recvxlevent.tagData.linMsgApi
        if (
          this.pendingPromise &&
          this.pendingPromise.sendMsg.frameId == (recvMsg.linCRCinfo.id & 0x3f)
        ) {
          if (recvMsg.linCRCinfo.flags == 0) {
            this.pendingPromise.sendMsg.checksumType = LinChecksumType.CLASSIC
          } else if (recvMsg.linCRCinfo.flags == 1) {
            this.pendingPromise.sendMsg.checksumType = LinChecksumType.ENHANCED
          }
        }
        //do nothing XL_LIN_CRCINFO
      } else {
        this.log.error(ts, 'internal error')
      }

      await new Promise((resolve) => {
        setImmediate(() => {
          resolve(null)
        })
      })
    }
  }

  close() {
    VECTOR.FreeTSFN(this.info.id)
    VECTOR.xlDeactivateChannel(this.PortHandle.value(), this.channelMask) //所选的通道退出总线。如果没有其他情况，通道将被禁用激活通道的端口。
    VECTOR.xlClosePort(this.PortHandle.value()) //这个函数关闭一个端口并禁用它的通道
  }

  async _write(m: LinMsg): Promise<number> {
    return new Promise<number>((resolve, reject) => {
      let xlStatus = 0
      const framedata = new VECTOR.s_xl_lin_msg()
      framedata.id = m.frameId
      framedata.dlc = Math.min(m.data.length, 8)
      const checksum = new VECTOR.UINT16()
      checksum.assign(m.checksumType == LinChecksumType.CLASSIC ? 0x100 : 0x200)
      const b = VECTOR.UINT8ARRAY.frompointer(framedata.data)
      for (let i = 0; i < framedata.dlc; i++) {
        b.setitem(i, m.data[i])
      }
      if (this.info.mode == LinMode.MASTER) {
        //主机模式
        if (this.pendingPromise != undefined) {
          reject(new LinError(LIN_ERROR_ID.LIN_BUS_BUSY, m))
          return
        }
        if (m.direction == LinDirection.SEND) {
          //发送
          xlStatus = VECTOR.xlLinSetSlave(
            this.PortHandle.value(),
            this.channelMask,
            framedata.id,
            framedata.data,
            framedata.dlc,
            checksum.value()
          )

          if (xlStatus !== 0) {
            throw new Error(this.getError(xlStatus))
          }

          xlStatus = VECTOR.xlLinSwitchSlave(
            this.PortHandle.value(),
            this.channelMask,
            framedata.id,
            0xff
          )
          if (xlStatus !== 0) {
            throw new Error(this.getError(xlStatus))
          }
        } else {
          xlStatus = VECTOR.xlLinSetSlave(
            this.PortHandle.value(),
            this.channelMask,
            framedata.id,
            framedata.data,
            framedata.dlc,
            checksum.value()
          )

          if (xlStatus !== 0) {
            throw new Error(this.getError(xlStatus))
          }
          xlStatus = VECTOR.xlLinSwitchSlave(
            this.PortHandle.value(),
            this.channelMask,
            framedata.id,
            0x00
          )
          if (xlStatus !== 0) {
            throw new Error(this.getError(xlStatus))
          }
        }
        xlStatus = VECTOR.xlLinSendRequest(
          this.PortHandle.value(),
          this.channelMask,
          framedata.id,
          0
        )
        if (xlStatus !== 0) {
          reject(new LinError(LIN_ERROR_ID.LIN_PARAM_ERROR, m, this.getError(xlStatus)))
          return
        }

        this.pendingPromise = {
          resolve: (msg) => resolve(msg.ts || 0),
          reject,
          sendMsg: m
        }
      } else {
        //从机模式
        xlStatus = VECTOR.xlLinSetSlave(
          this.PortHandle.value(),
          this.channelMask,
          framedata.id,
          framedata.data,
          framedata.dlc,
          checksum.value()
        )
        if (xlStatus !== 0) {
          reject(new LinError(LIN_ERROR_ID.LIN_PARAM_ERROR, m, this.getError(xlStatus)))
          return
        } else {
          resolve(0)
        }
      }
    })
  }

  read(frameId: number) {
    return this.lastFrame.get(frameId)
  }

  wakeup() {
    const xlStatus = VECTOR.xlLinWakeUp(this.PortHandle.value(), this.channelMask)
    if (xlStatus !== 0) {
      throw new LinError(LIN_ERROR_ID.LIN_INTERNAL_ERROR, undefined, this.getError(xlStatus))
    }
  }

  getError(err: number) {
    //获取错误
    const msg = VECTOR.JSxlGetErrorString(err)
    return msg
  }

  static getValidDevices(): LinDevice[] {
    const devices: LinDevice[] = []
    if (process.platform == 'win32') {
      const deviceHandle = new VECTOR.XL_DRIVER_CONFIG()
      const ret = VECTOR.xlGetDriverConfig(deviceHandle) //获取/打印硬件配置g_xlDrvConfig

      if (ret === 0) {
        const channles = VECTOR.CHANNEL_CONFIG.frompointer(deviceHandle.channel) //通道配置
        for (let num = 0; num < deviceHandle.channelCount; num++) {
          //设备通道循环索引
          const channel = channles.getitem(num) //通道数组索引
          const channelName = channel.name.replace(/\0/g, '') //通道名称

          if (!isVectorLinChannel(channel)) {
            continue
          }

          const busType = '#LIN'

          devices.push({
            label: `${channelName}${busType}`, //'VN1640A Channel 1#LIN' = 通道名称#总线类型
            id: `VECTOR_${num}_${busType}`, //'VECTOR_0_#LIN' = 通道索引_#总线类型
            handle: `${channel.hwChannel}:${num}` //'0:0' = 第几路总线：通道索引
          })
        }
      }
    }
    return devices
  }
}
