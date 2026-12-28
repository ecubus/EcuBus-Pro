import fs from 'fs/promises'
import { EventEmitter } from 'events'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('src/main/docan/cansub', () => ({
  CANSUB_CAN: class {}
}))

const { ProjectRuntime, prepareProjectVars, startProjectFileLogs } = await import(
  'src/main/projectRuntime'
)
const { CanLOG, LinLOG, removeDeviceTransportAsync } = await import('src/main/log')
const { AscReader } = await import('src/main/replay/ascReader')
const { BlfReader } = await import('src/main/replay/blfReader')
const { NodeClass } = await import('src/main/nodeItem')
const { parseProject } = await import('src/cli/project')
const { default: testMain } = await import('src/cli/test')
import { testSentinelFooterJs } from 'src/main/docan/testSentinelFooter'
import type { NodeClass as NodeClassType } from 'src/main/nodeItem'
import { CAN_ADDR_FORMAT, CAN_ADDR_TYPE, CAN_ID_TYPE } from 'src/main/share/can'
import { LinMode } from 'src/main/share/lin'
import type { DataSet, LogItem } from 'src/preload/data'

const bundlePath = path.resolve(__dirname, '../../resources/lib/js/index.js')

function makeBaseDataSet(overrides: Partial<DataSet> = {}): DataSet {
  return {
    devices: {},
    ia: {},
    tester: {},
    xcp: {},
    subFunction: {},
    nodes: {},
    database: { can: {}, lin: {}, orti: {} },
    graphs: {},
    guages: {},
    vars: {},
    datas: {},
    panels: {},
    logs: {},
    traces: {},
    pluginData: {},
    replays: {},
    ...overrides
  }
}

