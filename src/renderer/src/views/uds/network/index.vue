<template>
  <div>
    <div id="networkMain" class="w">
      <div v-show="!sidebarHidden" class="left">
        <div class="tree-search">
          <el-input
            v-model="query"
            size="small"
            clearable
            :placeholder="i18next.t('uds.network.tree.search')"
            :aria-label="i18next.t('uds.network.tree.search')"
            @keydown.esc.stop="query = ''"
            @keydown.enter="selectFirst"
          >
            <template #prefix><Icon :icon="searchIcon" /></template>
          </el-input>
          <el-button
            text
            size="small"
            :title="i18next.t('uds.network.tree.hide')"
            :aria-label="i18next.t('uds.network.tree.hide')"
            @click="sidebarHidden = true"
            ><Icon :icon="closePanel"
          /></el-button>
        </div>
        <el-scrollbar :height="Math.max(0, h - 40)">
          <div ref="treeList">
            <div
              v-for="{ item, depth, parent } in rows"
              :key="item.key"
              class="tree-row"
              :style="{ paddingLeft: depth * 18 + 'px' }"
              :class="{ selected: item.id && item.id === udsView.selectedElement }"
            >
              <button
                type="button"
                class="tree-node"
                :class="{ isTop: depth === 0 }"
                :data-network-id="item.id"
                :title="item.label"
                :aria-expanded="item.id ? undefined : !collapsed.has(item.key)"
                :aria-pressed="item.id ? item.id === udsView.selectedElement : undefined"
                @click="activate(item)"
                @dblclick.stop="item.id && editElement(item.id)"
              >
                <Icon
                  v-if="!item.id"
                  class="chevron"
                  :class="{ expanded: !collapsed.has(item.key) }"
                  :icon="chevron"
                />
                <Icon :icon="item.icon" />
                <span>{{ item.label }}</span>
              </button>
              <el-button
                v-if="item.canAdd"
                link
                type="primary"
                :aria-label="' + ' + item.label"
                @click="addNode(item.type, parent)"
              >
                <Icon :icon="circlePlusFilled" />
              </el-button>
            </div>
            <div v-if="!rows.length" class="tree-empty">
              {{ i18next.t('uds.network.tree.empty') }}
            </div>
          </div>
        </el-scrollbar>
      </div>
      <div v-show="!sidebarHidden" id="networkShift" class="shift" />
      <el-button
        v-if="sidebarHidden"
        class="open-panel"
        size="small"
        :title="i18next.t('uds.network.tree.show')"
        :aria-label="i18next.t('uds.network.tree.show')"
        @click="sidebarHidden = false"
        ><Icon :icon="openPanel"
      /></el-button>
      <div v-loading="loading" class="right">
        <div id="networkGraph" @contextmenu.prevent="handleGraphContextMenu" />
      </div>
      <div
        ref="toolbar"
        class="viewport-tools"
        role="group"
        :aria-label="i18next.t('uds.network.viewport.label')"
        @mousedown.left.prevent
      >
        <el-button
          text
          :disabled="zoom <= MIN_ZOOM"
          :title="i18next.t('uds.network.viewport.out')"
          :aria-label="i18next.t('uds.network.viewport.out')"
          @click="viewport?.zoomCenter(1 / 1.2)"
        >
          <Icon :icon="zoomOutRounded" />
        </el-button>
        <el-button
          text
          class="zoom-value"
          :title="i18next.t('uds.network.viewport.reset')"
          :aria-label="i18next.t('uds.network.viewport.reset')"
          @click="viewport?.zoomCenter(1)"
        >
          {{ Math.round(zoom * 100) }}%
        </el-button>
        <el-button
          text
          :disabled="zoom >= MAX_ZOOM"
          :title="i18next.t('uds.network.viewport.in')"
          :aria-label="i18next.t('uds.network.viewport.in')"
          @click="viewport?.zoomCenter(1.2)"
        >
          <Icon :icon="zoomInRounded" />
        </el-button>
        <el-divider direction="vertical" />
        <el-button
          text
          class="arrange-network"
          :title="i18next.t('uds.network.viewport.arrange')"
          :aria-label="i18next.t('uds.network.viewport.arrange')"
          @click="arrangeNetwork"
        >
          <Icon :icon="arrangeIcon" />
        </el-button>
        <el-button
          v-if="previousLayout"
          text
          class="restore-network"
          :title="i18next.t('uds.network.viewport.restore')"
          :aria-label="i18next.t('uds.network.viewport.restore')"
          @click="restoreLayout"
        >
          <Icon :icon="undoIcon" />
        </el-button>
        <el-button
          text
          :title="i18next.t('uds.network.viewport.fit')"
          :aria-label="i18next.t('uds.network.viewport.fit')"
          @click="fitPaper"
        >
          <Icon :icon="fullscreenIcon" />
        </el-button>
      </div>
      <!-- Context menu -->
      <div
        v-if="contextMenu.visible"
        class="context-menu"
        :style="{ left: contextMenu.x + 'px', top: contextMenu.y + 'px' }"
      >
        <div class="context-menu-item" @click="handleContextEdit">
          <Icon :icon="editIcon" class="menu-icon" />
          {{ i18next.t('uds.network.contextMenu.edit') }}
        </div>
        <div class="context-menu-item" @click="handleContextCopy">
          <Icon :icon="copyIcon" class="menu-icon" />
          {{ i18next.t('uds.network.contextMenu.copy') }}
        </div>
        <div
          v-if="contextMenu.canDelete"
          class="context-menu-item danger"
          @click="handleContextDelete"
        >
          <Icon :icon="deleteIcon" class="menu-icon" />
          {{ i18next.t('uds.network.contextMenu.delete') }}
        </div>
      </div>
    </div>
  </div>
