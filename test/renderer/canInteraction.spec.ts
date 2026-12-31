import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createRenderer, nextTick, reactive, ssrContextKey } from 'vue'
import { createPinia } from 'pinia'
import { ElMessage } from 'element-plus'
import { canPeriodKey, isPanelCanPeriod } from '../../src/main/share/canIaData'
import { normalizeCanRowIds } from '../../src/renderer/src/stores/canInteraction'
import { useRuntimeStore } from '../../src/renderer/src/stores/runtime'
import Cani from '../../src/renderer/src/views/uds/ia/cani.vue'

vi.mock('@r/stores/data', () => ({ useDataStore: () => data }))
vi.mock('i18next', () => ({ default: { t: (key: string) => key } }))
vi.mock('vxe-table', () => ({ VxeGrid: {} }))
vi.mock('element-plus', () => ({ ElMessage: { error: vi.fn() } }))
vi.mock('@vueuse/core', () => ({ onKeyStroke() {}, onKeyUp() {} }))
vi.mock('../../src/renderer/src/views/uds/ia/canisignale.vue', () => ({ default: {} }))
vi.mock('../../src/renderer/src/views/uds/components/signal.vue', () => ({ default: {} }))

// Exercise the real CAN interaction setup, including Vue watchers and Pinia.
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

const panel = 'ia-1'
const other = 'ia-1-copy'
const uuid = 'row-b-10'
const key = canPeriodKey(panel, uuid)
const otherKey = canPeriodKey(other, uuid)
const invoke = vi.fn()
const send = vi.fn()
let data: any
let view: any
let runtime: ReturnType<typeof useRuntimeStore>
let unmount: () => void

function frame(id: string, type = 'periodic') {
  return { uuid: id, id: '142', channel: 'A', trigger: { type }, type: 'can', dlc: 1, data: ['11'] }
}

beforeEach(() => {
  data = reactive({
    devices: { A: { type: 'can', canDevice: { name: 'A' } } },
    ia: {
      [panel]: { type: 'can', action: [frame('a', 'manual'), frame(uuid)] },
      [other]: { type: 'can', action: [frame(uuid)] }
    },
    database: { can: {} }
  })
  invoke.mockResolvedValue(undefined)
  vi.stubGlobal('window', { electron: { ipcRenderer: { send, invoke } } })
  const app = renderer.createApp({ ...Cani, render: () => null }, { editIndex: panel, height: 400 })
  const pinia = createPinia()
  app.use(pinia)
  app.provide(ssrContextKey, {})
  runtime = useRuntimeStore(pinia)
  runtime.globalStart = true
  runtime.canPeriodsReady = true
  view = (app.mount({}).$ as any).setupState
  unmount = () => app.unmount()
})

afterEach(() => {
  unmount()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('ignores late start replies and blocks restarts while the measurement is stopping', async () => {
  const row = data.ia[panel].action[1]
  const starting = view.sendFrame(row)
  runtime.canPeriodsReady = false
  runtime.canPeriods = {}
  await starting
  expect(view.isSending(row)).toBe(false)
  await view.sendFrame(row)
  expect(invoke).toHaveBeenCalledTimes(1)
  runtime.canPeriodsReady = true
  await view.sendFrame(row)
  expect(invoke).toHaveBeenCalledTimes(2)
  expect(view.isSending(row)).toBe(true)
})

it('updates and stops the original task after deleting the preceding manual row', async () => {
  const rows = data.ia[panel].action
  await view.sendFrame(rows[1])
  expect(invoke).toHaveBeenCalledWith('ipc-send-can-period', key, rows[1])
  view.popoverIndex = 0
  view.deleteFrame()
  expect(rows.map((r: any) => r.uuid)).toEqual([uuid])
  expect(view.selectedSending).toBe(true)
  expect(view.gridOptions.editConfig.beforeEditMethod({ row: rows[0], column: {} })).toBe(false)
  view.deleteFrame()
  expect(rows).toHaveLength(1)
  view.editFrame()
  await nextTick()
  view.formData.data = ['22']
  await nextTick()
  expect(send).toHaveBeenCalledWith('ipc-update-can-period', key, rows[0])
  await view.sendFrame(rows[0])
  expect(invoke).toHaveBeenCalledTimes(2)
  expect(invoke).toHaveBeenLastCalledWith('ipc-stop-can-period', key)
  expect(view.selectedSending).toBe(false)
})

it('pastes a separate task even for the same CAN ID and clears by panel despite stale UI state', async () => {
  const rows = data.ia[panel].action
  view.popoverIndex = 1
  await view.sendFrame(rows[1])
  view.copyFrame()
  view.pasteFrame()
  expect(rows[2].uuid).not.toBe(uuid)
  expect(view.isSending(rows[2])).toBe(false)
  await view.sendFrame(rows[2])
  expect(invoke).toHaveBeenLastCalledWith(
    'ipc-send-can-period',
    canPeriodKey(panel, rows[2].uuid),
    rows[2]
  )
  runtime.canPeriods = { [otherKey]: true }
  await view.deleteAllFrames()
  expect(rows).toHaveLength(0)
  expect(invoke).toHaveBeenCalledWith('ipc-stop-panel-can-periods', panel)
  expect(runtime.canPeriods[otherKey]).toBe(true)
})

it('preserves new, pasted and database rows added while a panel clear awaits confirmation', async () => {
  const rows = data.ia[panel].action
  view.popoverIndex = 1
  view.copyFrame()
  let confirm!: () => void
  invoke.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      confirm = resolve
    })
  )
  const clearing = view.deleteAllFrames()
  await nextTick()
  view.addFrame()
  view.pasteFrame()
  view.handleFrameSelect({
    bindValue: { dbKey: 'db', frameInfo: { id: 0x142, name: 'Status', length: 1, is_fd: false } }
  })
  const [added, pasted, fromDb] = rows.slice(2)
  added.name = 'Keep this edit'
  view.popoverIndex = 3
  await view.deleteAllFrames()
  expect(invoke).toHaveBeenCalledExactlyOnceWith('ipc-stop-panel-can-periods', panel)
  confirm()
  await clearing

  expect(rows).toEqual([added, pasted, fromDb])
  expect(rows[0].name).toBe('Keep this edit')
  expect(rows[view.popoverIndex]).toBe(pasted)
  await view.sendFrame(pasted)
  expect(invoke).toHaveBeenLastCalledWith(
    'ipc-send-can-period',
    canPeriodKey(panel, pasted.uuid),
    pasted
  )
})

