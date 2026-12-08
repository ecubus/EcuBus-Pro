<template>
  <div class="a2l-viewer" :style="{ width: w + 'px', height: h + 'px' }">
    <div class="toolbar">
      <el-select
        v-model="selectedSource"
        size="small"
        style="width: 220px"
        :placeholder="i18next.t('uds.xcp.viewer.selectSource')"
        @change="onSourceChange"
      >
        <el-option
          v-for="src in sourceOptions"
          :key="src.value"
          :label="src.label"
          :value="src.value"
        />
      </el-select>

      <el-button size="small" @click="browseFile">
        {{ i18next.t('uds.xcp.viewer.openFile') }}
      </el-button>

      <el-select
        v-if="moduleOptions.length > 0"
        v-model="selectedModule"
        size="small"
        style="width: 150px"
        :placeholder="i18next.t('uds.xcp.viewer.module')"
        @change="onModuleChange"
      >
        <el-option v-for="mod in moduleOptions" :key="mod" :label="mod" :value="mod" />
      </el-select>

      <el-button
        size="small"
        :loading="loading"
        :disabled="!activeFilePath"
        @click="reloadCurrentFile"
      >
        {{ i18next.t('uds.xcp.viewer.reload') }}
      </el-button>

      <el-button size="small" :disabled="!preview" @click="showInfoDialog = true">
        {{ i18next.t('uds.xcp.viewer.info') }}
        <el-tag
          v-if="preview && preview.summary.warnings.length > 0"
          type="warning"
          size="small"
          style="margin-left: 4px"
        >
          {{ preview.summary.warnings.length }}
        </el-tag>
      </el-button>

      <span v-if="activeFilePath" class="file-path" :title="activeFilePath">
        {{ activeFilePath }}
      </span>
    </div>

    <div class="filter-bar">
      <el-input
        v-model="searchQuery"
        size="small"
        clearable
        style="width: 220px"
        :placeholder="i18next.t('uds.xcp.viewer.searchPlaceholder')"
      />

      <el-select
        v-model="kindFilter"
        size="small"
        style="width: 130px"
        @change="resetPageAndQuery"
      >
        <el-option :label="i18next.t('uds.xcp.viewer.kinds.all')" value="all" />
        <el-option :label="i18next.t('uds.xcp.viewer.kinds.measurement')" value="measurement" />
        <el-option
          :label="i18next.t('uds.xcp.viewer.kinds.characteristic')"
          value="characteristic"
        />
        <el-option :label="i18next.t('uds.xcp.viewer.kinds.axis')" value="axis" />
      </el-select>

      <el-select
        v-model="groupFilter"
        size="small"
        clearable
        filterable
        style="width: 170px"
        :placeholder="i18next.t('uds.xcp.viewer.groupPlaceholder')"
        @change="resetPageAndQuery"
      >
        <el-option v-for="g in groups" :key="g.name" :label="g.name" :value="g.name" />
      </el-select>

      <div class="pager-area">
        <span class="total-text">
          {{ i18next.t('uds.xcp.viewer.totalSymbols', { count: totalSymbols }) }}
        </span>
        <el-pagination
          v-if="totalSymbols > pageSize"
          v-model:current-page="currentPage"
          :page-size="pageSize"
          :total="totalSymbols"
          layout="prev, pager, next"
          size="small"
          background
          @current-change="querySymbols"
        />
      </div>
    </div>

    <div
      ref="tableContainerRef"
      class="table-container"
      :style="{ width: tableWidth + 'px', height: tableHeight + 'px' }"
    />

    <div v-if="selectedSymbol" class="detail-panel" :style="{ height: detailHeight + 'px' }">
      <div class="detail-header">
        <div class="detail-title">
          <el-tag size="small" :type="kindTagType(selectedSymbol.kind)">
            {{ kindBadge(selectedSymbol.kind) }}
          </el-tag>
          <span class="detail-name">{{ selectedSymbol.name }}</span>
          <el-button link type="primary" size="small" @click="copyText(selectedSymbol.name)">
            {{ i18next.t('uds.xcp.viewer.copyName') }}
          </el-button>
          <el-button
            v-if="selectedSymbol.address != null"
            link
            type="primary"
            size="small"
            @click="copyText(formatHex(selectedSymbol.address))"
          >
            {{ i18next.t('uds.xcp.viewer.copyAddress') }}
          </el-button>
        </div>
        <el-button link size="small" @click="selectedSymbol = null">✕</el-button>
      </div>
      <el-scrollbar :height="detailHeight - 32 + 'px'">
        <el-descriptions :column="3" size="small" border class="detail-desc">
          <el-descriptions-item :label="i18next.t('uds.xcp.viewer.columns.address')">
            {{ selectedSymbol.address != null ? formatHex(selectedSymbol.address) : '-' }}
          </el-descriptions-item>
          <el-descriptions-item :label="i18next.t('uds.xcp.viewer.columns.ext')">
            {{ selectedSymbol.ecuAddressExtension }}
          </el-descriptions-item>
          <el-descriptions-item :label="i18next.t('uds.xcp.viewer.columns.type')">
            {{ selectedSymbol.dataType || '-' }}
            <span v-if="selectedSymbol.size"> ({{ selectedSymbol.size }} B)</span>
          </el-descriptions-item>
          <el-descriptions-item :label="i18next.t('uds.xcp.viewer.detail.byteOrder')">
            {{ selectedSymbol.byteOrder || '-' }}
          </el-descriptions-item>
          <el-descriptions-item :label="i18next.t('uds.xcp.viewer.columns.unit')">
            {{ selectedSymbol.unit || '-' }}
          </el-descriptions-item>
          <el-descriptions-item :label="i18next.t('uds.xcp.viewer.columns.range')">
            {{ selectedSymbol.lowerLimit }} .. {{ selectedSymbol.upperLimit }}
          </el-descriptions-item>
          <el-descriptions-item :label="i18next.t('uds.xcp.viewer.columns.conversion')">
            {{ selectedSymbol.conversion }}
            <span v-if="selectedSymbol.compuMethod">
              ({{ selectedSymbol.compuMethod.conversionType }})
            </span>
          </el-descriptions-item>
          <el-descriptions-item
            v-if="selectedSymbol.compuMethod"
            :label="i18next.t('uds.xcp.viewer.detail.compuDetail')"
            :span="2"
          >
            {{ formatCompuDetail(selectedSymbol.compuMethod) }}
          </el-descriptions-item>
          <el-descriptions-item
            v-if="selectedSymbol.measurement?.eventChannel != null"
            :label="i18next.t('uds.xcp.viewer.detail.eventChannel')"
          >
            {{ selectedSymbol.measurement.eventChannel }}
          </el-descriptions-item>
          <el-descriptions-item
            v-if="selectedSymbol.characteristic"
            :label="i18next.t('uds.xcp.viewer.detail.charType')"
          >
            {{ selectedSymbol.characteristic.characteristicType }} /
            {{ selectedSymbol.characteristic.deposit }}
          </el-descriptions-item>
          <el-descriptions-item
            v-if="selectedBitMask != null"
            :label="i18next.t('uds.xcp.viewer.detail.bitMask')"
          >
            {{ formatHex(selectedBitMask) }}
          </el-descriptions-item>
          <el-descriptions-item
            v-if="selectedMatrixDim"
            :label="i18next.t('uds.xcp.viewer.detail.dimensions')"
          >
            {{ selectedMatrixDim }}
          </el-descriptions-item>
          <el-descriptions-item
            :label="i18next.t('uds.xcp.viewer.columns.description')"
            :span="3"
          >
            {{ selectedSymbol.description || '-' }}
          </el-descriptions-item>
        </el-descriptions>
      </el-scrollbar>
    </div>

    <el-dialog
      v-model="showInfoDialog"
      :title="i18next.t('uds.xcp.viewer.infoTitle')"
      width="620px"
      append-to-body
    >
      <template v-if="preview">
        <el-descriptions :column="2" size="small" border>
          <el-descriptions-item :label="i18next.t('uds.xcp.viewer.infoFields.project')">
            {{ preview.summary.projectName }}
          </el-descriptions-item>
          <el-descriptions-item :label="i18next.t('uds.xcp.viewer.infoFields.asap2Version')">
            {{
              preview.summary.asap2Version
                ? `${preview.summary.asap2Version.major}.${preview.summary.asap2Version.minor}`
                : '-'
            }}
          </el-descriptions-item>
          <el-descriptions-item :label="i18next.t('uds.xcp.viewer.infoFields.filePath')" :span="2">
            {{ preview.resolvedPath }}
          </el-descriptions-item>
          <el-descriptions-item
            v-if="preview.xcpIfData?.can"
            :label="i18next.t('uds.xcp.viewer.infoFields.xcpCan')"
            :span="2"
          >
            CMD:
            {{
              preview.xcpIfData.can.canIdMaster != null
                ? formatHex(preview.xcpIfData.can.canIdMaster)
                : '-'
            }}, RESP:
            {{
              preview.xcpIfData.can.canIdSlave != null
                ? formatHex(preview.xcpIfData.can.canIdSlave)
                : '-'
            }}, Baud: {{ preview.xcpIfData.can.baudrate ?? '-' }}
          </el-descriptions-item>
          <el-descriptions-item
            v-if="preview.xcpIfData?.udp"
            :label="i18next.t('uds.xcp.viewer.infoFields.xcpUdp')"
          >
            {{ preview.xcpIfData.udp.ip ?? '-' }}:{{ preview.xcpIfData.udp.port ?? '-' }}
          </el-descriptions-item>
          <el-descriptions-item
            v-if="preview.xcpIfData?.tcp"
            :label="i18next.t('uds.xcp.viewer.infoFields.xcpTcp')"
          >
            {{ preview.xcpIfData.tcp.ip ?? '-' }}:{{ preview.xcpIfData.tcp.port ?? '-' }}
          </el-descriptions-item>
        </el-descriptions>

        <div v-if="preview.xcpIfData?.events?.length" class="info-section">
          <div class="info-section-title">{{ i18next.t('uds.xcp.viewer.infoFields.events') }}</div>
          <el-table :data="preview.xcpIfData.events" size="small" border max-height="180">
            <el-table-column prop="channel" label="Ch" width="60" />
            <el-table-column prop="name" label="Name" />
            <el-table-column prop="daqEventType" label="Type" width="90" />
            <el-table-column prop="timeCycle" label="Cycle" width="70" />
            <el-table-column prop="timeUnit" label="Unit" width="60" />
            <el-table-column prop="priority" label="Prio" width="60" />
          </el-table>
        </div>

        <div v-if="preview.summary.warnings.length" class="info-section">
          <div class="info-section-title">
            {{ i18next.t('uds.xcp.a2l.warnings', { count: preview.summary.warnings.length }) }}
          </div>
          <el-scrollbar max-height="160px">
            <pre class="warning-list">{{ preview.summary.warnings.join('\n') }}</pre>
          </el-scrollbar>
        </div>
      </template>
    </el-dialog>
  </div>
