import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { clearA2lCache, getCachedA2lDocument, type A2lDocument } from 'src/main/a2l'
import { a2lSignalId, isA2lScalar, type A2lSignalRef } from 'src/main/share/a2lSignal'
import { defaultXcpConnection } from 'src/main/share/xcpConfig'
import { A2lBindings } from 'src/main/xcp/a2lBindings'
import { a2lDecoder } from 'src/main/xcp/a2lValue'
import { ByteOrder } from 'src/main/share/xcp'
import { boundA2lSignals } from 'src/main/share/a2lSignal'
import { a2lSignalNode } from 'src/renderer/src/stores/a2lSignals'
import {
  clearSignalValues,
  recordSignalValues,
  currentSignalValue
} from 'src/renderer/src/stores/signalValues'
import { parseA2lData } from 'src/renderer/src/worker/dataParse'
import { createControl, createDocument } from 'src/renderer/src/views/uds/panel/free/model'
import { applyBinding } from 'src/renderer/src/views/uds/panel/free/sources'
import {
  canWrite,
  PanelConnection,
  sendControlValue,
  type PanelUpdate
} from 'src/renderer/src/views/uds/panel/free/runtime'

const file = `ASAP2_VERSION 1 71
/begin PROJECT Demo ""
  /begin MODULE ECU ""
    /begin MOD_COMMON "" BYTE_ORDER MSB_LAST /end MOD_COMMON
    /begin RECORD_LAYOUT Word FNC_VALUES 1 UWORD COLUMN_DIR DIRECT /end RECORD_LAYOUT
    /begin COMPU_METHOD Temp "" LINEAR "%6.1" "deg" COEFFS_LINEAR 0.5 -40 /end COMPU_METHOD
    /begin COMPU_METHOD Speed "" RAT_FUNC "%6.1" "rpm" COEFFS 0 4 0 0 0 1 /end COMPU_METHOD
    /begin MEASUREMENT Engine.Temp "" SWORD Temp 1 0 -50 200 ECU_ADDRESS 0x1234 ECU_ADDRESS_EXTENSION 2 BYTE_ORDER MSB_FIRST /end MEASUREMENT
    /begin MEASUREMENT State "" UBYTE NO_COMPU_METHOD 1 0 0 7 ECU_ADDRESS 0 BIT_MASK 0x1c /end MEASUREMENT
    /begin MEASUREMENT NoAddress "" UBYTE NO_COMPU_METHOD 1 0 0 10 /end MEASUREMENT
    /begin MEASUREMENT Vector "" UBYTE NO_COMPU_METHOD 1 0 0 10 ECU_ADDRESS 2 MATRIX_DIM 4 /end MEASUREMENT
    /begin CHARACTERISTIC Limit "" VALUE 0x1010 Word 0 Speed 0 8000 /end CHARACTERISTIC
  /end MODULE
/end PROJECT`
const cfg = defaultXcpConnection({
  id: 'one',
  name: 'bench',
  transport: 'udp',
  a2lFile: 'demo.a2l'
})
const ref: A2lSignalRef = {
  connectionId: cfg.id,
  moduleName: 'ECU',
  kind: 'measurement',
  name: 'Engine.Temp'
}
let path: string
let doc: A2lDocument
beforeAll(async () => {
  path = await mkdtemp(join(tmpdir(), 'a2l-bindings-'))
  await writeFile(join(path, cfg.a2lFile!), file)
  doc = (await getCachedA2lDocument(cfg.a2lFile!, { projectPath: path })).doc
})
afterAll(async () => {
  clearSignalValues()
  clearA2lCache()
  await rm(path, { recursive: true, force: true })
})

