import EventEmitter from 'events'
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CanLOG, LinLOG } from '../../src/main/log'
import { SIMULATE_CAN } from '../../src/main/docan/simulate'
import { testSentinelFooterJs } from '../../src/main/docan/testSentinelFooter'
import { NodeClass } from '../../src/main/nodeItem'
import { AscReader } from '../../src/main/replay/ascReader'
import { BlfReader } from '../../src/main/replay/blfReader'
import { CAN_ID_TYPE, type CanMessage } from '../../src/main/share/can'
import { shouldDeliverCanFrameToNode } from '../../src/main/share/canScriptNotify'
import { LinChecksumType, LinDirection, type LinMsg } from '../../src/main/share/lin'
import type { CanBase } from '../../src/main/docan/base'
import type LinBase from '../../src/main/dolin/base'
import type { NodeItem } from '../../src/preload/data'

function makeFakeCanBase(id: string, name: string) {
  const event = new EventEmitter()
  const log = new CanLOG('SIMULATE', name, id, event)
  const base = {
    info: { id, name },
    event,
    log,
    attachCanMessage(cb: (msg: CanMessage) => void) {
      event.on('can-frame', cb)
    },
    detachCanMessage(cb: (msg: CanMessage) => void) {
      event.off('can-frame', cb)
    },
    close() {
      log.close()
    }
  }
  return base as unknown as CanBase & { log: CanLOG }
}

function makeFakeLinBase(id: string, name: string) {
  const event = new EventEmitter()
  const log = new LinLOG('SIMULATE', name, id, event)
  const base = {
    info: { id, name },
    event,
    log,
    attachLinMessage(cb: (msg: LinMsg) => void) {
      event.on('lin-frame', cb)
    },
    detachLinMessage(cb: (msg: LinMsg) => void) {
      event.off('lin-frame', cb)
    },
    close() {
      log.close()
    }
  }
  return base as unknown as LinBase & { log: LinLOG }
}

function createCanMessage(id: number, overrides: Partial<CanMessage> = {}): CanMessage {
  return {
    id,
    data: Buffer.from([0x02, 0x10, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00]),
    dir: 'IN',
    ts: 1000,
    ...overrides,
    msgType: {
      idType: CAN_ID_TYPE.STANDARD,
      canfd: false,
      brs: false,
      remote: false,
      ...overrides.msgType
    }
  }
}

async function readAscFrames(filePath: string) {
  const reader = new AscReader(filePath, 0)
  reader.init()
  try {
    const frames = []
    let frame = await reader.readFrame()
    while (frame) {
      frames.push(frame)
      frame = await reader.readFrame()
    }
    return frames
  } finally {
    reader.close()
  }
}