</template>
<script lang="ts" setup>
import { createViewport, MAX_ZOOM, MIN_ZOOM } from './canvas/viewport'
import * as joint from '@joint/core'
import {
  computed,
  onMounted,
  shallowRef,
  toRef,
  ref,
  nextTick,
  watch,
  provide,
  inject,
  onUnmounted,
  watchEffect
} from 'vue'
import {
  UDSView,
  udsHardware,
  Node as UdsNode,
  Replay as UdsReplay,
  XcpNode,
  getCeilInstanceAs
} from './udsView'
import {
  deviceInfo,
  interactiveInfo,
  nodeInfo,
  logInfo,
  replayInfo,
  xcpInfo
} from './shapes/cardInfo'
import { useRuntimeStore, useGlobalStart } from '@r/stores/runtime'
import type { NetworkLayout } from './canvas/layout'
import arrangeIcon from '@iconify/icons-material-symbols/account-tree-outline'
import undoIcon from '@iconify/icons-material-symbols/undo-rounded'
import fullscreenIcon from '@iconify/icons-material-symbols/fullscreen'
import zoomInRounded from '@iconify/icons-material-symbols/add-rounded'
import zoomOutRounded from '@iconify/icons-material-symbols/remove-rounded'
import { Icon, IconifyIcon } from '@iconify/vue'
import searchIcon from '@iconify/icons-material-symbols/search-rounded'
import openPanel from '@iconify/icons-material-symbols/left-panel-open-outline-rounded'
import closePanel from '@iconify/icons-material-symbols/left-panel-close-outline-rounded'
import chevron from '@iconify/icons-material-symbols/chevron-right-rounded'
import { visibleRows, findPath, matchesQuery, type Tree } from './canvas/tree'
import circlePlusFilled from '@iconify/icons-ep/circle-plus-filled'
import { ElMessageBox } from 'element-plus'
import editIcon from '@iconify/icons-material-symbols/edit'
import fileIcon from '@iconify/icons-material-symbols/file-open-rounded'
import copyIcon from '@iconify/icons-material-symbols/content-copy'
import deleteIcon from '@iconify/icons-material-symbols/delete'
import { Layout } from '../layout'
import { v4 } from 'uuid'
import { useDataStore } from '@r/stores/data'
import deviceIcon from '@iconify/icons-material-symbols/important-devices-outline'
import interIcon from '@iconify/icons-material-symbols/interactive-space-outline'
import networkNode from '@iconify/icons-material-symbols/network-node'
import nodeIcon from '@iconify/icons-material-symbols/variables-outline-rounded'
import { useProjectStore } from '@r/stores/project'
import soaIcon from '@iconify/icons-material-symbols/linked-services-outline'
import xcpIcon from '@iconify/icons-mdi/chip'
import replayIcon from '@iconify/icons-material-symbols/replay'
import i18next from 'i18next'
import { NodeItem, Inter, LogItem, ReplayItem } from 'src/preload/data'
import {
  defaultXcpConnection,
  xcpLinkedDeviceId,
  type XcpConnectionConfig,
  type XcpConnectionStatus
} from 'nodeCan/xcpConfig'
import { cloneDeep, isEqual } from 'lodash'
import { UdsDevice } from 'nodeCan/uds'
import { resolveLogSelection } from 'nodeCan/logFile'

const dataBase = useDataStore()
const globalStart = useGlobalStart()
const runtime = useRuntimeStore()
const sidebarWidth = ref(220)
const sidebarHidden = ref(false)
const leftWidth = computed(() => (sidebarHidden.value ? 0 : sidebarWidth.value))
const toolbar = ref<HTMLElement>()
const treeList = ref<HTMLElement>()
const query = ref('')
const folded = ref(new Set<string>())
const searchFolded = ref(new Set<string>())
const collapsed = computed(() => (query.value.trim() ? searchFolded.value : folded.value))
watch(query, () => searchFolded.value.clear())
const initDone = ref(false)

// When globalStart stops, stop all playing replays and restore to play (idle) state
watch(globalStart, (val) => {
  if (val) return
  for (const id of Object.keys(dataBase.replays)) {
    const replay = getCeilInstanceAs<UdsReplay>(id)
    if (replay?.getIsPlaying()) {
      replay.setPlaying(false)
      replay.setProgress(0)
    }
  }
})

function group(type: string, icon: IconifyIcon, label = type, canAdd = false, parent?: Tree): Tree {
  const item: Tree = {
    key: (parent?.key ?? 'group') + ':' + type,
    type,
    icon,
    label: i18next.t('uds.network.tree.' + label),
    canAdd,
    children: []
  }
  parent?.children.push(item)
  return item
}

function appendLeaf(parent: Tree, id: string, label: string) {
  parent.children.push({
    key: 'item:' + id,
    id,
    type: parent.type,
    label,
    icon: parent.icon,
    children: []
  })
}

function populate<T extends { name: string }>(
  parent: Tree,
  entries: Record<string, T>,
  matches?: (item: T) => boolean
) {
  for (const [id, item] of Object.entries(entries)) {
    if (!matches || matches(item)) appendLeaf(parent, id, item.name)
  }
}

const tree = computed(() => {
  const protocols = ['can', 'lin', 'eth', 'someip', 'pwm', 'serial'].map((type) => {
    const root = group(
      type,
      type === 'someip' ? soaIcon : networkNode,
      type === 'eth' ? 'ethernet' : type
    )
    const devices = group('device', deviceIcon, 'devices', false, root)
    for (const [id, device] of Object.entries(dataBase.devices)) {
      if (device.type === type) appendLeaf(devices, id, getDeviceName(device))
    }
    if (type !== 'eth' && type !== 'serial') {
      const interactive = group('interactive', interIcon, 'interactive', true, root)
      populate(interactive, dataBase.ia, (item) => item.type === type)
    }
    if (type === 'can' || type === 'eth') {
      const xcp = group('xcp', xcpIcon, 'xcp', true, root)
      populate(xcp, dataBase.xcp ?? {}, (item) => (item.transport === 'can') === (type === 'can'))
    }
    return root
  })
  const nodes = group('node', nodeIcon, 'node', true)
  const logs = group('log', fileIcon, 'loggers', true)
  const replays = group('replay', replayIcon, 'replays', true)
  populate(nodes, dataBase.nodes)
  populate(logs, dataBase.logs)
  populate(replays, dataBase.replays)
  return [...protocols, nodes, logs, replays]
})
const rows = computed(() => visibleRows(tree.value, query.value, collapsed.value))
function activate(item: Tree) {
  hideContextMenu()
  if (!item.id) {
    const set = collapsed.value
    if (!set.delete(item.key)) set.add(item.key)
    return
  }
  const cell = udsView.ceilMap.get(item.id)
  if (!cell) return
  udsView.selectedElement = item.id
  viewport.value?.reveal(cell.rect.getBBox(), toolbar.value)
}
function selectFirst(event: KeyboardEvent) {
  if (event.isComposing || !query.value.trim()) return
  const row = rows.value.find(({ item }) => item.id)
  if (row) {
    if (row.item.id === udsView.selectedElement) revealSelection()
    activate(row.item)
  }
}
function editElement(id: string) {
  const cell = udsView.ceilMap.get(id)
  if (cell) cell.events.emit('edit', cell)
}

function revealSelection() {
  const id = udsView.selectedElement
  if (!id || sidebarHidden.value) return
  const path = findPath(tree.value, id)
  if (!path) return
  if (!path.some((item) => matchesQuery(item, query.value.trim().toLowerCase()))) query.value = ''
  for (const item of path) collapsed.value.delete(item.key)
  nextTick(() =>
    treeList.value
      ?.querySelector('.selected')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  )
}

