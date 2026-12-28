import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createRenderer, ssrContextKey } from 'vue'
import { createPinia } from 'pinia'
import mitt from 'mitt'
import { ElMessage } from 'element-plus'
import Trace from '../../src/renderer/src/views/uds/trace.vue'

vi.mock('@r/stores/data', () => ({
  useDataStore: () => ({ traces: {}, devices: { first: {}, second: {} } })
}))
vi.mock('i18next', () => ({ default: { t: (key: string) => key } }))
vi.mock('element-plus', () => ({
  ElLoading: { service: () => ({ close() {} }) },
  ElMessage: { error: vi.fn(), success: vi.fn(), warning: vi.fn() }
}))
vi.mock('e-virt-table', () => ({
  default: class {
    on() {}
    loadColumns() {}
    clearSelection() {}
    setExpandRowKeys() {}
    loadData() {}
    scrollYTo() {}
    destroy() {}
  }
}))

// Mount the real Trace setup and log subscriptions without rendering the canvas.
const renderer = createRenderer<any, any>({
  createElement: () => ({}),
  createText: () => ({}),
  createComment: () => ({}),
  insert() {},
  remove() {},
  setText() {},
  setElementText() {},
  parentNode: () => null,
  nextSibling: () => null,
  patchProp() {}
})
const createObjectURL = vi.fn((_blob: Blob) => 'blob:trace')
const invoke = vi.fn()
let logBus: ReturnType<typeof mitt>
let trace: any
let unmount: () => void

beforeEach(() => {
  vi.useFakeTimers()
  logBus = mitt()
  vi.stubGlobal('window', {
    logBus,
    URL: { createObjectURL, revokeObjectURL() {} },
    electron: {
      ipcRenderer: { on() {}, invoke },
      webUtils: { getPathForFile: (file: File) => file.name }
    }
  })
  vi.stubGlobal('document', {
    getElementById: () => ({}),
    createElement: () => ({ click() {} }),
    body: { appendChild() {}, removeChild() {} }
  })
  const app = renderer.createApp({ ...Trace, render: () => null }, { width: 900, height: 500 })
  app.use(createPinia())
  app.provide(ssrContextKey, {})
  app.provide('layout', { changeWinName() {} })
  const vm = app.mount({})
  trace = (vm.$ as any).setupState
  unmount = () => app.unmount()
})

