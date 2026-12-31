import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { CanBase } from '../../src/main/docan/base'
import * as scheduler from '../../src/main/docan/txScheduler'
import { NodeClass } from '../../src/main/nodeItem'
import { CAN_ID_TYPE } from '../../src/main/share/can'
import type { NodeItem } from '../../src/preload/data'

function createNode(channels: string[], script?: string) {
  const config: NodeItem = { id: 'node-1', name: 'NM', channel: channels, script }
  let nextTask = 1
  const bases = new Map(
    ['A', 'B'].map((id) => [
      id,
      {
        info: { id, name: `CAN-${id}`, canfd: true, database: 'dbc' },
        attachCanMessage: vi.fn(),
        detachCanMessage: vi.fn(),
        writeBase: vi.fn().mockResolvedValue(42),
        startPeriodSend: vi.fn(() => `task-${nextTask++}`),
        changePeriodData: vi.fn(),
        stopPeriodSend: vi.fn()
      } as unknown as CanBase
    ])
  )
  const node = new NodeClass(config, script ? path.dirname(script) : '', 'test.ecb')
  node.init(config, bases, new Map(), [], new Map(), new Map(), new Map(), new Map(), {})
  return { node, bases }
}

async function createHookNode(source: string) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ecb-tx-pending-'))
  const script = path.join(dir, 'hook.cjs')
  const bundle = path.resolve(__dirname, '../../resources/lib/js/index.js')
  await writeFile(
    script,
    `const { Util, startPeriodicCan, setTxPending } = require(${JSON.stringify(bundle)})
const start = () => startPeriodicCan({ id: 0x510, data: [1], periodUs: 10_000, database: '' })
${source}`
  )
  const { node, bases } = createNode(['A'], script)
  const channel = bases.get('A')!
  // Use the actual setter so an early unbind would resume native transmission.
  Object.defineProperty(
    channel,
    'txPendingNode',
    Object.getOwnPropertyDescriptor(CanBase.prototype, 'txPendingNode')!
  )
  onTestFinished(async () => {
    await node.closeAsync()
    scheduler.closeCanScheduler(channel)
    await rm(dir, { recursive: true, force: true })
  })
  return { node, channel }
}