const udsView = inject('udsView') as UDSView
const props = defineProps<{
  height: number
  width: number
}>()
const h = toRef(props, 'height')
const w = toRef(props, 'width')

const viewport = shallowRef<ReturnType<typeof createViewport>>()
const zoom = computed(() => viewport.value?.zoom.value ?? 1)
let paper: joint.dia.Paper

// Clipboard for copy/paste functionality
const clipboard = ref<{
  type: 'node' | 'interactive' | 'log' | 'replay' | 'device' | 'xcp' | null
  data: NodeItem | Inter | LogItem | ReplayItem | UdsDevice | XcpConnectionConfig | null
}>({ type: null, data: null })

const xcpOpen = ref(new Set<string>())
let unsubXcpStatus: (() => void) | undefined
let isUnmounted = false
const trackedDeviceMeta = new Map<string, { type: string; name: string }>()

// Context menu state
const contextMenu = ref<{
  visible: boolean
  x: number
  y: number
  targetId: string
  targetType: string
  canDelete: boolean
}>({ visible: false, x: 0, y: 0, targetId: '', targetType: '', canDelete: false })

watch(() => udsView.selectedElement, revealSelection)
watch(sidebarHidden, revealSelection)
const project = useProjectStore()

watch([w, h, leftWidth], () => {
  paper?.setDimensions(w.value - leftWidth.value - 5, h.value - 5)
})

const loading = ref(true)

// Handle keyboard events for copy/paste
function handleKeyboardEvent(event: KeyboardEvent) {
  if (
    event.target instanceof HTMLElement &&
    (event.target.isContentEditable || event.target.closest('input,textarea,select'))
  )
    return
  // Ctrl+C or Cmd+C for copy
  if ((event.ctrlKey || event.metaKey) && event.key === 'c') {
    copySelectedNode()
  }
  // Ctrl+V or Cmd+V for paste
  if ((event.ctrlKey || event.metaKey) && event.key === 'v') {
    pasteNode()
  }
}

// Copy the selected node to clipboard
function copySelectedNode() {
  const selectedId = udsView.selectedElement
  if (!selectedId) return

  // Check if it's a node type that can be copied
  if (dataBase.nodes[selectedId]) {
    clipboard.value = {
      type: 'node',
      data: cloneDeep(dataBase.nodes[selectedId])
    }
  } else if (dataBase.ia[selectedId]) {
    clipboard.value = {
      type: 'interactive',
      data: cloneDeep(dataBase.ia[selectedId])
    }
  } else if (dataBase.logs[selectedId]) {
    clipboard.value = {
      type: 'log',
      data: cloneDeep(dataBase.logs[selectedId])
    }
  } else if (dataBase.replays[selectedId]) {
    clipboard.value = {
      type: 'replay',
      data: cloneDeep(dataBase.replays[selectedId])
    }
  } else if (dataBase.devices[selectedId]) {
    clipboard.value = {
      type: 'device',
      data: cloneDeep(dataBase.devices[selectedId])
    }
  } else if (dataBase.xcp?.[selectedId]) {
    clipboard.value = {
      type: 'xcp',
      data: cloneDeep(dataBase.xcp[selectedId])
    }
  }
}

// Helper function to get device name
function getDeviceName(device: UdsDevice): string {
  if (device.canDevice) return device.canDevice.name
  if (device.ethDevice) return device.ethDevice.name
  if (device.linDevice) return device.linDevice.name
  if (device.pwmDevice) return device.pwmDevice.name
  if (device.serialDevice) return device.serialDevice.name
  if (device.someipDevice) return device.someipDevice.name
  return 'Device'
}

// Generate unique name with incremental suffix
// If original name ends with _<number>, increment the number
// Otherwise, add _1 suffix
// Continue incrementing if name already exists in the collection
function generateUniqueName(originalName: string, existingNames: string[]): string {
  // Match pattern: name_<number> at the end
  const match = originalName.match(/^(.+)_(\d+)$/)
  let baseName: string
  let startNum: number

  if (match) {
    baseName = match[1]
    startNum = parseInt(match[2], 10) + 1
  } else {
    baseName = originalName
    startNum = 1
  }

  // Find a unique name by incrementing the number
  let newName = `${baseName}_${startNum}`
  while (existingNames.includes(newName)) {
    startNum++
    newName = `${baseName}_${startNum}`
  }

  return newName
}

// Get existing names from a record collection
function getExistingNames<T extends { name: string }>(collection: Record<string, T>): string[] {
  return Object.values(collection).map((item) => item.name)
}