</template>

<script lang="ts" setup>
import { computed, onMounted, onUnmounted, ref, toRef, watch } from 'vue'
import EVirtTable, { Column } from 'e-virt-table'
import { ElMessage } from 'element-plus'
import i18next from 'i18next'
import { useDataStore } from '@r/stores/data'
import { useProjectStore } from '@r/stores/project'
import type {
  A2lCompuMethod,
  A2lGroup,
  A2lParsePreview,
  A2lSymbol,
  A2lSymbolBrief,
  A2lSymbolQueryResult
} from 'nodeCan/a2l'

interface SymbolRow {
  key: string
  index: number
  kind: A2lSymbolBrief['kind']
  kindLabel: string
  name: string
  address: string
  ext: string
  dataType: string
  size: string
  unit: string
  range: string
  conversion: string
  description: string
}

const props = defineProps<{
  height: number
  width: number
  id?: string
  a2lFile?: string
}>()

const h = toRef(props, 'height')
const w = toRef(props, 'width')

const db = useDataStore()
const project = useProjectStore()

const TOOLBAR_HEIGHT = 36
const FILTER_HEIGHT = 36
const DETAIL_DEFAULT_HEIGHT = 175
const PAGE_SIZE = 5000

const tableContainerRef = ref<HTMLElement | null>(null)
const selectedSource = ref('')
const customFilePath = ref('')
const selectedModule = ref('')
const searchQuery = ref('')
const kindFilter = ref<'all' | 'measurement' | 'characteristic' | 'axis'>('all')
const groupFilter = ref('')
const currentPage = ref(1)
const pageSize = PAGE_SIZE
const totalSymbols = ref(0)
const loading = ref(false)
const showInfoDialog = ref(false)