describe('NodeClass.logApi (worker ASC/BLF recording)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('records isolated per-test-case ASC and BLF logs including self-TX and error frames', async () => {
    vi.spyOn(console, 'table').mockImplementation(() => {})
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ecubus-worker-log-'))
    const originalDeviceIndexMap = new Map(global.deviceIndexMap)

    const can1 = makeFakeCanBase('can-id-1', 'CAN1')
    const can2 = makeFakeCanBase('can-id-2', 'CAN2')
    const lin1 = makeFakeLinBase('lin-id-1', 'LIN1')
    global.deviceIndexMap.set('can-id-1', 1)
    global.deviceIndexMap.set('can-id-2', 2)
    global.deviceIndexMap.set('lin-id-1', 3)

    const nodeItem: NodeItem = {
      id: 'test-node-1',
      name: 'RegressionTest',
      channel: ['can-id-1', 'lin-id-1'],
      isTest: true
    }

    const node = new NodeClass(nodeItem, tempDir, 'demo.ecb')
    node.init(
      nodeItem,
      new Map([
        ['can-id-1', can1],
        ['can-id-2', can2]
      ]),
      new Map([['lin-id-1', lin1]]),
      [],
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      {}
    )

    try {
      // --- Test case 1: BLF recording (captures self-TX that script OnCan misses + RX + error) ---
      const tc1 = await node.logApi({
        op: 'start',
        path: 'logs/tc1.blf'
      })
      expect(tc1.format).toBe('blf')
      expect(tc1.path).toBe(path.resolve(tempDir, 'logs/tc1.blf'))

      const selfTxFrame = createCanMessage(0x7e0, {
        dir: 'OUT',
        ts: 1000,
        msgType: {
          idType: CAN_ID_TYPE.STANDARD,
          canfd: false,
          brs: false,
          remote: false,
          uuid: nodeItem.id
        }
      })
      // Confirm script-side notification would suppress this self-TX frame
      expect(shouldDeliverCanFrameToNode(selfTxFrame, nodeItem.id)).toBe(false)

      const rxFrame = createCanMessage(0x7e8, { dir: 'IN', ts: 2000 })
      can1.log.canBase(selfTxFrame)
      can1.log.canBase(rxFrame)
      can1.log.error(2500, 'bus error')
      // Frame on unattached CAN2 should not be included in default recording
      can2.log.canBase(createCanMessage(0x333, { ts: 3000 }))

      await node.logApi({ op: 'stop', id: tc1.id })

      const blfReader = new BlfReader(tc1.path, 0)
      blfReader.init()
      const blfFrames = []
      let f = await blfReader.readFrame()
      while (f) {
        blfFrames.push(f)
        f = await blfReader.readFrame()
      }
      blfReader.close()

      expect(blfFrames.map((item) => [item.id, item.dir, !!item.isError])).toEqual([
        [0x7e0, 'OUT', false],
        [0x7e8, 'IN', false],
        [0, 'IN', true]
      ])

      // --- Test case 2: ASC recording targeting CAN2 by device name + LIN1 ---
      const tc2 = await node.logApi({
        op: 'start',
        path: 'logs/nested/tc2',
        format: 'asc',
        devices: ['CAN2', 'LIN1']
      })
      expect(tc2.format).toBe('asc')
      expect(tc2.path).toBe(path.resolve(tempDir, 'logs/nested/tc2.asc'))

      can1.log.canBase(createCanMessage(0x111, { ts: 4000 })) // excluded
      can2.log.canBase(createCanMessage(0x222, { dir: 'OUT', ts: 5000 }))
      lin1.log.linBase({
        frameId: 0x12,
        data: Buffer.from([0xaa, 0xbb]),
        direction: LinDirection.SEND,
        checksumType: LinChecksumType.ENHANCED,
        ts: 6000
      })
      lin1.log.sendEvent('busSleep', 7000)

      await node.logApi({ op: 'stop', id: tc2.id })
      // Calling stop twice is idempotent
      await node.logApi({ op: 'stop', id: tc2.id })

      const ascContent = await fs.readFile(tc2.path, 'utf8')
      expect(ascContent).toContain('Begin Triggerblock')
      expect(ascContent).toContain('End TriggerBlock')
      expect(ascContent).not.toMatch(/\b111\s/)
      expect(ascContent).toMatch(/2\s+222\s+Tx/)
      expect(ascContent).toContain('L3 12 Tx 2 aa bb')
      expect(ascContent).toContain('SleepModeEvent')

      expect(await readAscFrames(tc2.path)).toMatchObject([
        { channel: 2, id: 0x222, dir: 'OUT', ts: 5000 },
        {
          bus: 'lin',
          channel: 3,
          ts: 6000,
          method: 'linBase',
          message: {
            frameId: 0x12,
            direction: LinDirection.SEND,
            checksumType: LinChecksumType.ENHANCED,
            data: Buffer.from([0xaa, 0xbb])
          }
        },
        { bus: 'lin', channel: 3, ts: 7000, method: 'linEvent', msg: 'busSleep' }
      ])

      // --- Test case 3: ASC with only lin: true excludes CAN frames and keeps all LIN traffic ---
      const tc3 = await node.logApi({
        op: 'start',
        path: 'logs/tc3_lin_only.asc',
        lin: true
      })
      can1.log.canBase(createCanMessage(0x555, { ts: 8000 }))
      lin1.log.linBase({
        frameId: 0x15,
        data: Buffer.from([0x11, 0x22]),
        direction: LinDirection.RECV,
        checksumType: LinChecksumType.CLASSIC,
        ts: 9000
      })
      lin1.log.sendEvent('busWakeUp', 9500)
      await node.logApi({ op: 'stop', id: tc3.id })

      const linOnlyContent = await fs.readFile(tc3.path, 'utf8')
      expect(linOnlyContent).not.toMatch(/\b555\s/)
      expect(linOnlyContent).toContain('L3 15 Rx 2 11 22')
      expect(linOnlyContent).toContain('SleepModeEvent')
      expect(await readAscFrames(tc3.path)).toMatchObject([
        {
          bus: 'lin',
          channel: 3,
          ts: 9000,
          method: 'linBase',
          message: {
            frameId: 0x15,
            direction: LinDirection.RECV,
            checksumType: LinChecksumType.CLASSIC,
            data: Buffer.from([0x11, 0x22])
          }
        },
        { bus: 'lin', channel: 3, ts: 9500, method: 'linEvent', msg: 'busWakeUp' }
      ])
    } finally {
      node.close()
      can1.close()
      can2.close()
      lin1.close()
      global.deviceIndexMap.clear()
      originalDeviceIndexMap.forEach((channel, deviceId) => {
        global.deviceIndexMap.set(deviceId, channel)
      })
      await fs.rm(tempDir, { recursive: true, force: true })
    }
  })

  it('validates format, methods, compression, devices and supports stopAll + close cleanup', async () => {
    vi.spyOn(console, 'table').mockImplementation(() => {})
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ecubus-worker-log-err-'))
    const can1 = makeFakeCanBase('can-id-1', 'CAN1')
    const lin1 = makeFakeLinBase('lin-id-1', 'LIN1')
    const nodeItem: NodeItem = {
      id: 'test-node-2',
      name: 'ValidationTest',
      channel: ['can-id-1'],
      isTest: true
    }
    const node = new NodeClass(nodeItem, tempDir, 'demo.ecb')
    node.init(
      nodeItem,
      new Map([['can-id-1', can1]]),
      new Map([['lin-id-1', lin1]]),
      [],
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      {}
    )

    try {
      await expect(node.logApi({ op: 'start', path: '' })).rejects.toThrow(/path is required/i)
      await expect(node.logApi({ op: 'start', path: 'logs/noext' })).rejects.toThrow(
        /Cannot infer log format/i
      )
      await expect(
        node.logApi({ op: 'start', path: 'logs/mismatch.asc', format: 'blf' })
      ).rejects.toThrow(/does not match format/i)
      await expect(node.logApi({ op: 'start', path: 'logs/bad.blf', lin: true })).rejects.toThrow(
        /BLF format does not support LIN/i
      )
      await expect(node.logApi({ op: 'start', path: 'logs/bad.blf', can: false })).rejects.toThrow(
        /BLF format requires CAN/i
      )
      await expect(
        node.logApi({ op: 'start', path: 'logs/bad.asc', can: false, lin: false })
      ).rejects.toThrow(/At least one of can or lin/i)
      await expect(
        node.logApi({ op: 'start', path: 'logs/bad.blf', compression: 99 })
      ).rejects.toThrow(/Invalid BLF compression level/i)
      await expect(
        node.logApi({ op: 'start', path: 'logs/bad.asc', devices: ['UNKNOWN_DEV'] })
      ).rejects.toThrow(/not found/i)
      await expect(
        node.logApi({ op: 'start', path: 'invalid/empty.asc', devices: [] })
      ).rejects.toThrow(/non-empty array/i)
      await expect(
        node.logApi({ op: 'start', path: 'invalid/lin.blf', devices: ['LIN1'] })
      ).rejects.toThrow(/LIN1.*CAN/i)
      await expect(
        node.logApi({ op: 'start', path: 'invalid/can.asc', devices: ['can-id-1'], lin: true })
      ).rejects.toThrow(/LIN/i)
      await expect(fs.stat(path.join(tempDir, 'invalid'))).rejects.toMatchObject({ code: 'ENOENT' })

      const warn = vi.spyOn(global.sysLog, 'warn').mockImplementation(() => global.sysLog)
      const mixed = await node.logApi({
        op: 'start',
        path: 'logs/mixed.blf',
        devices: ['CAN1', 'lin-id-1']
      })
      expect(warn).toHaveBeenCalledOnce()
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/mixed\.blf.*lin-id-1/i))
      const l1 = await node.logApi({ op: 'start', path: 'logs/a.asc' })
      const l2 = await node.logApi({ op: 'start', path: 'logs/b.blf' })
      can1.log.canBase(createCanMessage(0x101, { ts: 1000 }))
      lin1.log.sendEvent('busSleep', 2000)
      await node.logApi({ op: 'stopAll' })

      const asc = await fs.readFile(l1.path, 'utf8')
      expect(asc).toContain('End TriggerBlock')
      expect(asc).toContain('101')
      expect(asc).not.toContain('SleepModeEvent')
      const stat = await fs.stat(l2.path)
      expect(stat.size).toBeGreaterThanOrEqual(144)
      const reader = new BlfReader(mixed.path, 0)
      reader.init()
      try {
        expect(await reader.readFrame()).toMatchObject({ id: 0x101 })
        expect(await reader.readFrame()).toBeNull()
      } finally {
        reader.close()
      }

      // Start one more and leave it open to verify node.close() cleans it up without error
      await node.logApi({ op: 'start', path: 'logs/unclosed.asc' })
    } finally {
      node.close()
      can1.close()
      lin1.close()
      await fs.rm(tempDir, { recursive: true, force: true })
    }
  })

  it('runs startLog/stopLog from a real worker thread across multiple test cases', async () => {
    vi.spyOn(console, 'table').mockImplementation(() => {})
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ecubus-worker-e2e-log-'))
    const bundlePath = path.resolve(__dirname, '../../resources/lib/js/index.js')
    const scriptPath = path.join(tempDir, 'log_e2e.js')
    const originalDataSet = global.dataSet
    const originalDeviceIndexMap = new Map(global.deviceIndexMap)

    await fs.writeFile(
      scriptPath,
      `const { Util, startLog, stopLog, output, CAN_ID_TYPE } = require(${JSON.stringify(bundlePath)});
Util.Init(async () => {
  const case1 = await startLog('logs/e2e_case1.asc');
  await output({
    id: 0x123,
    dir: 'OUT',
    data: Buffer.from([1, 2, 3, 4]),
    msgType: { idType: CAN_ID_TYPE.STANDARD, canfd: false, brs: false, remote: false }
  });
  await case1.stop();

  const case2 = await startLog({ path: 'logs/e2e_case2.blf', compression: 0 });
  await output({
    id: 0x456,
    dir: 'OUT',
    data: Buffer.from([5, 6, 7, 8]),
    msgType: { idType: CAN_ID_TYPE.STANDARD, canfd: false, brs: false, remote: false }
  });
  await stopLog(case2);
});
`
    )

    const canSim = new SIMULATE_CAN({
      id: 'sim-can-e2e',
      name: 'SIM_CAN1',
      handle: 60,
      vendor: 'simulate',
      canfd: false,
      bitrate: {
        freq: 500000,
        clock: '80',
        preScaler: 1,
        sjw: 1,
        timeSeg1: 1,
        timeSeg2: 1,
        zlgSpec: ''
      }
    })

    global.dataSet = {
      devices: { 'sim-can-e2e': { type: 'can', canDevice: canSim.info } },
      tester: {},
      vars: {},
      database: { can: {}, lin: {}, orti: {} },
      nodes: {},
      logs: {},
      graphs: {},
      guages: {},
      datas: {},
      panels: {},
      replays: {},
      traces: {}
    } as any
    global.deviceIndexMap.set('sim-can-e2e', 1)

    const nodeItem: NodeItem = {
      id: 'e2e-node-1',
      name: 'E2ELogNode',
      channel: ['sim-can-e2e'],
      script: scriptPath
    }
    const node = new NodeClass(nodeItem, tempDir, 'demo.ecb')
    node.init(
      nodeItem,
      new Map([['sim-can-e2e', canSim]]),
      new Map(),
      [],
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      {}
    )

    try {
      await node.start()

      const ascPath = path.join(tempDir, 'logs', 'e2e_case1.asc')
      const blfPath = path.join(tempDir, 'logs', 'e2e_case2.blf')

      const ascContent = await fs.readFile(ascPath, 'utf8')
      expect(ascContent).toContain('Begin Triggerblock')
      expect(ascContent).toContain('End TriggerBlock')
      expect(ascContent).toMatch(/1\s+123\s+Tx\s+d 4 01 02 03 04/)
      expect(ascContent).not.toMatch(/456/)

      const blfReader = new BlfReader(blfPath, 0)
      blfReader.init()
      const blfFrames = []
      let frame = await blfReader.readFrame()
      while (frame) {
        blfFrames.push(frame)
        frame = await blfReader.readFrame()
      }
      blfReader.close()

      expect(
        blfFrames.map((item) => [item.channel, item.id, item.dir, item.data.toString('hex')])
      ).toEqual([[1, 0x456, 'OUT', '05060708']])
    } finally {
      node.close()
      canSim.close()
      global.dataSet = originalDataSet
      global.deviceIndexMap.clear()
      originalDeviceIndexMap.forEach((channel, deviceId) => {
        global.deviceIndexMap.set(deviceId, channel)
      })
      await fs.rm(tempDir, { recursive: true, force: true })
    }
  })

  it('supports whole-file (Util.Init/End), per-describe (before/after), and per-test loggers simultaneously in test mode', async () => {
    vi.spyOn(console, 'table').mockImplementation(() => {})
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ecubus-worker-test-mode-log-'))
    const bundlePath = path.resolve(__dirname, '../../resources/lib/js/index.js')
    const scriptPath = path.join(tempDir, 'suite_log.js')
    const originalDataSet = global.dataSet
    const originalDeviceIndexMap = new Map(global.deviceIndexMap)

    await fs.writeFile(
      scriptPath,
      `const { Util, describe, test, before, after, startLog, output, CAN_ID_TYPE } = require(${JSON.stringify(bundlePath)});

let fileLogger;
Util.Init(async () => {
  fileLogger = await startLog({ path: 'logs/whole_file.blf', compression: 0 });
});
Util.End(async () => {
  await fileLogger?.stop();
});

const sendId = (id) => output({
  id,
  dir: 'OUT',
  data: Buffer.from([id & 0xff]),
  msgType: { idType: CAN_ID_TYPE.STANDARD, canfd: false, brs: false, remote: false }
});

describe('Suite A', () => {
  let suiteALog;
  before(async () => {
    suiteALog = await startLog('logs/suite_a.asc');
  });
  after(async () => {
    await suiteALog?.stop();
  });

  test('A1', async () => {
    const tcLog = await startLog('logs/tc_a1.asc');
    try {
      await sendId(0x101);
    } finally {
      await tcLog.stop();
    }
  });

  test('A2', async () => {
    await sendId(0x102);
  });
});

describe('Suite B', () => {
  let suiteBLog;
  before(async () => {
    suiteBLog = await startLog({ path: 'logs/suite_b.blf', compression: 0 });
  });
  after(async () => {
    await suiteBLog?.stop();
  });

  test('B1', async () => {
    await sendId(0x201);
  });
});

${testSentinelFooterJs}
`
    )

    const canSim = new SIMULATE_CAN({
      id: 'sim-can-test-mode',
      name: 'SIM_CAN_TM',
      handle: 61,
      vendor: 'simulate',
      canfd: false,
      bitrate: {
        freq: 500000,
        clock: '80',
        preScaler: 1,
        sjw: 1,
        timeSeg1: 1,
        timeSeg2: 1,
        zlgSpec: ''
      }
    })

    global.dataSet = {
      devices: { 'sim-can-test-mode': { type: 'can', canDevice: canSim.info } },
      tester: {},
      vars: {},
      database: { can: {}, lin: {}, orti: {} },
      nodes: {},
      logs: {},
      graphs: {},
      guages: {},
      datas: {},
      panels: {},
      replays: {},
      traces: {}
    } as any
    global.deviceIndexMap.set('sim-can-test-mode', 1)

    const nodeItem: NodeItem = {
      id: 'test-mode-node-1',
      name: 'SuiteLogTest',
      channel: ['sim-can-test-mode'],
      script: scriptPath,
      isTest: true
    }

    // 1) Discovery run (testOnly: true) must NOT execute Util.Init/before/after or create log files
    const discoveryNode = new NodeClass(nodeItem, tempDir, 'demo.ecb', {
      id: nodeItem.id,
      testOnly: true
    })
    discoveryNode.init(
      nodeItem,
      new Map([['sim-can-test-mode', canSim]]),
      new Map(),
      [],
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      {}
    )

    let runNode: NodeClass | undefined
    try {
      await discoveryNode.start({})
      await discoveryNode.getTestInfo()
      await discoveryNode.closeAsync()

      await expect(fs.access(path.join(tempDir, 'logs'))).rejects.toThrow()

      // 2) Actual test run with all 3 tests enabled
      runNode = new NodeClass(nodeItem, tempDir, 'demo.ecb', {
        id: nodeItem.id,
        testOnly: false
      })
      runNode.init(
        nodeItem,
        new Map([['sim-can-test-mode', canSim]]),
        new Map(),
        [],
        new Map(),
        new Map(),
        new Map(),
        new Map(),
        {}
      )

      await runNode.start({ 0: true, 1: true, 2: true })
      const events = await runNode.getTestInfo()
      await runNode.closeAsync()

      const failed = events?.filter((e) => e.type === 'test:fail') ?? []
      expect(failed).toEqual([])

      const readBlfIds = async (filePath: string) => {
        const reader = new BlfReader(filePath, 0)
        reader.init()
        const ids: number[] = []
        let frame = await reader.readFrame()
        while (frame) {
          ids.push(frame.id)
          frame = await reader.readFrame()
        }
        reader.close()
        return ids
      }

      expect(await readBlfIds(path.join(tempDir, 'logs', 'whole_file.blf'))).toEqual([
        0x101, 0x102, 0x201
      ])
      expect(await readAscFrames(path.join(tempDir, 'logs', 'suite_a.asc'))).toMatchObject([
        { id: 0x101 },
        { id: 0x102 }
      ])
      expect(await readAscFrames(path.join(tempDir, 'logs', 'tc_a1.asc'))).toMatchObject([
        { id: 0x101 }
      ])
      expect(await readBlfIds(path.join(tempDir, 'logs', 'suite_b.blf'))).toEqual([0x201])
    } finally {
      discoveryNode.close()
      runNode?.close()
      canSim.close()
      global.dataSet = originalDataSet
      global.deviceIndexMap.clear()
      originalDeviceIndexMap.forEach((channel, deviceId) => {
        global.deviceIndexMap.set(deviceId, channel)
      })
      await fs.rm(tempDir, { recursive: true, force: true })
    }
  })
})