// Paste node from clipboard
function pasteNode() {
  if (!clipboard.value.type || !clipboard.value.data) return

  const id = v4()
  const copiedData = clipboard.value.data

  if (clipboard.value.type === 'node') {
    const nodeData = copiedData as NodeItem
    const existingNames = getExistingNames(dataBase.nodes)
    const newName = generateUniqueName(nodeData.name, existingNames)
    dataBase.nodes[id] = {
      ...cloneDeep(nodeData),
      id: id,
      name: newName,
      channel: [] // Clear channel connections, user needs to reconnect
    }
    udsView.addNode(id, dataBase.nodes[id])
    udsView.changeName(id, newName)
  } else if (clipboard.value.type === 'interactive') {
    const iaData = copiedData as Inter
    const existingNames = getExistingNames(dataBase.ia)
    const newName = generateUniqueName(iaData.name, existingNames)
    dataBase.ia[id] = {
      ...cloneDeep(iaData),
      id: id,
      name: newName,
      devices: [] // Clear device connections
    }
    udsView.addIg(id, dataBase.ia[id])
    udsView.changeName(id, newName)
  } else if (clipboard.value.type === 'log') {
    const logData = copiedData as LogItem
    const existingNames = getExistingNames(dataBase.logs)
    const newName = generateUniqueName(logData.name, existingNames)
    dataBase.logs[id] = {
      ...cloneDeep(logData),
      id: id,
      name: newName,
      channel: [] // Clear channel connections
    }
    udsView.addLog(id, dataBase.logs[id])
    udsView.changeName(id, newName)
  } else if (clipboard.value.type === 'replay') {
    const replayData = copiedData as ReplayItem
    const existingNames = getExistingNames(dataBase.replays)
    const newName = generateUniqueName(replayData.name, existingNames)
    dataBase.replays[id] = {
      ...cloneDeep(replayData),
      id: id,
      name: newName,
      mode: 'offline',
      channel: [] // Clear channel connections
    }
    udsView.addReplay(id, dataBase.replays[id])
    udsView.changeName(id, newName)
  } else if (clipboard.value.type === 'device') {
    const deviceData = copiedData as UdsDevice
    const newDevice = cloneDeep(deviceData)
    const existingNames = Object.values(dataBase.devices).map((d) => getDeviceName(d))
    const originalName = getDeviceName(newDevice)
    const newName = generateUniqueName(originalName, existingNames)
    // Update name and clear handle for the copied device
    if (newDevice.canDevice) {
      newDevice.canDevice.name = newName
      newDevice.canDevice.id = id
      newDevice.canDevice.handle = '' // Clear device handle, user needs to reselect
    } else if (newDevice.ethDevice) {
      newDevice.ethDevice.name = newName
      newDevice.ethDevice.id = id
      newDevice.ethDevice.device.handle = '' // Clear device handle
    } else if (newDevice.linDevice) {
      newDevice.linDevice.name = newName
      newDevice.linDevice.id = id
      newDevice.linDevice.device.handle = '' // Clear device handle
    } else if (newDevice.pwmDevice) {
      newDevice.pwmDevice.name = newName
      newDevice.pwmDevice.id = id
      newDevice.pwmDevice.device.handle = '' // Clear device handle
    } else if (newDevice.serialDevice) {
      newDevice.serialDevice.name = newName
      newDevice.serialDevice.id = id
      newDevice.serialDevice.device.handle = '' // Clear device handle
    } else if (newDevice.someipDevice) {
      newDevice.someipDevice.name = newName
      newDevice.someipDevice.id = id
      // someip uses different connection fields
    }
    dataBase.devices[id] = newDevice
    udsView.addDevice(id, dataBase.devices[id])
    udsView.changeName(id, newName)
  } else if (clipboard.value.type === 'xcp') {
    const xcpData = copiedData as XcpConnectionConfig
    if (!dataBase.xcp) dataBase.xcp = {}
    const existingNames = getExistingNames(dataBase.xcp)
    const newName = generateUniqueName(xcpData.name, existingNames)
    dataBase.xcp[id] = defaultXcpConnection({
      ...cloneDeep(xcpData),
      id,
      name: newName
    })
    udsView.addXcp(id, dataBase.xcp[id])
    udsView.changeName(id, newName)
    const deviceId = xcpLinkedDeviceId(dataBase.xcp[id], dataBase.devices)
    if (deviceId) udsView.addLink(id, deviceId)
  }

  fitPaper()
}

// Hide context menu
function hideContextMenu() {
  contextMenu.value.visible = false
}

// Handle context menu event on graph
function handleGraphContextMenu(event: MouseEvent) {
  if (!paper) return

  // Find the element at the click position
  const localPoint = paper.clientToLocalPoint({ x: event.clientX, y: event.clientY })
  const elementViews = paper.findViewsFromPoint(localPoint)
  if (elementViews && elementViews.length > 0) {
    const elementView = elementViews[0]
    if (elementView && elementView.model) {
      const id = elementView.model.id as string
      const ceil = udsView.ceilMap.get(id)
      if (ceil) {
        udsView.selectedElement = id
        const targetType = ceil.data.type
        const container = document.getElementById('networkMain')
        if (container) {
          const containerRect = container.getBoundingClientRect()
          showContextMenu(
            event.clientX - containerRect.left,
            event.clientY - containerRect.top,
            id,
            targetType
          )
        }
      }
    }
  }
}

// Show context menu at position
function showContextMenu(x: number, y: number, targetId: string, targetType: string) {
  // Check if the element can be deleted
  let canDelete = true
  if (targetType === 'device' || targetType === 'soa') {
    // Devices cannot be deleted from context menu (they are managed elsewhere)
    canDelete = false
  } else if (targetType === 'node' && dataBase.nodes[targetId]?.isTest) {
    // Test nodes cannot be deleted
    canDelete = false
  }

  contextMenu.value = {
    visible: true,
    x,
    y,
    targetId,
    targetType,
    canDelete
  }
}

// Handle context menu edit action
function handleContextEdit() {
  const targetId = contextMenu.value.targetId
  const targetType = contextMenu.value.targetType
  hideContextMenu()

  // Trigger edit based on type
  const ceil = udsView.ceilMap.get(targetId)
  if (ceil) {
    ceil.events.emit('edit', ceil)
  }
}

// Handle context menu copy action
function handleContextCopy() {
  const targetId = contextMenu.value.targetId
  hideContextMenu()

  // Copy to clipboard
  udsView.selectedElement = targetId
  copySelectedNode()
}

// Handle context menu delete action
function handleContextDelete() {
  hideContextMenu()
  if (contextMenu.value.canDelete) confirmRemove(contextMenu.value.targetId)
}

function confirmRemove(targetId: string) {
  const cell = udsView.ceilMap.get(targetId)
  if (!cell || !cell.events.listenerCount('remove') || dataBase.nodes[targetId]?.isTest) return

  // Confirm deletion
  ElMessageBox.confirm(
    i18next.t('uds.network.dialogs.deleteNodeMessage'),
    i18next.t('uds.network.dialogs.warning'),
    {
      confirmButtonText: i18next.t('uds.network.dialogs.ok'),
      cancelButtonText: i18next.t('uds.network.dialogs.cancel'),
      type: 'warning',
      buttonSize: 'small',
      appendTo: '#networkMain',
      closeOnClickModal: false,
      closeOnPressEscape: false
    }
  )
    .then(() => {
      if (udsView.ceilMap.get(targetId) === cell) cell.events.emit('remove', cell)
    })
    .catch(() => {
      // Cancelled
    })
}

interface RelayStop {
  key: 'replayStop'
  values: {
    message: {
      replayId: string
      data: {
        reason?: string
      }
    }
  }[]
}
interface RelayProgress {
  key: 'replayProgress'
  values: {
    message: {
      replayId: string
      data: {
        percent: number
      }
    }
  }[]
}
function replayCallback(val: RelayStop | RelayProgress) {
  if (val.key === 'replayStop') {
    const replay = getCeilInstanceAs<UdsReplay>(val.values[0].message.replayId)

    if (replay) {
      replay.setPlaying(false)
    }
  } else if (val.key === 'replayProgress') {
    const last = val.values[val.values.length - 1]
    const replay = getCeilInstanceAs<UdsReplay>(last.message.replayId)
    if (replay) {
      replay.setProgress(last.message.data.percent)
    }
  }
}
function onXcpStatus(_event: unknown, rows: XcpConnectionStatus[]) {
  applyXcpOpen(rows)
}