const preview = ref<A2lParsePreview | null>(null)
const groups = ref<A2lGroup[]>([])
const selectedSymbol = ref<A2lSymbol | null>(null)

let grid: EVirtTable | null = null
let currentRows: SymbolRow[] = []
let searchTimer: ReturnType<typeof setTimeout> | undefined
let loadToken = 0
let queryToken = 0
let symbolToken = 0
let unmounted = false

const activeFilePath = computed(() => {
  if (selectedSource.value.startsWith('xcp:')) {
    const connId = selectedSource.value.slice(4)
    return db.xcp?.[connId]?.a2lFile?.trim() || ''
  }
  if (selectedSource.value.startsWith('file:')) {
    return selectedSource.value.slice(5)
  }
  return customFilePath.value.trim()
})

const sourceOptions = computed(() => {
  const options: { label: string; value: string }[] = []
  for (const conn of Object.values(db.xcp ?? {})) {
    if (conn.a2lFile?.trim()) {
      const base = conn.a2lFile.split(/[\\/]/).pop() || conn.a2lFile
      options.push({
        label: `${conn.name} (${base})`,
        value: `xcp:${conn.id}`
      })
    }
  }
  if (customFilePath.value.trim()) {
    const base = customFilePath.value.split(/[\\/]/).pop() || customFilePath.value
    options.push({
      label: base,
      value: `file:${customFilePath.value}`
    })
  }
  return options
})

