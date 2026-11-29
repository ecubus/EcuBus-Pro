import { describe, it, expect } from 'vitest'
import net from 'net'
import path from 'path'
import fs from 'fs'
import { parseORTI, type ORTIFile } from '../../src/renderer/src/database/ortiParse'
import { OsTraceParser } from '../../src/main/ostrace/parser'
import { IsrStatus, TaskStatus, TaskType, type OsEvent } from '../../src/main/share/osEvent'

function encodeFrame(
  ts: number,
  typeId: number,
  status: number,
  index: number,
  type: number,
  coreId: number
): Buffer {
  const buf = Buffer.alloc(16)
  buf[0] = 0x5a
  buf[1] = 0x5b
  buf[2] = 0x5c
  buf[3] = 0x5d
  buf.writeUInt32LE(ts >>> 0, 4)
  buf.writeUInt16LE(typeId, 8)
  buf.writeUInt16LE(status, 10)
  buf.writeUInt8(index & 0xff, 12)
  buf.writeUInt8(type, 13)
  buf.writeUInt8(coreId, 14)
  buf.writeUInt8(0, 15)
  return buf
}

describe('VCOS ORTI & TCP OS Trace', () => {
  it('parses multi-core frames with independent per-core timestamp wrap', () => {
    const orti = { id: 'test', name: 'test', cpuFreq: 160 } as ORTIFile
    const events: OsEvent[] = []
    const errors: string[] = []
    const parser = new OsTraceParser(orti, {
      onEvent: (ev) => events.push(ev),
      onError: (err) => errors.push(err),
      getEventLength: () => 0
    })

    const chunk = Buffer.concat([
      encodeFrame(0xffff_ff00, 1, TaskStatus.START, 0, TaskType.TASK, 0),
      encodeFrame(0xffff_ff10, 2, TaskStatus.START, 0, TaskType.TASK, 1),
      // Core 0 wraps past 2^32
      encodeFrame(0x0000_0100, 1, TaskStatus.TERMINATE, 1, TaskType.TASK, 0),
      // Core 1 wraps past 2^32
      encodeFrame(0x0000_0110, 2, TaskStatus.TERMINATE, 1, TaskType.TASK, 1),
      // ISR enter/exit on Core 0
      encodeFrame(0x0000_0200, 3, IsrStatus.START, 2, TaskType.ISR, 0),
      encodeFrame(0x0000_0300, 3, IsrStatus.STOP, 3, TaskType.ISR, 0)
    ])

    parser.parseBinaryDataSync(chunk, Number.MAX_SAFE_INTEGER)

    expect(errors).toEqual([])
    expect(events).toHaveLength(6)
    expect(events[2].ts).toBe(0x1_0000_0100)
    // Core 1 must only have +1 overflow, not +2
    expect(events[3].ts).toBe(0x1_0000_0110)
    expect(events[4].type).toBe(TaskType.ISR)
    expect(events[4].status).toBe(IsrStatus.START)
    expect(events[5].status).toBe(IsrStatus.STOP)
  })

  it('streams binary OS trace frames over TCP raw socket (split across chunks)', async () => {
    const orti = { id: 'tcp_test', name: 'tcp_test', cpuFreq: 160 } as ORTIFile
    const events: OsEvent[] = []
    const errors: string[] = []
    const parser = new OsTraceParser(orti, {
      onEvent: (ev) => events.push(ev),
      onError: (err) => errors.push(err),
      getEventLength: () => 0
    })

    const payload = Buffer.concat([
      encodeFrame(1600, 0, TaskStatus.START, 0, TaskType.TASK, 0),
      encodeFrame(3200, 0, TaskStatus.TERMINATE, 1, TaskType.TASK, 0)
    ])

    const server = net.createServer((sock) => {
      // Send fragmented across two TCP writes to test reassembly
      sock.write(payload.subarray(0, 10))
      setTimeout(() => {
        sock.write(payload.subarray(10))
        sock.end()
      }, 20)
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address() as net.AddressInfo

    await new Promise<void>((resolve, reject) => {
      const client = net.createConnection({ host: '127.0.0.1', port: addr.port })
      client.on('data', (data) => parser.parseBinaryDataSync(data, Number.MAX_SAFE_INTEGER))
      client.on('end', () => resolve())
      client.on('error', reject)
    })

    await new Promise<void>((resolve) => server.close(() => resolve()))

    expect(errors).toEqual([])
    expect(events).toHaveLength(2)
    expect(events[0].id).toBe(0)
    expect(events[0].status).toBe(TaskStatus.START)
    expect(events[1].status).toBe(TaskStatus.TERMINATE)
  })

  it('parses generated VCOS ORTI files when present', () => {
    const sample = `
VERSION { KOIL = "2.2"; OSSEMANTICS = "ORTI", "2.2"; };
IMPLEMENTATION VCOS_ORTI {
    OS {
        CTYPE "int" vs_CORE_NUM, "Number of Cores";
        ENUM "Os_CoreIdType" [ "CORE_ID_0" = 0 ] vs_CORE_ID[], "Current Core ID";
        TOTRACE ENUM [ "core0_init" = 0, "NoRunningTask" = 0xffff ] RUNNINGTASK[], "Running Task";
        CTYPE "unsigned short" RUNNINGTASKPRIORITY[], "Priority";
        TOTRACE ENUM [ "core0_systick_isr" = 3, "NoRunningIsr2" = 0xffff ] RUNNINGISR2[], "Running ISR";
        ENUM "unsigned char" [ "E_OK" = 0 ] LASTERROR[], "Last error";
        ENUM "unsigned char" [ "OSDEFAULTAPPMODE" = 0 ] CURRENTAPPMODE[], "AppMode";
    }, "OS";
    TASK {
        CTYPE "unsigned short" PRIORITY, "Actual Prio";
        ENUM "unsigned char" [ "WAITING" = 0, "READY" = 1, "SUSPENDED" = 2, "RUNNING" = 3, "START" = 4 ] STATE, "Current State";
        CTYPE "unsigned char" REMAININGACTIVATIONS, "Remaining";
        STRING vs_Home_Priority, "Home Priority";
        STRING vs_Task_Type, "Task Type";
        STRING vs_Schedule, "Schedule";
        STRING vs_max_Activations, "max. Activations";
    }, "Tasks";
    vs_ISR {
        STRING vs_Priority, "Priority";
        STRING vs_Type, "Type";
        ENUM "unsigned char" [ "EXITED" = 0, "ENTERED" = 1 ] vs_State, "State";
    }, "ISRs";
};
OS VCOS_scm7 {
    vs_CORE_NUM = 1;
    vs_CORE_ID[0] = "Os_TraceSysCore0.coreId";
    RUNNINGTASK[0] = "Os_TraceSysCore0.runTaskId";
    RUNNINGTASKPRIORITY[0] = "Os_TraceSysCore0.runTaskPrio";
    RUNNINGISR2[0] = "Os_TraceSysCore0.runIsrId";
    LASTERROR[0] = "Os_TraceSysCore0.LastError";
    CURRENTAPPMODE[0] = "Os_TraceSysCore0.curAppMode";
};
TASK core0_init {
    PRIORITY = "Os_TCBCore0[0].taskRunPrio";
    STATE = "Os_TCBCore0[0].taskState";
    REMAININGACTIVATIONS = "Os_TCBCore0[0].taskActCount";
    vs_Home_Priority = "1";
    vs_Task_Type = "BASIC";
    vs_Schedule = "FULL";
    vs_max_Activations = "1";
};
vs_ISR core0_systick_isr {
    vs_Priority = "1";
    vs_Type = "CATEGORY_2";
    vs_State = "Os_TraceIsrCore0[3].state";
};
`
    const parsed = parseORTI(sample)
    expect(parsed.success).toBe(true)
    expect(parsed.errors).toEqual([])
    expect(parsed.data?.coreConfigs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'core0_init', id: 0, coreId: 0, type: 0 }),
        expect.objectContaining({ name: 'core0_systick_isr', id: 3, coreId: 0, type: 1 })
      ])
    )
    // Also verify actual generated files if accessible
    for (const p of [
      'D:/code/haloos/vcos/examples/rt_demo/system_cfg/scm7/rt_demo_scm7.orti',
      'D:/code/haloos/vcos/examples/rt_demo/system_cfg/mcm7/rt_demo_mcm7.orti'
    ]) {
      if (fs.existsSync(p)) {
        const res = parseORTI(fs.readFileSync(path.resolve(p), 'utf-8'))
        expect(res.success).toBe(true)
        expect(res.errors).toEqual([])
      }
    }
  })
})