onMounted(() => {
  loading.value = true
  window.logBus.on('replayStop', replayCallback)
  window.logBus.on('replayProgress', replayCallback)
  unsubXcpStatus = window.electron.ipcRenderer.on('xcp-connection-status', onXcpStatus)
  window.electron.ipcRenderer
    .invoke('ipc-xcp-get-status')
    .then((rows: XcpConnectionStatus[]) => {
      if (!isUnmounted) applyXcpOpen(rows ?? [])
    })
    .catch(() => undefined)
  window.jQuery('#networkShift').resizable({
    handles: 'e',
    containment: '#networkMain',
    // resize from all edges and corners
    resize: (e, ui) => {
      sidebarWidth.value = ui.size.width
    },
    maxWidth: 400,
    minWidth: 200
  })

  paper = new joint.dia.Paper({
    el: document.getElementById('networkGraph'),
    model: udsView.graph,
    width: w.value - leftWidth.value - 5,
    height: h.value - 5,
    gridSize: 10,
    drawGrid: true,
    background: {
      color: 'var(--el-color-info-light-9)'
    },
    interactive: {
      elementMove: true,
      linkMove: false
    },
    snapLabels: true,
    defaultLink: () => new joint.shapes.standard.Link(),
    linkPinning: true
  })

  viewport.value = createViewport(paper, hideContextMenu)
  udsView.setPaper(paper, project.project.networkLayout)
  paper.on('network:toggle', (_view, event) => event.stopPropagation())
  paper.on('network:remove', (view, event) => {
    event.stopPropagation()
    if (event.button === 0) confirmRemove(String(view.model.id))
  })
  paper.el.addEventListener('click', toggleCard)
  paper.el.addEventListener('keydown', toggleCard)
  paper.on('element:pointerup', () => {
    if (!moved) return
    moved = false
    saveLayout()
  })
  udsView.graph.on('change:position', trackMove)

  paper.el.addEventListener(
    'pointerdown',
    (event) => {
      if (event.button === 0 && !(event.target as Element).closest('[model-id]')) {
        udsView.selectedElement = undefined
      }
    },
    true
  )

  // Keyboard events for copy/paste
  document.addEventListener('keydown', handleKeyboardEvent)

  // Element selection for copy
  paper.on('element:pointerdown', function (elementView) {
    const model = elementView.model
    const id = model.id as string
    const ceil = udsView.ceilMap.get(id)
    if (ceil) {
      if (udsView.selectedElement === id) revealSelection()
      else udsView.selectedElement = id
    }
  })

  paper.on('element:pointerdblclick', function (elementView, event) {
    if (!event.target.closest('[event]')) editElement(elementView.model.id as string)
  })

  nextTick(() => {
    if (project.project.wins['network'].hide) {
      const q = watch(
        () => project.project.wins['network']?.hide,
        (v) => {
          if (v) {
            //hide
          } else {
            nextTick(() => {
              buildView()
              initDone.value = true
              loading.value = false
            })
          }
          q()
        }
      )
    } else {
      buildView()
      initDone.value = true
      loading.value = false
    }
  })
})
const layout = inject('layout') as Layout

watchEffect(() => {
  if (initDone.value) {
    //device dynamic update
    for (const el of udsView.ceilMap.values()) {
      if (el instanceof UdsNode) {
        if (dataBase.nodes[el.getId()] == undefined) {
          udsView.removeElement(el.getId())
        }
      } else if (el instanceof udsHardware) {
        if (dataBase.devices[el.getId()] == undefined) {
          udsView.removeElement(el.getId())
          //remove device in ia
          for (const key of Object.keys(dataBase.ia)) {
            const item = dataBase.ia[key]
            const index = item.devices.indexOf(el.getId())
            if (index != -1) {
              item.devices.splice(index, 1)
            }
          }
          //remove device in node
          for (const key of Object.keys(dataBase.nodes)) {
            const item = dataBase.nodes[key]
            const index = item.channel.indexOf(el.getId())
            if (index != -1) {
              item.channel.splice(index, 1)
            }
          }
          //clear device reference in xcp
          const deletedMeta = trackedDeviceMeta.get(el.getId())
          trackedDeviceMeta.delete(el.getId())
          if (deletedMeta && dataBase.xcp) {
            for (const cfg of Object.values(dataBase.xcp)) {
              const matchesType =
                (deletedMeta.type === 'can' && cfg.transport === 'can') ||
                (deletedMeta.type === 'eth' && cfg.transport !== 'can')
              if (matchesType && cfg.device === deletedMeta.name) {
                cfg.device = ''
              }
            }
          }
        }
      }
    }
    for (const key of Object.keys(dataBase.devices)) {
      udsView.addDevice(key, dataBase.devices[key]).setInfo(deviceInfo(dataBase.devices[key]))
      if (dataBase.devices[key].type == 'can' && dataBase.devices[key].canDevice) {
        const newName = dataBase.devices[key].canDevice.name
        updateXcpDeviceOnRename(key, 'can', newName)
        udsView.changeName(key, newName)
      } else if (dataBase.devices[key].type == 'eth' && dataBase.devices[key].ethDevice) {
        const newName = dataBase.devices[key].ethDevice.name
        updateXcpDeviceOnRename(key, 'eth', newName)
        udsView.changeName(key, newName)
      } else if (dataBase.devices[key].type == 'lin' && dataBase.devices[key].linDevice) {
        udsView.changeName(key, dataBase.devices[key].linDevice.name)
      } else if (dataBase.devices[key].type == 'someip' && dataBase.devices[key].someipDevice) {
        udsView.changeName(key, dataBase.devices[key].someipDevice.name)
      } else if (dataBase.devices[key].type == 'pwm' && dataBase.devices[key].pwmDevice) {
        udsView.changeName(key, dataBase.devices[key].pwmDevice.name)
      } else if (dataBase.devices[key].type == 'serial' && dataBase.devices[key].serialDevice) {
        udsView.changeName(key, dataBase.devices[key].serialDevice.name)
      }
    }
    for (const [key, node] of Object.entries(dataBase.nodes)) {
      const cell = udsView.addNode(key, node)
      cell.changeName(node.name)
      cell.setInfo({ ...nodeInfo(node), locked: globalStart.value })
      if (node.isTest) {
        cell.setActive(
          runtime.testStates.isRunning[key] ? i18next.t('uds.network.card.running') : ''
        )
      }
    }
    //check link
    for (const from of Object.keys(dataBase.ia)) {
      for (const to of Object.keys(dataBase.devices)) {
        if (dataBase.ia[from].devices.indexOf(to) == -1) {
          udsView.removeLink(from, to)
        }
      }
    }
    //add new link
    for (const key of Object.keys(dataBase.ia)) {
      udsView.ceilMap.get(key)?.setInfo(interactiveInfo(dataBase.ia[key]))
      for (const to of dataBase.ia[key].devices) {
        if (dataBase.devices[to]) {
          udsView.addLink(key, to)
        }
      }
    }
    //check link
    for (const from of Object.keys(dataBase.nodes)) {
      for (const to of Object.keys(dataBase.devices)) {
        if (dataBase.nodes[from].channel.indexOf(to) == -1) {
          udsView.removeLink(from, to)
        }
      }
    }
    //add new link
    for (const key of Object.keys(dataBase.nodes)) {
      for (const to of dataBase.nodes[key].channel) {
        if (dataBase.devices[to]) {
          udsView.addLink(key, to)
        }
      }
    }
    syncXcp()
    //check log
    for (const from of Object.keys(dataBase.logs)) {
      for (const to of Object.keys(dataBase.devices)) {
        if (!dataBase.logs[from].channel?.includes(to)) {
          udsView.removeLink(to, from)
        }
      }
    }
    //add new link
    for (const key of Object.keys(dataBase.logs)) {
      const log = dataBase.logs[key]
      const info = logInfo(log)
      info.locked = globalStart.value
      if (!resolveLogSelection(log, dataBase.devices).channels.length)
        info.issue = i18next.t('uds.network.card.noChannel')
      udsView.ceilMap.get(key)?.setInfo(info)
      for (const to of log.channel ?? []) {
        if (dataBase.devices[to]) {
          udsView.addLink(to, key)
        }
      }
    }
    //check replay - remove deleted replays
    for (const el of udsView.ceilMap.values()) {
      if (el instanceof UdsReplay) {
        if (dataBase.replays[el.getId()] == undefined) {
          udsView.removeElement(el.getId())
        }
      }
    }
    //add new replays
    for (const key of Object.keys(dataBase.replays)) {
      const replay = dataBase.replays[key]
      const info = replayInfo(replay)
      info.locked = globalStart.value
      if (!replay.filePath) info.issue = i18next.t('uds.network.card.noFile')
      udsView.addReplay(key, replay).setInfo(info)
    }
    //check replay links
    for (const from of Object.keys(dataBase.replays)) {
      for (const to of Object.keys(dataBase.devices)) {
        if (dataBase.replays[from].channel.indexOf(to) == -1) {
          udsView.removeLink(from, to)
        }
      }
    }
    //add new replay links
    for (const key of Object.keys(dataBase.replays)) {
      for (const to of dataBase.replays[key].channel) {
        if (dataBase.devices[to]) {
          udsView.addLink(key, to)
        }
      }
    }
  }
})