const moduleOptions = computed(() => preview.value?.summary.modules.map((m) => m.name) ?? [])

const detailHeight = computed(() =>
  selectedSymbol.value ? Math.min(DETAIL_DEFAULT_HEIGHT, Math.max(120, Math.floor(h.value * 0.35))) : 0
)
const tableWidth = computed(() => Math.max(200, w.value))
const tableHeight = computed(() =>
  Math.max(120, h.value - TOOLBAR_HEIGHT - FILTER_HEIGHT - detailHeight.value)
)

const selectedBitMask = computed(() => {
  const sym = selectedSymbol.value
  return sym?.measurement?.bitMask ?? sym?.characteristic?.bitMask ?? undefined
})

const selectedMatrixDim = computed(() => {
  const sym = selectedSymbol.value
  const dims = sym?.measurement?.matrixDim ?? sym?.characteristic?.matrixDim
  if (dims && dims.length) return dims.join(' x ')
  if (sym?.measurement?.arraySize != null) return String(sym.measurement.arraySize)
  if (sym?.characteristic?.number != null) return String(sym.characteristic.number)
  return ''
})

function formatHex(value: number): string {
  return '0x' + (value >>> 0).toString(16).toUpperCase().padStart(8, '0')
}

function kindBadge(kind: A2lSymbolBrief['kind']): string {
  if (kind === 'measurement') return 'MEAS'
  if (kind === 'characteristic') return 'CHAR'
  return 'AXIS'
}

function kindTagType(kind: A2lSymbolBrief['kind']): 'primary' | 'warning' | 'success' {
  if (kind === 'measurement') return 'primary'
  if (kind === 'characteristic') return 'warning'
  return 'success'
}