describe('periodic CAN script API', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each(['suppress', 'rewrite'])(
    'lets a top-level hook %s the first tick during Init',
    async (mode) => {
      const { node, channel } = await createHookNode(`
let seen
const firstTick = new Promise(resolve => { seen = resolve })
setTxPending(async msg => {
  seen()
  return ${mode === 'suppress' ? 'undefined' : 'Buffer.of(msg.data[0] + 1)'}
})
Util.Init(async () => {
  await start()
  // Init cannot finish until the worker services a nested TxPending RPC.
  await Promise.race([firstTick, new Promise((_, reject) => {
    setTimeout(() => reject(new Error('no hook during Init')), 2000).unref()
  })])
})`)
      const hook = vi.spyOn(node, 'callTxPending')
      await node.start()
      expect(channel.txPendingNode).toBe(node)
      expect(channel.startPeriodSend).not.toHaveBeenCalled()
      await vi.waitFor(() => expect(hook.mock.calls.length).toBeGreaterThan(1))
      if (mode === 'suppress') {
        expect(channel.writeBase).not.toHaveBeenCalled()
      } else {
        expect(vi.mocked(channel.writeBase).mock.calls[0][2]).toEqual(Buffer.of(2))
      }
      await node.closeAsync()
      expect(channel.txPendingNode).toBeUndefined()
      expect(channel.startPeriodSend).not.toHaveBeenCalled()
    }
  )

  it('keeps hooks registered inside Init and migrates their existing tasks', async () => {
    const { node, channel } = await createHookNode(`
Util.Init(async () => {
  await start()
  setTxPending(() => undefined)
})`)
    const hook = vi.spyOn(node, 'callTxPending')
    await node.start()
    expect(channel.txPendingNode).toBe(node)
    expect(channel.stopPeriodSend).toHaveBeenCalledExactlyOnceWith('task-1')
    await vi.waitFor(() => expect(hook).toHaveBeenCalled())
    expect(channel.writeBase).not.toHaveBeenCalled()
  })

  it('reports unconfirmed stops through the worker API and blocks a duplicate start', async () => {
    const { node, channel } = await createHookNode(`
const assert = require('node:assert/strict')
Util.Init(async () => {
  const task = await start()
  const unconfirmed = /Cannot confirm periodic CAN 0x510 stopped/
  await assert.rejects(task.stop(), unconfirmed)
  await assert.rejects(task.stop(), unconfirmed)
  await assert.rejects(task.update([2]), unconfirmed)
  await assert.rejects(start(), unconfirmed)
  const other = await startPeriodicCan({ id: 0x511, data: [1], periodUs: 10_000, database: '' })
  await other.stop()
})`)
    vi.mocked(channel.stopPeriodSend!).mockReturnValueOnce(false)
    await node.start()
    await node.closeAsync()
    expect(channel.startPeriodSend).toHaveBeenCalledTimes(2)
    expect(channel.stopPeriodSend).toHaveBeenCalledTimes(2)
    expect(channel.changePeriodData).not.toHaveBeenCalled()
  })

  it('restores the previous hook when asynchronous Init fails', async () => {
    const { node, channel } = await createHookNode(`
setTxPending(() => undefined)
Util.Init(async () => {
  await start()
  throw new Error('init failed')
})`)
    const previous = {
      nodeItem: { name: 'previous' },
      callTxPending: vi.fn()
    } as unknown as NodeClass
    channel.txPendingNode = previous
    await expect(node.start()).rejects.toThrow('init failed')
    expect(channel.txPendingNode).toBe(previous)
    channel.txPendingNode = undefined
    expect(channel.startPeriodSend).not.toHaveBeenCalled()
    expect(channel.writeBase).not.toHaveBeenCalled()
  })

  it('resumes an existing task when a failed plugin leaves TxPending unresolved', async () => {
    const { node, channel } = await createHookNode(`
let seen
const intercepted = new Promise(resolve => { seen = resolve })
setTxPending(async () => {
  seen()
  return new Promise(() => {})
})
Util.Init(async () => {
  await intercepted
  throw new Error('init failed')
})`)
    const previous = {
      nodeItem: { name: 'previous' },
      callTxPending: vi.fn().mockResolvedValue(Buffer.of(2))
    } as unknown as NodeClass
    channel.txPendingNode = previous
    scheduler.startPeriodicCan(
      channel,
      {
        id: 0x510,
        dir: 'OUT',
        msgType: { idType: CAN_ID_TYPE.STANDARD, canfd: false, brs: false, remote: false },
        data: Buffer.of(1)
      },
      10_000
    )
    await vi.waitFor(() => expect(channel.writeBase).toHaveBeenCalled())
    await expect(node.start()).rejects.toThrow('init failed')
    expect(channel.txPendingNode).toBe(previous)
    // The failed plugin's worker stays alive until cleanup. Its pending RPC
    // must not keep the previous owner's task busy.
    const writes = vi.mocked(channel.writeBase)
    writes.mockClear()
    await vi.waitFor(() => expect(writes).toHaveBeenCalled())
    expect(writes.mock.calls[0][2]).toEqual(Buffer.of(2))
    expect(channel.startPeriodSend).not.toHaveBeenCalled()
  })

  it('releases the hook and tasks if the worker exits during Init', async () => {
    const { node, channel } = await createHookNode(`
setTxPending(() => undefined)
Util.Init(async () => {
  await start()
  process.exit(0)
})`)
    await expect(node.start()).rejects.toThrow('worker terminated')
    expect(channel.txPendingNode).toBeUndefined()
    expect(channel.startPeriodSend).not.toHaveBeenCalled()
    expect(channel.writeBase).not.toHaveBeenCalled()
  })

  it('lets a reused plugin node start again after its first Init failed', async () => {
    const { node, channel } = await createHookNode(`
let first = true
setTxPending(() => undefined)
Util.Init(async () => {
  await start()
  if (first) {
    first = false
    throw new Error('first Init failed')
  }
})`)
    await expect(node.start()).rejects.toThrow('first Init failed')
    expect(channel.txPendingNode).toBeUndefined()
    node.init(
      node.nodeItem,
      new Map([['A', channel]]),
      new Map(),
      [],
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      {}
    )
    const hook = vi.spyOn(node, 'callTxPending')
    await node.start()
    await vi.waitFor(() => expect(hook).toHaveBeenCalled())
    expect(channel.txPendingNode).toBe(node)
    expect(channel.startPeriodSend).not.toHaveBeenCalled()
    expect(channel.writeBase).not.toHaveBeenCalled()
  })

  it('cancels a pending Init without unbinding a newer owner', async () => {
    const { node, channel } = await createHookNode(`
setTxPending(() => undefined)
Util.Init(async () => {
  await start()
  await new Promise(() => {})
})`)
    const controller = new AbortController()
    const hook = vi.spyOn(node, 'callTxPending')
    const starting = node.start(undefined, controller.signal)
    await vi.waitFor(() => expect(hook).toHaveBeenCalled())
    const newer = { callTxPending: vi.fn() } as unknown as NodeClass
    channel.txPendingNode = newer
    controller.abort(new Error('start cancelled'))
    await expect(starting).rejects.toThrow('start cancelled')
    expect(channel.txPendingNode).toBe(newer)
    channel.txPendingNode = undefined
    expect(channel.startPeriodSend).not.toHaveBeenCalled()
  })

  it('runs the bundled worker, updates in place and releases forgotten tasks on exit', async () => {
    const start = vi.spyOn(scheduler, 'startPeriodicCan')
    const output = vi.spyOn(scheduler, 'writeCanFrame')
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'ecb-periodic-can-'))
    const script = path.join(tempDir, 'nm.cjs')
    const bundle = path.resolve(__dirname, '../../resources/lib/js/index.js')
    await writeFile(
      script,
      `const { Util, startPeriodicCan, output, CAN_ID_TYPE } = require(${JSON.stringify(bundle)})
const assert = require('node:assert/strict')
Util.Init(async () => {
  const nm = await startPeriodicCan({ id: 0x510, data: [1, 2], periodUs: 100_000 })
  await assert.rejects(nm.update([256]), /integer bytes/)
  await nm.update(new Uint8Array([3, 4]))
  await Promise.all([nm.stop(), nm.stop()])
  await assert.rejects(nm.update([5]), /stopped/)
  const frame = {
    id: 0x12345, device: 'CAN-A', dir: 'OUT', data: Buffer.from([10, 11]),
    msgType: { idType: CAN_ID_TYPE.EXTENDED, canfd: true, brs: true, remote: false }
  }
  assert.equal(await output(frame), 42)
  await startPeriodicCan({ ...frame, periodUs: 12_500 })
})`
    )
    const { node, bases } = createNode(['A'], script)
    const channel = bases.get('A')!
    try {
      await node.start()
      expect(start).toHaveBeenCalledTimes(2)
      expect(start.mock.calls[0][0]).toBe(channel)
      expect(start.mock.calls[0][1]).toMatchObject({
        id: 0x510,
        dir: 'OUT',
        device: 'CAN-A',
        database: 'dbc',
        msgType: {
          uuid: 'node-1',
          idType: CAN_ID_TYPE.STANDARD,
          remote: false,
          brs: false,
          canfd: false
        }
      })
      expect(start.mock.calls[0][1].data).toEqual(Buffer.from([1, 2]))
      expect(start.mock.calls[0].slice(2)).toEqual([100_000])
      expect(channel.changePeriodData).toHaveBeenCalledExactlyOnceWith(
        'task-1',
        Buffer.from([3, 4])
      )
      expect(channel.stopPeriodSend).toHaveBeenCalledExactlyOnceWith('task-1')
      expect(output).toHaveBeenCalledOnce()
      expect(channel.writeBase).toHaveBeenCalledOnce()
      expect(start.mock.calls[1][1].msgType).toMatchObject({
        idType: CAN_ID_TYPE.EXTENDED,
        canfd: true,
        brs: true,
        uuid: 'node-1'
      })
      expect(start.mock.calls[1][1].data).toEqual(Buffer.from([10, 11]))
      expect(start.mock.calls[1].slice(2)).toEqual([12_500])
      const periods = vi.mocked(channel.startPeriodSend!).mock.calls.map(([, period]) => period)
      expect(periods).toEqual([100, 12.5])
      node.pool?.onExit?.()
      expect(channel.stopPeriodSend).toHaveBeenNthCalledWith(2, 'task-2')
    } finally {
      await node.closeAsync()
      await rm(tempDir, { recursive: true, force: true })
    }
    expect(channel.stopPeriodSend).toHaveBeenCalledTimes(2)
  })

  it('requires an attached device, rejects invalid bytes and cleans up when a node closes', async () => {
    const start = vi.spyOn(scheduler, 'startPeriodicCan')
    const { node, bases } = createNode(['A', 'B'])
    const options = { op: 'startPeriodicCan', id: 0x510, data: [1], periodUs: 10_000 }
    try {
      await expect(node.canApi(options)).rejects.toThrow(/multiple CAN channels/)
      await expect(node.canApi({ ...options, device: 'CAN-C' })).rejects.toThrow(/not found/)
      for (const data of [[-1], [3.5], [256], ['3'], '01']) {
        await expect(node.canApi({ ...options, device: 'CAN-A', data })).rejects.toThrow(/byte/)
      }
      expect(start).not.toHaveBeenCalled()
      // Old worker bundles can still include a priority. It no longer affects scheduling.
      await node.canApi({ ...options, device: 'CAN-B', priority: 'normal' })
      expect(start.mock.calls[0][0]).toBe(bases.get('B'))
      expect(start.mock.calls[0].slice(2)).toEqual([10_000])
    } finally {
      node.close()
    }
    expect(bases.get('B')!.stopPeriodSend).toHaveBeenCalledOnce()
    await expect(node.canApi(options)).rejects.toThrow(/closing/)
  })
})