function updateXcpDeviceOnRename(id: string, type: 'can' | 'eth', newName: string) {
  const prev = trackedDeviceMeta.get(id)
  if (prev && prev.type === type && prev.name && prev.name !== newName && dataBase.xcp) {
    for (const cfg of Object.values(dataBase.xcp)) {
      const matchesType =
        (type === 'can' && cfg.transport === 'can') || (type === 'eth' && cfg.transport !== 'can')
      if (matchesType && cfg.device === prev.name) {
        cfg.device = newName
      }
    }
  }
  trackedDeviceMeta.set(id, { type, name: newName })
}

function refreshXcpOpen() {
  for (const key of Object.keys(dataBase.xcp ?? {})) {
    const cell = udsView.ceilMap.get(key)
    if (cell instanceof XcpNode) cell.setOpen(xcpOpen.value.has(key))
  }
}

function applyXcpOpen(rows: XcpConnectionStatus[]) {
  xcpOpen.value = new Set(rows.filter((row) => row.open).map((row) => row.id))
}

watch([xcpOpen, () => Object.keys(dataBase.xcp ?? {}).join('|'), initDone], () => {
  if (!initDone.value) return
  refreshXcpOpen()
})

function syncXcp() {
  const xcp = dataBase.xcp ?? {}
  for (const el of [...udsView.ceilMap.values()]) {
    if (el instanceof XcpNode && xcp[el.getId()] == undefined) {
      for (const to of Object.keys(dataBase.devices)) udsView.removeLink(el.getId(), to)
      el.destroy()
      udsView.ceilMap.delete(el.getId())
    }
  }
  for (const key of Object.keys(xcp)) {
    const cfg = xcp[key]
    udsView.addXcp(key, cfg)
    udsView.changeName(key, cfg.name)
    const deviceId = xcpLinkedDeviceId(cfg, dataBase.devices)
    const info = xcpInfo(cfg)
    if (cfg.transport === 'can' && !deviceId) info.issue = i18next.t('uds.network.card.noDevice')
    udsView.ceilMap.get(key)?.setInfo(info)
    for (const to of Object.keys(dataBase.devices)) {
      if (to !== deviceId) udsView.removeLink(key, to)
    }
    if (deviceId && dataBase.devices[deviceId]) udsView.addLink(key, deviceId)
  }
}

function buildView() {
  trackedDeviceMeta.clear()
  for (const key of Object.keys(dataBase.devices)) {
    udsView.addDevice(key, dataBase.devices[key])
    const dev = dataBase.devices[key]
    if (dev.type === 'can' && dev.canDevice?.name) {
      trackedDeviceMeta.set(key, { type: 'can', name: dev.canDevice.name })
    } else if (dev.type === 'eth' && dev.ethDevice?.name) {
      trackedDeviceMeta.set(key, { type: 'eth', name: dev.ethDevice.name })
    }
  }
  for (const key of Object.keys(dataBase.ia)) {
    udsView.addIg(key, dataBase.ia[key])
    //check devices if device is not in the list remove it
    const ff = dataBase.ia[key].devices.filter((v) => {
      return dataBase.devices[v] != undefined
    })
    if (ff.length != dataBase.ia[key].devices.length) {
      dataBase.ia[key].devices = ff
    }

    for (const to of dataBase.ia[key].devices) {
      udsView.addLink(key, to)
    }
  }
  //add node
  for (const key of Object.keys(dataBase.nodes)) {
    udsView.addNode(key, dataBase.nodes[key])
    //check devices if device is not in the list remove it
    const ff = dataBase.nodes[key].channel.filter((v) => {
      return dataBase.devices[v] != undefined
    })
    if (ff.length != dataBase.nodes[key].channel.length) {
      dataBase.nodes[key].channel = ff
    }

    for (const to of dataBase.nodes[key].channel) {
      udsView.addLink(key, to)
    }
  }
  syncXcp()
  //add log
  for (const key of Object.keys(dataBase.logs)) {
    udsView.addLog(key, dataBase.logs[key])
    // Keep stale assignments visible for validation and explicit removal in the editor.
    for (const to of dataBase.logs[key].channel ?? []) {
      if (dataBase.devices[to]) udsView.addLink(to, key)
    }
  }
  //add replay
  for (const key of Object.keys(dataBase.replays)) {
    udsView.addReplay(key, dataBase.replays[key])
    //check devices if device is not in the list remove it
    const ff = dataBase.replays[key].channel.filter((v) => {
      return dataBase.devices[v] != undefined
    })
    if (ff.length != dataBase.replays[key].channel.length) {
      dataBase.replays[key].channel = ff
    }
    for (const to of dataBase.replays[key].channel) {
      udsView.addLink(key, to)
    }
    window.electron.ipcRenderer.invoke('ipc-replay-get-state', key).then((val: any) => {
      const replay = getCeilInstanceAs<UdsReplay>(key)
      if (replay) {
        if (val === 'running') {
          replay.setPlaying(true)
        } else {
          replay.setPlaying(false)
        }
      }
    })
  }
  udsView.finishLoad()
  fitPaper()
}