function formatCompuDetail(cm: A2lCompuMethod): string {
  if (cm.coeffs) {
    const { a, b, c, d, e, f } = cm.coeffs
    return `COEFFS [${a}, ${b}, ${c}, ${d}, ${e}, ${f}]`
  }
  if (cm.coeffsLinear) {
    return `LINEAR a=${cm.coeffsLinear.a}, b=${cm.coeffsLinear.b}`
  }
  if (cm.compuTabRef) {
    return `TABLE ${cm.compuTabRef}`
  }
  if (cm.formula) {
    return `FORMULA ${cm.formula}`
  }
  return cm.format || cm.conversionType
}

function copyText(text: string) {
  navigator.clipboard
    ?.writeText(text)
    .then(() => {
      ElMessage.success(i18next.t('uds.xcp.viewer.copied'))
    })
    .catch(() => undefined)
}

function buildColumns(): Column[] {
  return [
    { key: 'index', title: '#', width: 64 },
    { key: 'kindLabel', title: i18next.t('uds.xcp.viewer.columns.kind'), width: 70 },
    { key: 'name', title: i18next.t('uds.xcp.viewer.columns.name'), width: 220 },
    { key: 'address', title: i18next.t('uds.xcp.viewer.columns.address'), width: 112 },
    { key: 'ext', title: i18next.t('uds.xcp.viewer.columns.ext'), width: 48 },
    { key: 'dataType', title: i18next.t('uds.xcp.viewer.columns.type'), width: 110 },
    { key: 'size', title: i18next.t('uds.xcp.viewer.columns.size'), width: 54 },
    { key: 'unit', title: i18next.t('uds.xcp.viewer.columns.unit'), width: 80 },
    { key: 'range', title: i18next.t('uds.xcp.viewer.columns.range'), width: 130 },
    { key: 'conversion', title: i18next.t('uds.xcp.viewer.columns.conversion'), width: 150 },
    { key: 'description', title: i18next.t('uds.xcp.viewer.columns.description'), width: 280 }
  ]
}

function mapRows(items: A2lSymbolBrief[], offset: number): SymbolRow[] {
  return items.map((item, idx) => ({
    key: `${item.kind}:${item.name}:${offset + idx}`,
    index: offset + idx + 1,
    kind: item.kind,
    kindLabel: kindBadge(item.kind),
    name: item.name,
    address: item.address != null ? formatHex(item.address) : '-',
    ext: String(item.ecuAddressExtension),
    dataType: item.dataType || '-',
    size: item.size != null ? String(item.size) : '-',
    unit: item.unit || '',
    range: `${item.lowerLimit} .. ${item.upperLimit}`,
    conversion: item.conversion,
    description: item.description
  }))
}

function updateGridData(rows: SymbolRow[]) {
  currentRows = rows
  if (!grid) return
  grid.clearSelection()
  grid.loadData(rows)
  grid.scrollYTo(0)
}

async function loadA2lFile(filePath: string) {
  const trimmed = filePath.trim()
  if (!trimmed) {
    preview.value = null
    groups.value = []
    selectedSymbol.value = null
    totalSymbols.value = 0
    updateGridData([])
    return
  }

  const token = ++loadToken
  loading.value = true
  selectedSymbol.value = null
  groupFilter.value = ''
  currentPage.value = 1

  try {
    const projectPath = project.projectInfo.path || undefined
    const res = (await window.electron.ipcRenderer.invoke('ipc-xcp-parse-a2l', {
      filePath: trimmed,
      projectPath
    })) as A2lParsePreview
    if (unmounted || token !== loadToken) return
    preview.value = res
    selectedModule.value = res.summary.modules[0]?.name || ''

    const groupList = (await window.electron.ipcRenderer.invoke('ipc-xcp-a2l-groups', {
      filePath: trimmed,
      projectPath,
      moduleName: selectedModule.value || undefined
    })) as A2lGroup[]
    if (unmounted || token !== loadToken) return
    groups.value = groupList

    await querySymbols()
  } catch (err) {
    if (unmounted || token !== loadToken) return
    preview.value = null
    groups.value = []
    totalSymbols.value = 0
    updateGridData([])
    ElMessage.error(
      i18next.t('uds.xcp.messages.a2lParseFailed', {
        error: err instanceof Error ? err.message : String(err)
      })
    )
  } finally {
    if (!unmounted && token === loadToken) {
      loading.value = false
    }
  }
}