it('retains the stop action on an unconfirmed stop and ignores a second click while pending', async () => {
  const rows = data.ia[panel].action
  view.popoverIndex = 1
  runtime.canPeriods[key] = true
  invoke.mockRejectedValueOnce(
    new Error("Error invoking remote method 'ipc-stop-can-period': Error: Cannot confirm CAN stop")
  )
  const stopping = view.sendFrame(rows[1])
  view.sendFrame(rows[1])
  expect(view.selectedSending).toBe(true)
  await stopping
  expect(invoke).toHaveBeenCalledExactlyOnceWith('ipc-stop-can-period', key)
  expect(ElMessage.error).toHaveBeenCalledWith('Cannot confirm CAN stop')
  expect(runtime.canPeriods[key]).toBe(true)
  view.deleteFrame()
  expect(rows).toHaveLength(2)
})

it('keeps the rows and the main process task state when a panel stop fails', async () => {
  const rows = data.ia[panel].action
  runtime.canPeriods[key] = true
  const errors = 'Cannot confirm CAN stop: 0x142\nCannot confirm CAN stop: 0x143'
  invoke.mockRejectedValueOnce(
    new Error(`Error invoking remote method 'ipc-stop-panel-can-periods': Error: ${errors}`)
  )
  const clearing = view.deleteAllFrames()
  view.sendFrame(rows[1])
  view.addFrame()
  expect(invoke).toHaveBeenCalledExactlyOnceWith('ipc-stop-panel-can-periods', panel)
  await clearing
  expect(rows).toHaveLength(3)
  expect(view.isSending(rows[1])).toBe(true)
  expect(ElMessage.error).toHaveBeenCalledWith(errors)
})

it('mirrors a signal edit to a copied panel that shares the same row UUID', () => {
  const editing = data.ia[panel].action[1]
  const copy = data.ia[other].action[0]
  editing.database = copy.database = 'db'
  data.database.can.db = { messages: [{ id: 0x142, length: 1, signals: [] }] }
  runtime.canPeriods = { [key]: true, [otherKey]: true }
  view.mirrorCanonicalToRows('db', 0x142, uuid)
  expect(editing.data).toEqual(['11'])
  expect(copy.data).toEqual(['00'])
  expect(send).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenCalledWith('ipc-update-can-period', otherKey, copy)
})

it('repairs missing and duplicate legacy row IDs only within their own CAN panel', () => {
  const rows = data.ia[panel].action
  delete rows[0].uuid
  rows.push(frame(uuid), frame('  '))
  data.ia.lin = { type: 'lin', action: [{}] }
  normalizeCanRowIds(data.ia)
  const ids = rows.map((r: any) => r.uuid)
  expect(ids.every((id: string) => id.trim())).toBe(true)
  expect(new Set(ids).size).toBe(4)
  expect(ids[1]).toBe(uuid)
  expect(data.ia[other].action[0].uuid).toBe(uuid)
  expect(data.ia.lin.action).toEqual([{}])
  normalizeCanRowIds(data.ia)
  expect(rows.map((r: any) => r.uuid)).toEqual(ids)
})

it('matches exact panel IDs, including legacy numeric keys and IDs containing delimiters', () => {
  expect(isPanelCanPeriod(key, panel)).toBe(true)
  expect(isPanelCanPeriod(otherKey, panel)).toBe(false)
  expect(isPanelCanPeriod('ia-1-5', panel)).toBe(true)
  expect(isPanelCanPeriod('ia-1-copy-5', panel)).toBe(false)
  expect(isPanelCanPeriod(canPeriodKey('ia:1', 'x-2'), 'ia')).toBe(false)
  expect(isPanelCanPeriod(canPeriodKey('ia', '1:row-2'), 'ia:1')).toBe(false)
})

it('rolls back only the failed start and leaves manual sending unchanged', async () => {
  const rows = data.ia[panel].action
  runtime.canPeriods[otherKey] = true
  invoke.mockRejectedValueOnce(new Error('CAN device not found'))
  view.sendFrame(rows[1])
  await nextTick()
  expect(ElMessage.error).toHaveBeenCalledWith('CAN device not found')
  expect(runtime.canPeriods).toEqual({ [otherKey]: true })
  view.sendFrame(rows[0])
  expect(send).toHaveBeenCalledWith('ipc-send-can', rows[0])
})