function addNode(type: string, parent?: Tree) {
  // layout.addWin(type, v4())

  if (type == 'interactive') {
    const id = v4()
    if (parent?.type == 'can') {
      const devices: string[] = []
      // for (const key of Object.keys(dataBase.devices)) {
      //   const item = dataBase.devices[key]
      //   if (item.type == 'can' && item.canDevice) {
      //     devices.push(key)
      //   }
      // }

      dataBase.ia[id] = {
        name: i18next.t('uds.network.names.iaTemplate', { label: parent?.label }),
        type: 'can',
        id: id,
        devices: devices, // Add an empty array for devices,
        action: []
      }
      udsView.addIg(id, dataBase.ia[id])
      // add link
      for (const key of devices) {
        udsView.addLink(id, key)
      }
    } else if (parent?.type == 'lin') {
      const devices: string[] = []
      // for (const key of Object.keys(dataBase.devices)) {
      //   const item = dataBase.devices[key]
      //   if (item.type == 'lin' && item.linDevice) {
      //     devices.push(key)
      //   }
      // }
      //lin only one device

      dataBase.ia[id] = {
        name: i18next.t('uds.network.names.iaTemplate', { label: parent?.label }),
        type: 'lin',
        id: id,
        devices: devices, // Add an empty array for devices,
        action: []
      }
      udsView.addIg(id, dataBase.ia[id])
      // add link
      for (const key of devices) {
        udsView.addLink(id, key)
      }
    } else if (parent?.type == 'pwm') {
      const devices: string[] = []
      // for (const key of Object.keys(dataBase.devices)) {
      //   const item = dataBase.devices[key]
      //   if (item.type == 'pwm' && item.pwmDevice) {
      //     devices.push(key)
      //   }
      // }
      dataBase.ia[id] = {
        name: i18next.t('uds.network.names.iaTemplate', { label: parent?.label }),
        type: 'pwm',
        id: id,
        devices: devices, // Add an empty array for devices,
        action: []
      }
      udsView.addIg(id, dataBase.ia[id])
      // add link
      for (const key of devices) {
        udsView.addLink(id, key)
      }
    } else if (parent?.type == 'someip') {
      const devices: string[] = []
      dataBase.ia[id] = {
        name: i18next.t('uds.network.names.iaTemplate', { label: parent?.label }),
        type: 'someip',
        id: id,
        devices: devices, // Add an empty array for devices,
        action: []
      }
      udsView.addIg(id, dataBase.ia[id])
      // add link
      for (const key of devices) {
        udsView.addLink(id, key)
      }
    }
  } else if (type == 'xcp') {
    const id = v4()
    const transport = parent?.type === 'eth' ? 'udp' : 'can'
    if (!dataBase.xcp) dataBase.xcp = {}
    let index = 0
    let name = `XCP_${transport}_${index}`
    while (Object.values(dataBase.xcp).some((item) => item.name === name)) {
      index += 1
      name = `XCP_${transport}_${index}`
    }
    let device = ''
    if (transport === 'can') {
      const cans = Object.values(dataBase.devices).filter(
        (item) => item.type === 'can' && item.canDevice?.name
      )
      if (cans.length === 1 && cans[0].canDevice) device = cans[0].canDevice.name
    } else {
      const eths = Object.values(dataBase.devices).filter(
        (item) => item.type === 'eth' && item.ethDevice?.name
      )
      if (eths.length === 1 && eths[0].ethDevice) device = eths[0].ethDevice.name
    }
    dataBase.xcp[id] = defaultXcpConnection({ id, name, transport, device })
    udsView.addXcp(id, dataBase.xcp[id])
    const deviceId = xcpLinkedDeviceId(dataBase.xcp[id], dataBase.devices)
    if (deviceId) udsView.addLink(id, deviceId)
    layout.addWin('xcp', 'xcp', { params: { 'edit-index': id } })
  } else if (type == 'node') {
    const id = v4()
    {
      const devices: string[] = []
      // for (const key of Object.keys(dataBase.devices)) {
      //   const item = dataBase.devices[key]
      //   if (item.type == 'can' && item.canDevice) {
      //     devices.push(key)
      //   }
      // }
      dataBase.nodes[id] = {
        name: i18next.t('uds.network.names.nodeTemplate', {
          count: Object.keys(dataBase.nodes).length + 1
        }),

        id: id,
        channel: devices // Add an empty array for devices,
      }
      udsView.addNode(id, dataBase.nodes[id])
      // add link
      for (const key of devices) {
        udsView.addLink(id, key)
      }
    }
  } else if (type == 'log') {
    const id = v4()
    const devices: string[] = []
    dataBase.logs[id] = {
      name: i18next.t('uds.network.names.loggerTemplate', {
        count: Object.keys(dataBase.logs).length + 1
      }),
      id: id,
      type: 'file',
      format: 'asc',
      path: '{LocalTime}.asc',
      channel: [],
      method: []
    }
    udsView.addLog(id, dataBase.logs[id])
    // add link
    for (const key of devices) {
      udsView.addLink(id, key)
    }
  } else if (type == 'replay') {
    const id = v4()
    const devices: string[] = []
    dataBase.replays[id] = {
      name: i18next.t('uds.network.names.replayTemplate', {
        count: Object.keys(dataBase.replays).length + 1
      }),
      id: id,
      filePath: '',
      format: 'asc',
      channel: [],
      channelMap: [],
      mode: 'offline',
      speedFactor: 1,
      repeatCount: 1
    }
    udsView.addReplay(id, dataBase.replays[id])
    // add link
    for (const key of devices) {
      udsView.addLink(key, id)
    }
  }
  //fit
  fitPaper()
}

