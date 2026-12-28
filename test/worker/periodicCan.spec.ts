import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CanBase } from '../../src/main/docan/base'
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

describe('periodic CAN script API', () => {
  afterEach(() => {
    vi.restoreAllMocks()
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