afterEach(() => {
  unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

function emit(method: string, data: object) {
  logBus.emit(method, {
    values: [{ instance: 'CH2', label: 'device', message: { deviceId: 'second', method, data } }]
  })
}

function emitCan() {
  emit('canBase', {
    ts: 1_234_567,
    id: 0x123,
    dir: 'OUT',
    msgType: { idType: 'STANDARD', remote: false, canfd: false, brs: false },
    data: Uint8Array.of(0, 0xab)
  })
}

async function saveAsc() {
  const downloads = createObjectURL.mock.calls.length
  await trace.saveAll('asc')
  expect(createObjectURL).toHaveBeenCalledTimes(downloads + 1)
  return createObjectURL.mock.lastCall![0].text()
}

function dropFile() {
  return trace.onDrop({ dataTransfer: { files: [{ name: 'old.asc' }] } })
}

const linMessage = {
  frameId: 0x2d,
  direction: 'RECV',
  data: Uint8Array.of(0x11, 0xff, 0x58),
  checksumType: 'ENHANCED',
  checksum: 0x69
}

it('keeps the original LIN replay time and checksum in Trace', async () => {
  const absTimeStr = '2026-06-01 12:00:00.123'
  emit('linBase', { ...linMessage, ts: 987654, originalTs: 123456, absTimeStr })
  expect(await saveAsc()).toMatch(/0\.123456 L2 2d Rx 3 11 ff 58\s+checksum = 69 .*CSM = enhanced/)
  expect(trace.getData()[0]).toMatchObject({ ts: 123456, absTimeStr, raw: { checksum: 0x69 } })
})

it('opens LIN alone without a CAN mapping and retains payload, checksum and page timing', async () => {
  trace.database.devices.first = { type: 'can', canDevice: { name: 'CAN-A' } }
  trace.traceFilePageSize = 1
  invoke
    .mockResolvedValueOnce({
      sessionId: 'lin',
      totalFrames: 2,
      channels: [],
      linChannels: [1],
      measurementStartTimeMs: Date.UTC(2026, 5, 1, 12)
    })
    .mockResolvedValueOnce({
      frames: [{ bus: 'lin', channel: 1, method: 'linBase', ts: 123456, message: linMessage }],
      prevLastTs: -1
    })
    .mockResolvedValueOnce({
      frames: [{ bus: 'lin', channel: 1, method: 'linEvent', ts: 124000, msg: 'busSleep' }],
      prevLastTs: 123456
    })
    .mockResolvedValueOnce('full LIN file')
  await dropFile()
  expect(trace.channelMapDialogVisible).toBe(false)
  expect(trace.traceFileChannelCount).toBe(1)
  const [row] = trace.getData()
  expect(row).toMatchObject({
    method: 'linBase',
    seqIndex: 1,
    channel: 'L1',
    device: 'L1',
    dir: 'Rx',
    id: '0x2d',
    data: '11 ff 58 ',
    dlc: 3,
    msgType: 'LIN ENHANCED',
    absTimeStr: '2026-06-01 12:00:00.123'
  })
  trace.decodeSelectedRow(row)
  expect(trace.detailInfo.dataBytes).toEqual([0x11, 0xff, 0x58])
  expect(trace.detailInfo.frameFields).toContainEqual({ label: 'Checksum', value: '0x69' })
  await trace.loadTraceFilePage(1)
  const [event] = trace.getData()
  expect(event).toMatchObject({ method: 'linEvent', seqIndex: 2, deltaTs: 544, data: 'busSleep' })
  trace.decodeSelectedRow(event)
  expect(trace.detailInfo.dataBytes).toEqual([])
  expect(await saveAsc()).toBe('full LIN file')
  expect(invoke).toHaveBeenLastCalledWith('ipc-trace-file-export-asc', 'lin')
})

it('maps only CAN devices when a LIN error shares a channel number with CAN', async () => {
  trace.database.devices.first = { type: 'can', canDevice: { name: 'CAN-A' } }
  invoke
    .mockResolvedValueOnce({
      sessionId: 'mixed',
      totalFrames: 2,
      channels: [1],
      linChannels: [1]
    })
    .mockResolvedValueOnce({
      frames: [
        {
          channel: 1,
          ts: 100,
          id: 0x2d,
          dir: 'IN',
          msgType: { idType: 'STANDARD', canfd: false },
          data: Uint8Array.of(0xab)
        },
        {
          bus: 'lin',
          channel: 1,
          ts: 175,
          method: 'linError',
          msg: 'Checksum error',
          message: { ...linMessage, direction: 'SEND', checksum: 0 }
        }
      ],
      prevLastTs: -1
    })
  const opening = dropFile()
  await vi.waitFor(() => expect(trace.channelMapDialogVisible).toBe(true))
  expect(trace.channelMapTemp).toEqual([{ logChannel: 1, deviceId: 'first' }])
  trace.confirmChannelMap()
  await opening
  expect(trace.traceFileChannelCount).toBe(2)
  const [can, error] = trace.getData()
  expect(can).toMatchObject({ device: 'CAN-A', channel: 'CH1', method: 'canBase', data: 'ab ' })
  expect(error).toMatchObject({
    device: 'L1',
    channel: 'L1',
    method: 'linError',
    dir: 'Tx',
    deltaTs: 75,
    data: 'Checksum error'
  })
  trace.decodeSelectedRow(error)
  expect(trace.detailInfo.dataBytes).toEqual([0x11, 0xff, 0x58])
  expect(trace.detailInfo.frameFields).toContainEqual({ label: 'Checksum', value: '0x00' })
})

it('saves received CAN frames before the first refresh, exactly once', async () => {
  emitCan()
  const text = await saveAsc()
  expect(text).toMatch(/1\.234567 2\s+123\s+Tx\s+d 2 00 AB\r\nEnd TriggerBlock/)
  vi.advanceTimersByTime(100)
  expect(trace.getData()).toHaveLength(1)
})

it('discards pending frames on clear and explains when no records can be written to ASC', async () => {
  emitCan()
  trace.clearLog()
  emit('udsSent', { ts: 1, service: { name: 'DiagnosticSessionControl' }, recvData: [0x10, 1] })
  vi.advanceTimersByTime(100)
  await trace.saveAll('asc')
  expect(trace.getData().map((row: any) => row.method)).toEqual(['udsSent'])
  expect(createObjectURL).not.toHaveBeenCalled()
  expect(ElMessage.error).toHaveBeenCalledWith('uds.trace.messages.noAscRecords')
  emitCan()
  expect(await saveAsc()).toContain('00 AB')
})

it.each(['resume', 'clear'])(
  'leaves the imported file on %s and exports live rows',
  async (action) => {
    invoke
      .mockResolvedValueOnce({ sessionId: 'old', totalFrames: 1, channels: [1] })
      .mockResolvedValueOnce({ frames: [{ isError: true, channel: 1, ts: 0 }], prevLastTs: -1 })
      .mockResolvedValueOnce('full file')
    await dropFile()
    expect(await saveAsc()).toBe('full file')
    if (action === 'clear') {
      trace.clearLog()
      expect(invoke).toHaveBeenCalledWith('ipc-trace-file-close', 'old')
    }
    trace.togglePause()
    emitCan()
    vi.advanceTimersByTime(100)
    expect(await saveAsc()).toContain('00 AB')
    expect(invoke).toHaveBeenCalledWith('ipc-trace-file-close', 'old')
    expect(trace.getData()).toHaveLength(1)
  }
)

it('closes an empty file instead of offering a header-only export', async () => {
  invoke.mockResolvedValueOnce({ sessionId: 'empty', totalFrames: 0, channels: [] })
  await dropFile()
  expect(invoke).toHaveBeenCalledWith('ipc-trace-file-close', 'empty')
  expect(ElMessage.warning).toHaveBeenCalled()
  await trace.saveAll('asc')
  expect(createObjectURL).not.toHaveBeenCalled()
})

it('ignores a file that finishes opening after live capture resumes', async () => {
  let finishOpen!: (result: object) => void
  invoke.mockReturnValueOnce(new Promise((resolve) => (finishOpen = resolve)))
  const opening = dropFile()
  await Promise.resolve()
  expect(invoke).toHaveBeenCalledWith('ipc-trace-file-open', 'old.asc')
  trace.togglePause()
  emitCan()
  finishOpen({ sessionId: 'late', totalFrames: 1, channels: [1] })
  await opening
  expect(invoke).toHaveBeenCalledTimes(2)
  expect(invoke).toHaveBeenCalledWith('ipc-trace-file-close', 'late')
  expect(await saveAsc()).toContain('00 AB')
})