describe('CLI/GUI runtime parity', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('delivers setVar <-> Util.OnVar across script nodes and test nodes, syncs Init vars, applies panelStartValues, and awaits Util.End', async () => {
    vi.spyOn(console, 'table').mockImplementation(() => {})
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ecubus-cli-parity-'))
    const originalDataSet = global.dataSet
    const originalVars = global.vars
    const originalDeviceIndexMap = new Map(global.deviceIndexMap)

    const io808Script = path.join(tempDir, 'io808.js')
    const disabledScript = path.join(tempDir, 'disabled.js')
    const testScript = path.join(tempDir, 'kl30_test.js')
    const endMarkerPath = path.join(tempDir, 'io808_end.txt')
    const disabledMarkerPath = path.join(tempDir, 'disabled_ran.txt')
    const varLogPath = path.join(tempDir, 'io808_var_events.json')

    await fs.writeFile(
      io808Script,
      `const fs = require('fs');
const { Util, getVar, setVar } = require(${JSON.stringify(bundlePath)});

const seen = [];
Util.Init(async () => {
  const initialKl30 = getVar('ExternalDevice.KL30');
  seen.push({ phase: 'init', kl30: initialKl30 });
  setVar('ExternalDevice.InitValue', 42);
});

Util.OnVar('ExternalDevice.KL30', async ({ name, value }) => {
  seen.push({ phase: 'onVar', name, value });
  fs.writeFileSync(${JSON.stringify(varLogPath)}, JSON.stringify(seen));
  setVar('ExternalDevice.RelayState', value ? 'ON' : 'OFF');
});

Util.End(async () => {
  await new Promise((r) => setTimeout(r, 40));
  fs.writeFileSync(${JSON.stringify(endMarkerPath)}, JSON.stringify(seen));
});
`
    )

    await fs.writeFile(
      disabledScript,
      `const fs = require('fs');
const { Util } = require(${JSON.stringify(bundlePath)});
Util.Init(() => {
  fs.writeFileSync(${JSON.stringify(disabledMarkerPath)}, 'should-not-run');
});
`
    )

    await fs.writeFile(
      testScript,
      `const { Util, describe, test, assert, getVar, setVar } = require(${JSON.stringify(bundlePath)});

describe('ExternalDevice KL30', () => {
  test('receives script Init var and triggers IO808 Util.OnVar via setVar', async () => {
    assert.strictEqual(getVar('ExternalDevice.KL30'), 0);
    assert.strictEqual(getVar('ExternalDevice.InitValue'), 42);

    const relayChanged = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for IO808 OnVar reply')), 4000);
      Util.OnVarOnce('ExternalDevice.RelayState', ({ value }) => {
        clearTimeout(timer);
        resolve(value);
      });
    });

    setVar('ExternalDevice.KL30', 1);
    const relayState = await relayChanged;
    assert.strictEqual(relayState, 'ON');
    assert.strictEqual(getVar('ExternalDevice.RelayState'), 'ON');
  });
});

${testSentinelFooterJs}
`
    )

    const data = makeBaseDataSet({
      vars: {
        group_ext: {
          type: 'user',
          id: 'group_ext',
          name: 'ExternalDevice'
        },
        var_kl30: {
          type: 'user',
          id: 'var_kl30',
          parentId: 'group_ext',
          name: 'KL30',
          value: {
            type: 'number',
            initValue: 0,
            // Saved stale value from a previous run; panel rememberValue=false must reset it to 0
            value: 1
          }
        },
        var_init: {
          type: 'user',
          id: 'var_init',
          parentId: 'group_ext',
          name: 'InitValue',
          value: {
            type: 'number',
            initValue: 0
          }
        },
        var_relay: {
          type: 'user',
          id: 'var_relay',
          parentId: 'group_ext',
          name: 'RelayState',
          value: {
            type: 'string',
            initValue: 'OFF'
          }
        }
      },
      panels: {
        panel_1: {
          id: 'panel_1',
          name: 'MainPanel',
          document: {
            controls: [
              {
                id: 'ctrl_kl30',
                type: 'switch',
                readOnly: false,
                rememberValue: false,
                initialValue: 0,
                binding: {
                  kind: 'variable',
                  node: {
                    type: 'variable',
                    id: 'var_kl30',
                    name: 'KL30',
                    bindValue: {
                      variableId: 'var_kl30',
                      variableType: 'user',
                      variableName: 'KL30',
                      variableFullName: 'ExternalDevice.KL30',
                      variableValueType: 'number'
                    }
                  }
                }
              }
            ]
          }
        } as any
      },
      nodes: {
        node_io808: {
          id: 'node_io808',
          name: 'IO808',
          channel: [],
          script: io808Script
        },
        node_disabled: {
          id: 'node_disabled',
          name: 'DisabledNode',
          channel: [],
          script: disabledScript,
          disabled: true
        },
        node_test: {
          id: 'node_test',
          name: 'KL30Test',
          channel: [],
          script: testScript,
          isTest: true
        }
      }
    })

    const runtime = new ProjectRuntime(tempDir, 'demo.ecb', data)
    let testNode: NodeClassType | undefined
    try {
      await runtime.start()

      // Disabled node must not have started
      await expect(fs.access(disabledMarkerPath)).rejects.toThrow()

      testNode = new NodeClass(data.nodes.node_test, tempDir, 'demo.ecb', {
        id: data.nodes.node_test.id,
        testOnly: false
      })
      testNode.init(
        data.nodes.node_test,
        runtime.canBaseMap,
        runtime.linBaseMap,
        runtime.doips,
        runtime.ethBaseMap,
        runtime.pwmBaseMap,
        runtime.someipMap,
        runtime.serialBaseMap,
        data.tester
      )
      await testNode.start({ 0: true })
      const events = await testNode.getTestInfo()
      const failed = events?.filter((e) => e.type === 'test:fail') ?? []
      expect(failed).toEqual([])

      await testNode.closeAsync()
      testNode = undefined

      await runtime.stop()

      // IO808 received KL30=1 via Util.OnVar AND completed its async Util.End() before stop resolved
      const endSeen = JSON.parse(await fs.readFile(endMarkerPath, 'utf8'))
      expect(endSeen).toEqual([
        { phase: 'init', kl30: 0 },
        { phase: 'onVar', name: 'ExternalDevice.KL30', value: 1 }
      ])
    } finally {
      if (testNode) {
        await testNode.closeAsync()
      }
      await runtime.stop()
      global.dataSet = originalDataSet
      global.vars = originalVars
      global.deviceIndexMap.clear()
      originalDeviceIndexMap.forEach((channel, deviceId) => {
        global.deviceIndexMap.set(deviceId, channel)
      })
      await fs.rm(tempDir, { recursive: true, force: true })
    }
  })

  it('sets up CAN TesterPresent and project ASC file logging in ProjectRuntime', async () => {
    vi.spyOn(console, 'table').mockImplementation(() => {})
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ecubus-cli-tp-log-'))
    const originalDataSet = global.dataSet
    const originalVars = global.vars
    const originalDeviceIndexMap = new Map(global.deviceIndexMap)

    const funcAddr = {
      idType: CAN_ID_TYPE.STANDARD,
      addrFormat: CAN_ADDR_FORMAT.NORMAL,
      addrType: CAN_ADDR_TYPE.FUNCTIONAL,
      name: 'Func',
      canfd: false,
      brs: false,
      remote: false,
      SA: 'F1',
      TA: '00',
      AE: '',
      canIdTx: '0x7DF',
      canIdRx: '0x7E8',
      nAs: 1000,
      nAr: 1000,
      nBs: 1000,
      nCr: 1000,
      stMin: 0,
      bs: 0,
      maxWTF: 0,
      dlc: 8,
      padding: true,
      paddingValue: '00'
    }

    const data = makeBaseDataSet({
      devices: {
        can_sim: {
          type: 'can',
          canDevice: {
            id: 'can_sim',
            name: 'SIM_CAN',
            handle: 55,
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
          }
        }
      },
      tester: {
        tester_1: {
          id: 'tester_1',
          name: 'ECU_Tester',
          type: 'can',
          targetDeviceId: 'can_sim',
          udsTime: {
            pTime: 2000,
            pExtTime: 5000,
            s3Time: 2000,
            testerPresentEnable: true,
            testerPresentAddrIndex: 0
          },
          seqList: [],
          address: [{ type: 'can', canAddr: funcAddr }],
          allServiceList: {}
        }
      },
      logs: {
        invalid: {
          id: 'invalid',
          name: 'Unconnected',
          type: 'file',
          format: 'blf',
          path: 'invalid/unconnected.blf',
          channel: [],
          method: ['canBase']
        },
        log_1: {
          id: 'log_1',
          name: 'BusLog',
          type: 'file',
          format: 'asc',
          path: 'logs/capture.asc',
          channel: ['can_sim'],
          method: ['canBase', 'canError']
        }
      }
    })

    const runtime = new ProjectRuntime(tempDir, 'demo.ecb', data)
    try {
      await runtime.start()

      const canBase = runtime.canBaseMap.get('can_sim')
      expect(canBase).toBeDefined()

      // TesterPresent option must be registered on the CAN device just like GUI
      const tp = canBase!.setOption('getTesterPresent', funcAddr)
      expect(tp).toBeDefined()
      expect(tp.timeout).toBe(2000)

      // Send a CAN frame and stop runtime so the project ASC logger flushes
      await canBase!.writeBase(
        0x123,
        { idType: CAN_ID_TYPE.STANDARD, canfd: false, brs: false, remote: false },
        Buffer.from([0x11, 0x22, 0x33, 0x44])
      )

      await runtime.stop()

      const logsDir = path.join(tempDir, 'logs')
      await expect(fs.stat(path.join(tempDir, 'invalid'))).rejects.toMatchObject({ code: 'ENOENT' })
      const files = await fs.readdir(logsDir)
      const ascFile = files.find((f) => f.startsWith('capture_') && f.endsWith('.asc'))
      expect(ascFile).toBeDefined()
      const content = await fs.readFile(path.join(logsDir, ascFile!), 'utf8')
      expect(content).toContain('Begin Triggerblock')
      expect(content).toMatch(/1\s+123\s+Tx\s+d 4 11 22 33 44/)
      expect(content).toContain('End TriggerBlock')
    } finally {
      await runtime.stop()
      global.dataSet = originalDataSet
      global.vars = originalVars
      global.deviceIndexMap.clear()
      originalDeviceIndexMap.forEach((channel, deviceId) => {
        global.deviceIndexMap.set(deviceId, channel)
      })
      await fs.rm(tempDir, { recursive: true, force: true })
    }
  })

  it.each(['asc', 'blf'])('validates %s file loggers before creating any files', async (format) => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ecubus-project-log-'))
    const warn = vi.spyOn(global.sysLog, 'warn').mockImplementation(() => global.sysLog)
    const can = new CanLOG('TEST', 'CAN1', 'can', new EventEmitter())
    const lin = new LinLOG('TEST', 'LIN1', 'lin', new EventEmitter())
    const logger = (name: string, channel: string[], method: string[]): LogItem => ({
      name,
      id: name,
      type: 'file',
      format,
      path: `${name}/capture.${format}`,
      channel,
      method
    })
    const data = makeBaseDataSet({
      devices: {
        can: {
          type: 'can',
          canDevice: {
            id: 'can',
            name: 'CAN1',
            vendor: 'simulate',
            handle: 1,
            canfd: false,
            bitrate: { freq: 500000, timeSeg1: 1, timeSeg2: 1, sjw: 1, preScaler: 1 }
          }
        },
        lin: {
          type: 'lin',
          linDevice: {
            id: 'lin',
            name: 'LIN1',
            vendor: 'simulate',
            baudRate: 19200,
            mode: LinMode.MASTER,
            device: { id: 'lin', label: 'LIN1', handle: 1 }
          }
        },
        incomplete: { type: 'can' }
      },
      logs: {
        empty: logger('empty', [], ['canBase']),
        unselected: logger('unselected', ['can'], []),
        stale: logger('stale', ['deleted', 'incomplete'], ['canBase']),
        mismatch: logger('mismatch', ['lin'], ['canBase']),
        unsupported: logger('unsupported', ['can'], ['ipBase']),
        partial: logger('partial', ['deleted', 'can', 'lin'], ['canBase', 'ipBase']),
        mixed: logger('mixed', ['can', 'lin'], ['canBase', 'linEvent']),
        silent: logger('silent', ['can'], ['canError']),
        disabled: { ...logger('disabled', ['can'], ['canBase']), disabled: true },
        events: logger('events', ['lin'], ['linEvent'])
      }
    })
    const before = structuredClone(data.logs)
    const previous = global.dataSet
    global.dataSet = data
    const ids: string[] = []
    try {
      ids.push(...startProjectFileLogs(data.logs, tempDir, 'demo.ecb'))
      can.canBase({
        id: 0x123,
        ts: 1000,
        data: Buffer.from([0x42]),
        dir: 'IN',
        msgType: { idType: CAN_ID_TYPE.STANDARD, canfd: false, brs: false, remote: false }
      })
      lin.sendEvent('busSleep', 2000)
      await Promise.all(ids.map(removeDeviceTransportAsync))
      const expected =
        format === 'asc' ? ['events', 'mixed', 'partial', 'silent'] : ['mixed', 'partial', 'silent']
      expect((await fs.readdir(tempDir)).sort()).toEqual(expected)
      expect(ids).toHaveLength(expected.length)
      expect(data.logs).toEqual(before)
      const messages = warn.mock.calls.map(([msg]) => String(msg))
      const invalid = ['empty', 'unselected', 'stale', 'mismatch', 'unsupported', 'partial']
      if (format === 'blf') invalid.push('events', 'mixed')
      expect(messages).toHaveLength(invalid.length)
      for (const name of invalid) {
        expect(messages.filter((msg) => msg.includes('"' + name + '"'))).toHaveLength(1)
      }
      expect(messages.find((msg) => msg.includes('"empty"'))).toContain('No devices connected')
      expect(messages.find((msg) => msg.includes('"unselected"'))).toContain('Select CAN')
      expect(messages.find((msg) => msg.includes('"stale"'))).toContain('deleted')
      expect(messages.find((msg) => msg.includes('"mismatch"'))).toContain('LIN1')
      const partial = messages.find((msg) => msg.includes('"partial"'))
      expect(partial).toContain('deleted')
      expect(partial).toContain('ipBase')
      expect(partial).toContain('LIN1')
      for (const name of expected) {
        const dir = path.join(tempDir, name)
        const files = await fs.readdir(dir)
        expect(files).toHaveLength(1)
        const file = path.join(dir, files[0])
        if (format === 'asc') {
          const text = await fs.readFile(file, 'utf8')
          expect(text).toContain('End TriggerBlock')
          expect(text.includes('SleepModeEvent')).toBe(name === 'events' || name === 'mixed')
        }
        const reader = format === 'asc' ? new AscReader(file, 0) : new BlfReader(file, 0)
        reader.init()
        try {
          if (name === 'partial' || name === 'mixed') {
            expect(await reader.readFrame()).toMatchObject({ id: 0x123 })
          }
          if (format === 'asc' && (name === 'events' || name === 'mixed')) {
            expect(await reader.readFrame()).toMatchObject({
              bus: 'lin',
              method: 'linEvent',
              msg: 'busSleep',
              ts: 2000
            })
          }
          expect(await reader.readFrame()).toBeNull()
        } finally {
          reader.close()
        }
      }
    } finally {
      await Promise.all(ids.map(removeDeviceTransportAsync))
      global.dataSet = previous
      can.close()
      lin.close()
      await fs.rm(tempDir, { recursive: true, force: true })
    }
  })

  it('prepareProjectVars initializes global.vars with dotted names and system vars', () => {
    const data = makeBaseDataSet({
      vars: {
        g1: { type: 'user', id: 'g1', name: 'NS' },
        v1: {
          type: 'user',
          id: 'v1',
          parentId: 'g1',
          name: 'Flag',
          value: { type: 'number', initValue: 7 }
        }
      }
    })
    prepareProjectVars(data, { applyPanelStartValues: true })
    expect(global.vars['v1']?.name).toBe('NS.Flag')
    expect(global.vars['EventLoopDelay.avg']).toBeDefined()
  })

  it('runs cli testMain end-to-end with --view (no hardware) and full test run with script node OnVar', async () => {
    vi.spyOn(console, 'table').mockImplementation(() => {})
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ecubus-cli-e2e-'))
    const originalDataSet = global.dataSet
    const originalVars = global.vars
    const originalDeviceIndexMap = new Map(global.deviceIndexMap)

    const nodeScript = path.join(tempDir, 'relay_node.js')
    const testScript = path.join(tempDir, 'e2e_test.js')
    const projectFile = path.join(tempDir, 'demo.ecb')
    const endMarker = path.join(tempDir, 'relay_end.txt')

    await fs.writeFile(
      nodeScript,
      `const fs = require('fs');
const { Util, setVar } = require(${JSON.stringify(bundlePath)});
Util.OnVar('ExternalDevice.KL30', ({ value }) => {
  setVar('ExternalDevice.Ack', value * 10);
});
Util.End(async () => {
  fs.writeFileSync(${JSON.stringify(endMarker)}, 'ended');
});
`
    )

    await fs.writeFile(
      testScript,
      `const { Util, describe, test, assert, setVar } = require(${JSON.stringify(bundlePath)});
describe('CLI E2E', () => {
  test('triggers relay node via setVar', async () => {
    const ackPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout waiting for Ack')), 4000);
      Util.OnVarOnce('ExternalDevice.Ack', ({ value }) => {
        clearTimeout(timer);
        resolve(value);
      });
    });
    setVar('ExternalDevice.KL30', 1);
    assert.strictEqual(await ackPromise, 10);
  });
});
${testSentinelFooterJs}
`
    )

    const projectData = makeBaseDataSet({
      vars: {
        g_ext: { type: 'user', id: 'g_ext', name: 'ExternalDevice' },
        v_kl30: {
          type: 'user',
          id: 'v_kl30',
          parentId: 'g_ext',
          name: 'KL30',
          value: { type: 'number', initValue: 0 }
        },
        v_ack: {
          type: 'user',
          id: 'v_ack',
          parentId: 'g_ext',
          name: 'Ack',
          value: { type: 'number', initValue: 0 }
        }
      },
      nodes: {
        n_relay: {
          id: 'n_relay',
          name: 'IO808',
          channel: [],
          script: nodeScript
        },
        n_test: {
          id: 'n_test',
          name: 'MainTest',
          channel: [],
          script: testScript,
          isTest: true
        }
      }
    })

    await fs.writeFile(projectFile, JSON.stringify({ data: projectData }))

    try {
      const parsed = await parseProject(projectFile)

      // 1) --view mode discovers tests without starting script nodes
      await testMain(
        parsed.projectPath,
        parsed.projectName,
        parsed.data,
        'MainTest',
        undefined,
        false,
        true
      )
      await expect(fs.access(endMarker)).rejects.toThrow()

      // 2) Full run starts IO808, passes test via setVar -> Util.OnVar, and runs Util.End
      await testMain(
        parsed.projectPath,
        parsed.projectName,
        parsed.data,
        'MainTest',
        undefined,
        false,
        false
      )
      expect(await fs.readFile(endMarker, 'utf8')).toBe('ended')
    } finally {
      global.dataSet = originalDataSet
      global.vars = originalVars
      global.deviceIndexMap.clear()
      originalDeviceIndexMap.forEach((channel, deviceId) => {
        global.deviceIndexMap.set(deviceId, channel)
      })
      await fs.rm(tempDir, { recursive: true, force: true })
    }
  })
})
