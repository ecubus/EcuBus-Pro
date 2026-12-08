/**
 * Lightweight simulated XCP-on-CAN slave for the XCP + A2L example project.
 *
 * Listens on CAN ID 0x51 (CAN_ID_MASTER in ASAP2_Demo_V161.a2l) and replies on
 * CAN ID 0x50 (CAN_ID_SLAVE) over the built-in SIMULATE_0 bus.
 */
import { output, CanMessage, CAN_ID_TYPE, XcpCommand, XcpErrorCode, XcpResponse } from 'ECB'

const CAN_ID_CMD = 0x51
const CAN_ID_RESP = 0x50

// Sparse byte-addressable ECU memory seeded with addresses from ASAP2_Demo_V161.a2l
const memory = new Map<number, number>()
const EVENTS = [
  { channel: 0, name: '5ms', timeCycle: 5, timeUnit: 6, priority: 0xff },
  { channel: 1, name: 'extEvent', timeCycle: 1, timeUnit: 9, priority: 0xff }
]

let mta = 0
let uploadBuffer: Buffer | null = null
let uploadOffset = 0

function writeMem(addr: number, bytes: number[] | Buffer) {
  for (let i = 0; i < bytes.length; i++) {
    memory.set((addr + i) >>> 0, bytes[i] & 0xff)
  }
}

function readMem(addr: number, count: number): number[] {
  const out: number[] = []
  for (let i = 0; i < count; i++) {
    out.push(memory.get((addr + i) >>> 0) ?? 0)
  }
  return out
}

function reply(bytes: number[]) {
  const frame: CanMessage = {
    id: CAN_ID_RESP,
    data: Buffer.from(bytes),
    dir: 'OUT',
    msgType: {
      canfd: false,
      brs: false,
      idType: CAN_ID_TYPE.STANDARD,
      remote: false
    }
  }
  output(frame).catch((err) => {
    console.error('[xcp_slave] failed to send response:', err)
  })
}

// Seed initial values matching ASAP2_Demo_V161.a2l symbols:
// - ASAM.M.SCALAR.UBYTE.IDENTICAL @ 0x13A00 (UBYTE)
// - ASAM.C.SCALAR.UWORD.IDENTICAL @ 0x810002 (UWORD, little-endian)
writeMem(0x13a00, [42])
writeMem(0x810002, [0xe8, 0x03]) // 1000 (0x03E8)

// Periodically increment the simulated measurement value
const tickTimer = setInterval(() => {
  const cur = memory.get(0x13a00) ?? 0
  memory.set(0x13a00, (cur + 1) & 0xff)
}, 500)

Util.End(() => {
  clearInterval(tickTimer)
})

Util.OnCan(CAN_ID_CMD, (msg) => {
  const d = msg.data
  if (!d || d.length === 0) return
  const pid = d[0]

  switch (pid) {
    case XcpCommand.CONNECT: {
      uploadBuffer = null
      // RES | resource(CAL/PAG + DAQ) | commModeBasic(Intel, BYTE) | MAX_CTO=8 | MAX_DTO=8 (LE) | proto=1.1 | trans=1.1
      reply([XcpResponse.RES, 0x05, 0x00, 8, 8, 0, 0x11, 0x11])
      break
    }
    case XcpCommand.DISCONNECT: {
      uploadBuffer = null
      reply([XcpResponse.RES])
      break
    }
    case XcpCommand.GET_STATUS: {
      reply([XcpResponse.RES, 0x00, 0x00, 0x00, 0x00, 0x00])
      break
    }
    case XcpCommand.GET_COMM_MODE_INFO: {
      reply([XcpResponse.RES, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x01])
      break
    }
    case XcpCommand.SET_MTA: {
      if (d.length < 8) {
        reply([XcpResponse.ERR, XcpErrorCode.ERR_CMD_SYNTAX])
        return
      }
      uploadBuffer = null
      mta = d.readUInt32LE(4)
      reply([XcpResponse.RES])
      break
    }
    case XcpCommand.SHORT_UPLOAD: {
      if (d.length < 8) {
        reply([XcpResponse.ERR, XcpErrorCode.ERR_CMD_SYNTAX])
        return
      }
      const count = d[1]
      if (count > 7) {
        reply([XcpResponse.ERR, XcpErrorCode.ERR_OUT_OF_RANGE])
        return
      }
      uploadBuffer = null
      mta = d.readUInt32LE(4)
      const bytes = readMem(mta, count)
      mta = (mta + count) >>> 0
      reply([XcpResponse.RES, ...bytes])
      break
    }
    case XcpCommand.UPLOAD: {
      const count = d[1] ?? 0
      if (count > 7) {
        reply([XcpResponse.ERR, XcpErrorCode.ERR_OUT_OF_RANGE])
        return
      }
      if (uploadBuffer) {
        const chunk = Array.from(uploadBuffer.subarray(uploadOffset, uploadOffset + count))
        uploadOffset += chunk.length
        if (uploadOffset >= uploadBuffer.length) uploadBuffer = null
        reply([XcpResponse.RES, ...chunk])
      } else {
        const bytes = readMem(mta, count)
        mta = (mta + count) >>> 0
        reply([XcpResponse.RES, ...bytes])
      }
      break
    }
    case XcpCommand.DOWNLOAD: {
      const count = d[1] ?? 0
      if (count > 6 || d.length < 2 + count) {
        reply([XcpResponse.ERR, XcpErrorCode.ERR_CMD_SYNTAX])
        return
      }
      const payload = Array.from(d.subarray(2, 2 + count))
      writeMem(mta, payload)
      mta = (mta + count) >>> 0
      reply([XcpResponse.RES])
      break
    }
    case XcpCommand.GET_DAQ_PROCESSOR_INFO: {
      reply([XcpResponse.RES, 0x01, 2, 0, EVENTS.length, 0, 0, 0])
      break
    }
    case XcpCommand.GET_DAQ_EVENT_INFO: {
      if (d.length < 4) {
        reply([XcpResponse.ERR, XcpErrorCode.ERR_CMD_SYNTAX])
        return
      }
      const ch = d.readUInt16LE(2)
      const ev = EVENTS.find((item) => item.channel === ch)
      if (!ev) {
        reply([XcpResponse.ERR, XcpErrorCode.ERR_OUT_OF_RANGE])
        return
      }
      uploadBuffer = Buffer.from(ev.name, 'utf8')
      uploadOffset = 0
      reply([XcpResponse.RES, 0x04, 1, uploadBuffer.length, ev.timeCycle, ev.timeUnit, ev.priority])
      break
    }
    default: {
      reply([XcpResponse.ERR, XcpErrorCode.ERR_CMD_UNKNOWN])
      break
    }
  }
})

Util.Init(() => {
  console.log(
    `[xcp_slave] Simulated XCP-on-CAN slave ready (CMD=0x${CAN_ID_CMD.toString(16)}, RESP=0x${CAN_ID_RESP.toString(16)})`
  )
})