async function querySymbols() {
  const filePath = activeFilePath.value
  if (!filePath) return
  const token = ++queryToken
  const offset = (currentPage.value - 1) * pageSize
  try {
    const res = (await window.electron.ipcRenderer.invoke('ipc-xcp-a2l-query', {
      filePath,
      projectPath: project.projectInfo.path || undefined,
      filter: {
        query: searchQuery.value.trim() || undefined,
        kind: kindFilter.value,
        moduleName: selectedModule.value || undefined,
        group: groupFilter.value || undefined,
        offset,
        limit: pageSize
      }
    })) as A2lSymbolQueryResult
    if (unmounted || token !== queryToken) return
    totalSymbols.value = res.total
    updateGridData(mapRows(res.items, offset))
  } catch (err) {
    if (unmounted || token !== queryToken) return
    ElMessage.error(
      i18next.t('uds.xcp.messages.a2lParseFailed', {
        error: err instanceof Error ? err.message : String(err)
      })
    )
  }
}

async function selectSymbolByName(name: string) {
  const filePath = activeFilePath.value
  if (!filePath) return
  const token = ++symbolToken
  try {
    const sym = (await window.electron.ipcRenderer.invoke('ipc-xcp-a2l-symbol', {
      filePath,
      projectPath: project.projectInfo.path || undefined,
      name,
      moduleName: selectedModule.value || undefined
    })) as A2lSymbol | null
    if (unmounted || token !== symbolToken) return
    selectedSymbol.value = sym
  } catch {
    /* ignore */
  }
}

function resetPageAndQuery() {
  currentPage.value = 1
  querySymbols()
}

function onSourceChange() {
  loadA2lFile(activeFilePath.value)
}

async function onModuleChange() {
  const filePath = activeFilePath.value
  if (!filePath) return
  const projectPath = project.projectInfo.path || undefined
  groupFilter.value = ''
  selectedSymbol.value = null
  currentPage.value = 1
  try {
    const [res, groupList] = await Promise.all([
      window.electron.ipcRenderer.invoke('ipc-xcp-parse-a2l', {
        filePath,
        projectPath,
        moduleName: selectedModule.value || undefined
      }) as Promise<A2lParsePreview>,
      window.electron.ipcRenderer.invoke('ipc-xcp-a2l-groups', {
        filePath,
        projectPath,
        moduleName: selectedModule.value || undefined
      }) as Promise<A2lGroup[]>
    ])
    if (unmounted) return
    preview.value = res
    groups.value = groupList
    await querySymbols()
  } catch (err) {
    ElMessage.error(
      i18next.t('uds.xcp.messages.a2lParseFailed', {
        error: err instanceof Error ? err.message : String(err)
      })
    )
  }
}

function reloadCurrentFile() {
  loadA2lFile(activeFilePath.value)
}

async function browseFile() {
  const r = await window.electron.ipcRenderer.invoke('ipc-show-open-dialog', {
    defaultPath: project.projectInfo.path || undefined,
    title: i18next.t('uds.xcp.dialogs.selectA2lTitle'),
    properties: ['openFile'],
    filters: [
      { name: i18next.t('uds.xcp.dialogs.a2lFiles'), extensions: ['a2l', 'A2L'] },
      { name: i18next.t('uds.xcp.dialogs.allFiles'), extensions: ['*'] }
    ]
  })
  const file = r?.filePaths?.[0]
  if (!file) return
  const rel = project.projectInfo.path ? window.path.relative(project.projectInfo.path, file) : file
  customFilePath.value = rel
  selectedSource.value = `file:${rel}`
  await loadA2lFile(rel)
}

