import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import net from 'net'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  startAttachRpc,
  stopAttachRpc,
  getAttachEndpoint,
  AttachLogTransport,
  type AttachContext
} from 'src/main/attachRpc'
import { updateInstanceRecord, type InstanceRecord } from 'src/main/multiInstance'
import type { DataSet } from 'src/preload/data'

function rpcClient(port: number) {
  const socket = net.connect(port, '127.0.0.1')
  socket.setEncoding('utf-8')
  let buf = ''
  const pending = new Map<number, (v: any) => void>()
  let nextId = 1
  socket.on('data', (chunk: string) => {
    buf += chunk
    let idx: number
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim()
      buf = buf.slice(idx + 1)
      if (!line) continue
      const msg = JSON.parse(line)
      const resolve = pending.get(msg.id)
      if (resolve) {
        pending.delete(msg.id)
        resolve(msg)
      }
    }
  })
  return {
    call(method: string, params?: any) {
      return new Promise<any>((resolve, reject) => {
        const id = nextId++
        pending.set(id, resolve)
        socket.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
        setTimeout(() => reject(new Error(`rpc timeout: ${method}`)), 5000)
      })
    },
    close() {
      socket.destroy()
    }
  }
}

const emptyDataSet = { devices: {}, tester: {}, nodes: {} } as unknown as DataSet

describe('attachRpc', () => {
  beforeAll(async () => {
    const ctx: AttachContext = {
      userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ecubus-attach-test-')),
      projectPath: 'C:/proj',
      projectName: 'demo.ecb',
      maps: {
        canBaseMap: new Map(),
        linBaseMap: new Map(),
        doips: [],
        ethBaseMap: new Map(),
        pwmBaseMap: new Map(),
        someipMap: new Map(),
        serialBaseMap: new Map()
      },
      getDataSet: () => emptyDataSet
    }
    await startAttachRpc(ctx)
  })

  afterAll(async () => {
    await stopAttachRpc()
  })

  it('rejects invalid token', async () => {
    const endpoint = getAttachEndpoint()!
    const client = rpcClient(endpoint.port)
    const resp = await client.call('attach.hello', { token: 'wrong' })
    expect(resp.error?.message).toContain('invalid token')
    client.close()
  })

  it('requires hello before other calls', async () => {
    const endpoint = getAttachEndpoint()!
    const client = rpcClient(endpoint.port)
    const resp = await client.call('session.status')
    expect(resp.error?.message).toContain('not attached')
    client.close()
  })

  it('grants a lease and serves session status', async () => {
    const endpoint = getAttachEndpoint()!
    const client = rpcClient(endpoint.port)
    const hello = await client.call('attach.hello', { token: endpoint.token })
    expect(hello.result.leaseId).toBeTruthy()
    expect(hello.result.projectPath).toBe('C:/proj')

    const status = await client.call('session.status')
    expect(status.result.devices).toBe(0)
    expect(status.result.leases).toBe(1)

    const info = await client.call('project.info')
    expect(info.result.devices).toEqual([])
    expect(info.result.testers).toEqual([])

    // release: further calls must fail
    const bye = await client.call('attach.bye')
    expect(bye.result.released).toBe(true)
    const after = await client.call('session.status')
    expect(after.error?.message).toContain('not attached')
    client.close()
  })

  it('serves log tail lines', async () => {
    const endpoint = getAttachEndpoint()!
    const client = rpcClient(endpoint.port)
    await client.call('attach.hello', { token: endpoint.token })
    const tee = new AttachLogTransport({ level: 'debug' })
    tee.log({ level: 'info', message: 'attach-test-line' }, () => undefined)
    const tail = await client.call('log.tail', { contains: 'attach-test-line' })
    expect(tail.result.lines.length).toBe(1)
    expect(tail.result.lines[0].message).toBe('attach-test-line')
    client.close()
  })

  it('queries the trace ring with filters', async () => {
    const endpoint = getAttachEndpoint()!
    const client = rpcClient(endpoint.port)
    await client.call('attach.hello', { token: endpoint.token })
    const tee = new AttachLogTransport({ level: 'debug' })
    tee.log(
      { level: 'info', message: { method: 'canBase', id: '0x7df', data: '021001', dir: 'Tx' } },
      () => undefined
    )
    tee.log(
      { level: 'info', message: { method: 'linBase', id: '0x12', dir: 'Rx' } },
      () => undefined
    )
    tee.log({ level: 'info', message: { method: 'testInfo', data: {} } }, () => undefined)

    const all = await client.call('trace.query', {})
    expect(all.result.total).toBe(2)
    const can = await client.call('trace.query', { method: 'canBase' })
    expect(can.result.total).toBe(1)
    expect(can.result.rows[0].entry.id).toBe('0x7df')
    const byId = await client.call('trace.query', { id: '0x12' })
    expect(byId.result.total).toBe(1)
    const bySub = await client.call('trace.query', { contains: '021001' })
    expect(bySub.result.total).toBe(1)
    client.close()
  })

  it('rejects trace.export without a window builder', async () => {
    const endpoint = getAttachEndpoint()!
    const client = rpcClient(endpoint.port)
    await client.call('attach.hello', { token: endpoint.token })
    const resp = await client.call('trace.export', { format: 'asc' })
    expect(resp.error?.message).toContain('trace export not available')
    client.close()
  })

  it('starts the measurement through the injected GUI flow', async () => {
    let started = false
    // rebind the context with measurement support (no client may stay
    // connected here: stopAttachRpc waits for open connections to close)
    await stopAttachRpc()
    await startAttachRpc({
      userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ecubus-attach-test-')),
      projectPath: 'C:/proj',
      projectName: 'demo.ecb',
      maps: {
        canBaseMap: new Map(),
        linBaseMap: new Map(),
        doips: [],
        ethBaseMap: new Map(),
        pwmBaseMap: new Map(),
        someipMap: new Map(),
        serialBaseMap: new Map()
      },
      getDataSet: () => emptyDataSet,
      isMeasurementRunning: () => started,
      startMeasurement: async () => {
        started = true
      }
    })
    const endpoint = getAttachEndpoint()!
    const client = rpcClient(endpoint.port)
    await client.call('attach.hello', { token: endpoint.token })
    const before = await client.call('session.status')
    expect(before.result.measurementRunning).toBe(false)
    const start = await client.call('session.start')
    expect(start.result.started).toBe(true)
    const after = await client.call('session.status')
    expect(after.result.measurementRunning).toBe(true)
    client.close()
  })
})

describe('updateInstanceRecord', () => {
  it('merges rpc fields into the owned slot record', () => {
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ecubus-inst-test-'))
    const instancesDir = path.join(baseDir, 'instances')
    fs.mkdirSync(instancesDir)
    const record: InstanceRecord = {
      pid: process.pid,
      slot: 3,
      pipePath: 'pipe-x',
      startedAt: Date.now()
    }
    fs.writeFileSync(path.join(instancesDir, 'slot-3.json'), JSON.stringify(record))

    updateInstanceRecord(baseDir, process.pid, {
      rpcPort: 12345,
      rpcToken: 'tok',
      rpcProject: 'C:/proj'
    })
    const merged = JSON.parse(fs.readFileSync(path.join(instancesDir, 'slot-3.json'), 'utf-8'))
    expect(merged.rpcPort).toBe(12345)
    expect(merged.rpcToken).toBe('tok')
    expect(merged.rpcProject).toBe('C:/proj')
    expect(merged.pipePath).toBe('pipe-x')
  })
})