describe('A2L signal bindings', () => {
  it('decodes only the provided scalar bytes with module and symbol byte order', () => {
    const decode = (name: string, hex: string) =>
      a2lDecoder(doc.getSymbol(name)!, () => doc.getContent())(
        Buffer.from(hex, 'hex'),
        ByteOrder.INTEL
      )
    expect(decode('Engine.Temp', 'fffc')).toEqual({ rawValue: -4, value: -42 })
    expect(decode('Limit', 'a00f')).toEqual({ rawValue: 4000, value: 1000 })
    expect(decode('State', '94')).toEqual({ rawValue: 5, value: 5 })
    expect(isA2lScalar(doc.getSymbol('Vector'))).toBe(false)
    expect(isA2lScalar(doc.getSymbol('NoAddress'))).toBe(false)
  })

  it('stays idle until a matching successful upload, without repeating a sample or owning a timer', async () => {
    vi.useFakeTimers()
    const publish = vi.fn()
    const bindings = new A2lBindings({ one: cfg }, path, publish)
    try {
      const timers = vi.getTimerCount()
      await bindings.update([ref, ref])
      const memory = bindings.observe('one')
      const bytes = Buffer.from('fffc', 'hex')
      await vi.advanceTimersByTimeAsync(10000)
      expect(vi.getTimerCount()).toBe(timers)
      expect(publish).not.toHaveBeenCalled()
      bindings.observe('other').completed('shortUpload', [2, 0x1234, 2], bytes, 100)
      memory.completed('shortUpload', [2, 0x1234, 0], bytes, 101)
      memory.completed('shortUpload', [2, 0x1235, 2], bytes, 102)
      memory.completed('shortUpload', [1, 0x1234, 2], bytes.subarray(0, 1), 103)
      memory.completed('setMta', [0x1234, 2], Buffer.alloc(0), 104)
      memory.failed('upload')
      memory.completed('upload', [2], bytes, 105)
      expect(publish).not.toHaveBeenCalled()
      memory.completed('shortUpload', [2, 0x1234, 2], bytes, 109)
      await vi.advanceTimersByTimeAsync(10000)
      expect(publish.mock.calls).toEqual([[a2lSignalId(ref), { rawValue: -4, value: -42 }, 109]])
      memory.completed('setMta', [0x1232, 2], Buffer.alloc(0), 110)
      memory.completed('uploadBytes', [4], Buffer.from('aaaa0004', 'hex'), 111)
      expect(publish).toHaveBeenLastCalledWith(a2lSignalId(ref), { rawValue: 4, value: -38 }, 111)
      bindings.clear()
      memory.completed('shortUpload', [2, 0x1234, 2], bytes, 120)
      expect(publish).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('uses confirmed ODT mappings and skips unknown or incomplete DAQ packets', async () => {
    const publish = vi.fn()
    const bindings = new A2lBindings({ one: cfg }, path, publish)
    await bindings.update([ref])
    const memory = bindings.observe('one')
    const payload = Buffer.from('01020304aafffc', 'hex')
    memory.daq(1, 0, payload, 1)
    memory.completed('setDaqPtr', [1, 0, 0], null, 2)
    memory.completed('writeDaq', [0xff, 1, 0, 0], null, 3)
    memory.completed('writeDaq', [0xff, 2, 2, 0x1234], null, 4)
    memory.completed('setDaqListMode', [0x10, 1], null, 5)
    memory.completed('startStopDaqList', [1, 1], { firstPid: 8 }, 6)
    memory.daq(1, 0, payload, 7)
    memory.completed('getDaqResolutionInfo', [], { timestampMode: 4 }, 8)
    memory.daq(1, 0, payload.subarray(0, 6), 9)
    expect(publish).not.toHaveBeenCalled()
    memory.daq(1, 0, payload, 10)
    memory.daq(undefined, 8, payload, 11)
    memory.completed('readIndication', [], payload, 12)
    memory.completed('freeDaq', [], null, 13)
    memory.daq(1, 0, payload, 14)
    expect(publish.mock.calls).toEqual([
      [a2lSignalId(ref), { rawValue: -4, value: -42 }, 10],
      [a2lSignalId(ref), { rawValue: -4, value: -42 }, 11]
    ])
  })

  it('persists references and shares one time series across views without routing writes to CAN', () => {
    const row = doc.querySymbols({ query: 'Engine.Temp' }).items[0]
    const node = a2lSignalNode(cfg, 'ECU', { ...row, bindable: true })!
    expect(node.id).toBe(a2lSignalId(ref))
    expect(a2lSignalId({ ...ref, connectionId: 'two' })).not.toBe(node.id)
    expect(a2lSignalId({ ...ref, moduleName: 'ECU.2' })).not.toBe(node.id)
    expect(node.yAxis).toMatchObject({ min: -50, max: 200, unit: 'deg' })
    const control = createControl('number', 'temp', 'Temp')
    expect(applyBinding(control, { kind: 'signal', node })).toBe(true)
    expect(control).toMatchObject({ min: -50, max: 200, unit: 'deg', numberValueType: 'physical' })
    expect(canWrite(control)).toBe(false)
    expect(sendControlValue(control, 42, true, vi.fn())).toBe(false)
    const document = createDocument()
    document.controls.push(control)
    const project = JSON.parse(
      JSON.stringify({
        datas: { [node.id]: node },
        graphs: { [node.id]: node },
        guages: { [node.id]: node },
        panels: { p: { document } }
      })
    )
    expect(boundA2lSignals(project)).toEqual([ref])
    project.datas = project.graphs = project.guages = {}
    expect(boundA2lSignals(project)).toEqual([ref])
    const batch = parseA2lData(
      [1000000, 1250000].map((ts) => ({
        message: { key: node.id, ts, data: { rawValue: -4, value: -42 } }
      }))
    )
    expect(batch[node.id].map(([ts]) => ts)).toEqual([1, 1.25])
    recordSignalValues(batch)
    expect(currentSignalValue(node.id)).toEqual({ rawValue: -4, value: -42 })
    const update = vi.fn()
    const callbacks = new Map<string, (data: PanelUpdate) => void>()
    const connection = new PanelConnection(
      { on: callbacks.set.bind(callbacks), off: callbacks.delete.bind(callbacks) },
      update
    )
    connection.connect([control, { ...control, id: 'raw', numberValueType: 'raw' }])
    expect(update.mock.calls).toEqual([
      ['temp', -42],
      ['raw', -4]
    ])
    callbacks.get(node.id)!({ key: node.id, values: [[2, { rawValue: 4, value: -38 }]] })
    expect(update.mock.calls.slice(2)).toEqual([
      ['temp', -38],
      ['raw', 4]
    ])
    connection.disconnect()
    expect(callbacks.size).toBe(0)
  })
})