function initSourceFromPropsOrProject(initialFile?: string) {
  const target = initialFile?.trim()
  if (target) {
    const matched = Object.values(db.xcp ?? {}).find((c) => c.a2lFile?.trim() === target)
    if (matched) {
      selectedSource.value = `xcp:${matched.id}`
    } else {
      customFilePath.value = target
      selectedSource.value = `file:${target}`
    }
    loadA2lFile(target)
    return
  }
  const firstWithA2l = Object.values(db.xcp ?? {}).find((c) => c.a2lFile?.trim())
  if (firstWithA2l?.a2lFile) {
    selectedSource.value = `xcp:${firstWithA2l.id}`
    loadA2lFile(firstWithA2l.a2lFile)
  }
}

watch(searchQuery, () => {
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    resetPageAndQuery()
  }, 180)
})

watch([tableWidth, tableHeight], () => {
  grid?.loadConfig({
    WIDTH: tableWidth.value,
    HEIGHT: tableHeight.value
  })
})

watch(
  () => props.a2lFile,
  (nextFile) => {
    if (nextFile && nextFile.trim() && nextFile.trim() !== activeFilePath.value) {
      initSourceFromPropsOrProject(nextFile)
    }
  }
)

onMounted(() => {
  if (tableContainerRef.value) {
    grid = new EVirtTable(tableContainerRef.value as any, {
      data: [],
      columns: buildColumns(),
      config: {
        HIGHLIGHT_SELECTED_ROW: true,
        WIDTH: tableWidth.value,
        HEIGHT: tableHeight.value,
        DISABLED: true,
        CELL_PADDING: 4,
        HEADER_HEIGHT: 28,
        CELL_HEIGHT: 28,
        ROW_KEY: 'key',
        ENABLE_SELECTOR: false,
        ENABLE_HISTORY: false,
        ENABLE_COPY: false,
        ENABLE_PASTER: false,
        ENABLE_KEYBOARD: false,
        ENABLE_RESIZE_ROW: false,
        ENABLE_RESIZE_COLUMN: true,
        EMPTY_TEXT: i18next.t('uds.xcp.viewer.emptyText'),
        BODY_CELL_STYLE_METHOD: ({ row, column }) => {
          if (column?.key === 'kindLabel') {
            const style = getComputedStyle(document.documentElement)
            if (row.kind === 'measurement') {
              return { color: style.getPropertyValue('--el-color-primary').trim() }
            }
            if (row.kind === 'characteristic') {
              return { color: style.getPropertyValue('--el-color-warning').trim() }
            }
            return { color: style.getPropertyValue('--el-color-success').trim() }
          }
          return {}
        }
      }
    })

    grid.on('click', () => {
      const current = grid?.getCurrentRow()
      if (!current) return
      const found = currentRows.find((r) => r.key === current.rowKey)
      if (found) {
        selectSymbolByName(found.name)
      }
    })
  }

  initSourceFromPropsOrProject(props.a2lFile)
})

onUnmounted(() => {
  unmounted = true
  if (searchTimer) clearTimeout(searchTimer)
  grid?.destroy()
  grid = null
})
</script>

<style scoped>
.a2l-viewer {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background-color: var(--el-bg-color);
}

.toolbar,
.filter-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 8px;
  height: 36px;
  box-sizing: border-box;
  border-bottom: 1px solid var(--el-border-color-lighter);
  flex-shrink: 0;
}

.file-path {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}

.pager-area {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
}

.total-text {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  white-space: nowrap;
}

.table-container {
  flex: 1;
  overflow: hidden;
}

.detail-panel {
  border-top: 1px solid var(--el-border-color);
  background-color: var(--el-bg-color);
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
}

.detail-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 10px;
  height: 30px;
  box-sizing: border-box;
  border-bottom: 1px solid var(--el-border-color-lighter);
}

.detail-title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.detail-name {
  font-weight: 600;
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.detail-desc {
  padding: 6px 8px;
}

.info-section {
  margin-top: 12px;
}

.info-section-title {
  font-size: 12px;
  font-weight: 600;
  margin-bottom: 6px;
}

.warning-list {
  margin: 0;
  font-size: 12px;
  white-space: pre-wrap;
  color: var(--el-color-warning);
}
</style>