function toggleCard(event: MouseEvent | KeyboardEvent) {
  const toggle = (event.target as Element).closest('[event="network:toggle"]')
  if (!toggle) return
  if (event instanceof KeyboardEvent) {
    if (event.key !== ' ' && event.key !== 'Enter') return
    event.preventDefault()
    event.stopPropagation()
    if (event.repeat) return
  } else if (event.detail > 1) return
  if (globalStart.value) return
  const id = toggle.closest('[model-id]')?.getAttribute('model-id')
  if (!id) return
  const item = dataBase.nodes[id] ?? dataBase.logs[id] ?? dataBase.replays[id]
  if (!item || dataBase.nodes[id]?.isTest) return
  item.disabled = !item.disabled
}

const previousLayout = shallowRef<NetworkLayout>()
let moved = false

function trackMove(_cell: joint.dia.Element, _pos: joint.g.Point, options: { ui?: boolean }) {
  if (options.ui) moved = true
}

function saveLayout() {
  project.project.networkLayout = udsView.snapshot()
  project.projectDirty = true
}

function arrangeNetwork() {
  if (!udsView.ceilMap.size) return
  const before = udsView.snapshot()
  udsView.arrange()
  if (isEqual(before, udsView.snapshot())) {
    fitPaper()
    return
  }
  previousLayout.value = before
  saveLayout()
  fitPaper()
}

function restoreLayout() {
  if (!previousLayout.value) return
  udsView.applyLayout(previousLayout.value)
  previousLayout.value = undefined
  saveLayout()
  fitPaper()
}

function fitPaper() {
  nextTick(() => {
    if (!isUnmounted) viewport.value?.fit()
  })
}

onUnmounted(() => {
  isUnmounted = true
  paper.el.removeEventListener('click', toggleCard)
  paper.el.removeEventListener('keydown', toggleCard)
  udsView.graph.off('change:position', trackMove)
  udsView.clear()
  viewport.value?.dispose()
  paper.remove()
  window.logBus.off('replayStop', replayCallback)
  window.logBus.off('replayProgress', replayCallback)
  unsubXcpStatus?.()
  unsubXcpStatus = undefined
  document.removeEventListener('keydown', handleKeyboardEvent)
})
</script>
<style>
.tree-popover {
  --el-popover-padding: 0px !important;
  min-width: 75px !important;
  width: 75px !important;
}
</style>
<style src="./shapes/networkCard.css"></style>
<style scoped>
.tree-item {
  padding: 2px;
  padding-left: 6px;
  margin: 2px;
  border-radius: 2px;
  font-size: 12px;
}

.tree-item:hover {
  background-color: var(--el-color-info-light-8);
  cursor: pointer;
}

.config {
  max-height: 500px;
  overflow-y: auto;
}

.my-header {
  margin-top: 10px;
  display: flex;
  align-items: center;
  /* 垂直居中对齐 */
}

.my-header svg {
  margin-right: 10px;
  /* 在Icon和h4之间增加一些间距 */
}

.vm {
  display: flex;
  align-items: center;
  /* 垂直居中对齐 */
}

.my-header h4 {
  margin: 0;
  /* 移除h4的默认外边距 */
}

.left {
  position: absolute;
  top: 0px;
  left: 0px;
  width: v-bind(leftWidth + 'px');
  z-index: 1;
}

.shift {
  position: absolute;
  top: 0px;
  left: 0px;
  width: v-bind(leftWidth + 1 +'px');
  height: v-bind(h + 'px');
  z-index: 0;
  border-right: solid 1px var(--el-border-color);
}

.shift:hover {
  border-right: solid 4px var(--el-color-primary);
}

.shift:active {
  border-right: solid 4px var(--el-color-primary);
}

.tree-search,
.tree-row,
.tree-node {
  display: flex;
  align-items: center;
}
.tree-search {
  height: 40px;
  gap: 4px;
  padding: 0 6px 0 10px;
}
.tree-search .el-button,
.open-panel {
  padding: 4px;
  font-size: 17px;
}
.open-panel {
  position: absolute;
  top: 10px;
  left: 10px;
  z-index: 2;
}
.tree-row {
  margin: 0 5px;
  border-radius: 4px;
  padding-right: 4px;
  color: var(--el-text-color-regular);
}
.tree-row:hover {
  background: var(--el-fill-color-light);
}
.tree-row.selected {
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
}
.tree-node {
  flex: 1;
  min-width: 0;
  height: 27px;
  gap: 5px;
  padding: 0 3px;
  border: none;
  background: none;
  color: inherit;
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.tree-node[aria-pressed] {
  padding-left: 23px;
}
.tree-node svg {
  flex: none;
  font-size: 15px;
}
.tree-node span {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.chevron {
  color: var(--el-text-color-secondary);
}
.chevron.expanded {
  transform: rotate(90deg);
}
.tree-empty {
  text-align: center;
  color: var(--el-text-color-secondary);
  font-size: 13px;
  padding: 16px 0;
}

.right {
  position: absolute;
  top: 2px;
  left: v-bind(leftWidth + 5 + 'px');
  width: v-bind(w - leftWidth -8 + 'px');
  height: v-bind(h-7 + 'px');
  z-index: 0;
}

.w {
  height: v-bind(h + 'px');
  width: v-bind(w + 'px');
  position: relative;
}

#networkGraph.pan-ready,
#networkGraph.pan-ready :deep(*) {
  cursor: grab !important;
}

#networkGraph.is-panning,
#networkGraph.is-panning :deep(*) {
  cursor: grabbing !important;
}

.viewport-tools {
  display: flex;
  align-items: center;
  position: absolute;
  right: 12px;
  bottom: 12px;
  z-index: 2;
  padding: 4px;
  background: var(--el-bg-color-overlay);
  border: 1px solid var(--el-border-color);
  border-radius: 8px;
  box-shadow: var(--el-box-shadow-lighter);
}

.viewport-tools .el-button {
  margin: 0;
  width: 28px;
  height: 28px;
  padding: 0;
  font-size: 18px;
}

.viewport-tools .zoom-value {
  width: 52px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.viewport-tools .el-divider {
  margin: 0 4px;
}

.isTop {
  font-weight: bold;
}

.context-menu {
  position: absolute;
  z-index: 100;
  background: var(--el-bg-color);
  border: 1px solid var(--el-border-color-light);
  border-radius: 4px;
  box-shadow: 0 2px 12px 0 rgba(0, 0, 0, 0.1);
  padding: 4px 0;
  min-width: 120px;
}

.context-menu-item {
  display: flex;
  align-items: center;
  padding: 8px 16px;
  cursor: pointer;
  font-size: 14px;
  color: var(--el-text-color-regular);
  transition: background-color 0.2s;
}

.context-menu-item:hover {
  background-color: var(--el-fill-color-light);
}

.context-menu-item.danger {
  color: var(--el-color-danger);
}

.context-menu-item.danger:hover {
  background-color: var(--el-color-danger-light-9);
}

.menu-icon {
  margin-right: 8px;
  font-size: 16px;
}
</style>
