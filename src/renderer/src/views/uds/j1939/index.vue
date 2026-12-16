<template>
  <div class="j1939" :style="{ height: `${height}px`, width: `${width}px` }">
    <div class="j1939-toolbar">
      <el-tag :type="statusType" effect="plain" size="small">{{ statusText }}</el-tag>
      <el-checkbox v-model="showDm1" size="small">DM1</el-checkbox>
      <el-checkbox v-model="showDm2" size="small">DM2</el-checkbox>
      <el-checkbox v-model="faultsOnly" size="small">{{ $t('uds.j1939.faultsOnly') }}</el-checkbox>
      <el-select v-model="channelFilter" size="small" class="j1939-channel">
        <el-option :label="$t('uds.j1939.allChannels')" value="" />
        <el-option v-for="channel in channels" :key="channel" :label="channel" :value="channel" />
      </el-select>
      <el-tooltip :content="$t('uds.j1939.legacyHint')" placement="bottom">
        <el-select v-model="legacy" size="small" class="j1939-legacy">
          <el-option :value="3" :label="$t('uds.j1939.legacy3')" />
          <el-option :value="1" :label="$t('uds.j1939.legacy1')" />
          <el-option :value="2" :label="$t('uds.j1939.legacy2')" />
        </el-select>
      </el-tooltip>
      <el-input
        v-model="search"
        size="small"
        clearable
        class="j1939-search"
        :placeholder="$t('uds.j1939.search')"
      />
      <div class="j1939-actions">
        <el-button size="small" @click="paused = !paused">{{
          paused ? $t('uds.j1939.resume') : $t('uds.j1939.pause')
        }}</el-button>
        <el-button size="small" @click="clearAll">{{ $t('uds.j1939.clear') }}</el-button>
        <el-button size="small" @click="exportCsv">{{ $t('uds.j1939.export') }}</el-button>
        <el-button size="small" @click="loadSpnFile">{{ $t('uds.j1939.loadSpn') }}</el-button>
      </div>
    </div>

    <div class="j1939-decode">
      <el-input
        v-model="manualText"
        type="textarea"
        :rows="3"
        resize="none"
        :placeholder="$t('uds.j1939.manualHint')"
      />
      <div class="j1939-decode-actions">
        <el-button type="primary" size="small" @click="decodeManual">{{
          $t('uds.j1939.decode')
        }}</el-button>
        <el-button size="small" @click="loadExample">{{ $t('uds.j1939.example') }}</el-button>
      </div>
    </div>
    <el-alert
      v-if="errors.length"
      type="warning"
      show-icon
      :closable="false"
      :title="errors.slice(0, 3).join(' ')"
    />

    <div class="j1939-summary">
      <span>{{ $t('uds.j1939.activeCount', { count: activeCount }) }}</span>
      <span>{{ $t('uds.j1939.previousCount', { count: previousCount }) }}</span>
      <span>{{ $t('uds.j1939.ecuCount', { count: ecuCount }) }}</span>
      <el-button
        v-if="hiddenClear > 0 && faultsOnly"
        link
        type="primary"
        @click="faultsOnly = false"
      >
        {{ $t('uds.j1939.hiddenClear', { count: hiddenClear }) }}
      </el-button>
      <el-tag
        v-for="chip in lampChips"
        :key="chip.key"
        :type="chip.type"
        size="small"
        effect="plain"
      >
        {{ chip.text }}
      </el-tag>
    </div>

    <div ref="tableWrap" class="j1939-table">
      <el-table
        :data="rows"
        :height="tableHeight"
        border
        size="small"
        row-key="id"
        :empty-text="$t('uds.j1939.empty')"
      >
        <el-table-column type="expand" width="42">
          <template #default="{ row }">
            <el-descriptions :column="2" border size="small" class="j1939-detail">
              <el-descriptions-item label="CAN ID">
                <span class="mono">{{ row.canId }}</span>
              </el-descriptions-item>
              <el-descriptions-item label="PGN">{{ row.pgnText }}</el-descriptions-item>
              <el-descriptions-item :label="$t('uds.j1939.priority')">{{
                row.priority
              }}</el-descriptions-item>
              <el-descriptions-item :label="$t('uds.j1939.direction')">{{
                row.dir || '—'
              }}</el-descriptions-item>
              <el-descriptions-item :label="$t('uds.j1939.conversion')">{{
                row.versionText || '—'
              }}</el-descriptions-item>
              <el-descriptions-item label="CM">{{ row.cm ?? '—' }}</el-descriptions-item>
              <el-descriptions-item :label="$t('uds.j1939.alternatives')">{{
                row.alternatives || '—'
              }}</el-descriptions-item>
              <el-descriptions-item :label="$t('uds.j1939.device')">{{
                row.device || '—'
              }}</el-descriptions-item>
              <el-descriptions-item :label="$t('uds.j1939.lamps')" :span="2">
                <span class="j1939-lamp-detail">{{ row.detailLamps }}</span>
              </el-descriptions-item>
            </el-descriptions>
          </template>
        </el-table-column>
        <el-table-column
          prop="time"
          :label="$t('uds.j1939.time')"
          width="130"
          show-overflow-tooltip
        />
        <el-table-column
          prop="channel"
          :label="$t('uds.j1939.channel')"
          width="120"
          show-overflow-tooltip
        />
        <el-table-column
          prop="saText"
          :label="$t('uds.j1939.source')"
          min-width="170"
          show-overflow-tooltip
        />
        <el-table-column :label="$t('uds.j1939.dm')" width="78">
          <template #default="{ row }">
            <el-tag :type="row.kind === 'DM1' ? 'danger' : 'info'" size="small">{{
              row.kind
            }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column :label="$t('uds.j1939.spn')" width="90">
          <template #default="{ row }">
            <span class="mono">{{ row.spn ?? '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column
          prop="spnText"
          :label="$t('uds.j1939.spnName')"
          min-width="160"
          show-overflow-tooltip
        />
        <el-table-column prop="fmi" label="FMI" width="64" />
        <el-table-column
          prop="fmiText"
          :label="$t('uds.j1939.failure')"
          min-width="220"
          show-overflow-tooltip
        />
        <el-table-column prop="ocText" :label="$t('uds.j1939.occurrence')" width="130" />
        <el-table-column
          prop="lampText"
          :label="$t('uds.j1939.lamps')"
          min-width="140"
          show-overflow-tooltip
        />
        <el-table-column :label="$t('uds.j1939.raw')" width="140">
          <template #default="{ row }">
            <span class="mono">{{ row.raw || '—' }}</span>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <el-collapse v-if="changes.length" class="j1939-changes">
      <el-collapse-item :title="$t('uds.j1939.changes', { count: changes.length })" name="changes">
        <div v-for="(line, index) in changes" :key="index" class="j1939-change">{{ line }}</div>
      </el-collapse-item>
    </el-collapse>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import i18next from 'i18next'
import { useDataStore } from '@r/stores/data'
import { useGlobalStart } from '@r/stores/runtime'
import {
  J1939_EXAMPLE_FRAMES,
  J1939DiagnosticMonitor,
  activeLampLabels,
  canFrameFromLog,
  diffDmSnapshot,
  faultRowsFromSnapshots,
  faultRowsToCsv,
  formatSourceAddress,
  parseCanFrameLines,
  parseSpnCsv,
  spnNamesFromDatabases,
  type DmChange,
  type DmKind,
  type FaultRow,
  type SpnLegacyVersion
} from 'nodeCan/j1939'

defineProps<{ height: number; width: number }>()
const dataStore = useDataStore()
const globalStart = useGlobalStart()
const monitor = new J1939DiagnosticMonitor()
const snapshots = ref(monitor.snapshots())
const changes = ref<string[]>([])
const errors = ref<string[]>([])
const manualText = ref('')
const search = ref('')
const paused = ref(false)
const faultsOnly = ref(true)
const showDm1 = ref(true)
const showDm2 = ref(true)
const legacy = ref<SpnLegacyVersion>(3)
const channelFilter = ref('')
const csvNames = ref(new Map<number, string>())
const tableWrap = ref<HTMLElement>()
const tableHeight = ref(240)
let observer: ResizeObserver | undefined

const dbcNames = computed(() => spnNamesFromDatabases(Object.values(dataStore.database?.can ?? {})))
const spnNames = computed(() => {
  const names = new Map(dbcNames.value)
  for (const [spn, name] of csvNames.value) names.set(spn, name)
  return names
})
const kinds = computed<DmKind[]>(() => {
  const selected: DmKind[] = []
  if (showDm1.value) selected.push('DM1')
  if (showDm2.value) selected.push('DM2')
  return selected
})
const counted = computed(() =>
  faultRowsFromSnapshots(snapshots.value, {
    legacy: legacy.value,
    spnNames: spnNames.value,
    kinds: kinds.value,
    channel: channelFilter.value || undefined
  })
)
const rows = computed(() =>
  faultRowsFromSnapshots(snapshots.value, {
    legacy: legacy.value,
    spnNames: spnNames.value,
    faultsOnly: faultsOnly.value,
    kinds: kinds.value,
    channel: channelFilter.value || undefined,
    query: search.value
  })
)
const channels = computed(() => [
  ...new Set(snapshots.value.map((item) => item.channel).filter((item) => item && item.length > 0))
])
const activeCount = computed(
  () => counted.value.filter((row) => row.hasFault && row.kind === 'DM1').length
)
const previousCount = computed(
  () => counted.value.filter((row) => row.hasFault && row.kind === 'DM2').length
)
const hiddenClear = computed(() => counted.value.filter((row) => !row.hasFault).length)
const ecuCount = computed(
  () => new Set(counted.value.map((row) => `${row.channel}:${row.sa}`)).size
)
const lampChips = computed(() => chipsFor(counted.value))
const statusType = computed(() => {
  if (!globalStart.value) return 'info'
  return paused.value ? 'warning' : 'success'
})
const statusText = computed(() => {
  if (!globalStart.value) return i18next.t('uds.j1939.idle')
  return paused.value ? i18next.t('uds.j1939.paused') : i18next.t('uds.j1939.live')
})

function chipsFor(source: FaultRow[]) {
  const seen = new Set<string>()
  const chips: { key: string; text: string; type: 'danger' | 'warning' | 'primary' }[] = []
  for (const row of source) {
    for (const label of activeLampLabels(row.lamps)) {
      const key = `${row.channel}:${row.sa}:${label}`
      if (seen.has(key)) continue
      seen.add(key)
      const type = label.startsWith('Amber')
        ? 'warning'
        : label.startsWith('Protect')
          ? 'primary'
          : 'danger'
      chips.push({ key, text: `${formatSourceAddress(row.sa)} ${label}`, type })
    }
  }
  return chips
}

function formatChange(change: DmChange): string {
  const sa = formatSourceAddress(change.sa)
  if (change.action === 'lamps')
    return i18next.t('uds.j1939.changeLamps', { sa, kind: change.kind })
  return i18next.t(`uds.j1939.change.${change.action}`, {
    sa,
    kind: change.kind,
    spn: change.spn,
    fmi: change.fmi,
    oc: change.oc,
    previousOc: change.previousOc
  })
}

function publish(result: ReturnType<J1939DiagnosticMonitor['push']>) {
  if (!result) return
  const found = diffDmSnapshot(result.previous, result.next, legacy.value)
  if (found.length) {
    const prefix = result.next.channel ? `[${result.next.channel}] ` : ''
    const lines = found.map((change) => prefix + formatChange(change))
    changes.value = [...lines, ...changes.value].slice(0, 40)
  }
  snapshots.value = monitor.snapshots()
}

function onCan(payload: { values?: unknown[] }) {
  if (paused.value || !Array.isArray(payload?.values)) return
  for (const item of payload.values) {
    const frame = canFrameFromLog(item)
    if (frame) publish(monitor.push(frame))
  }
}

function clearAll() {
  monitor.clear()
  snapshots.value = []
  changes.value = []
  errors.value = []
}

function decodeManual() {
  const parsed = parseCanFrameLines(manualText.value)
  errors.value = parsed.errors
  const manual = i18next.t('uds.j1939.manualChannel')
  let produced = 0
  for (const frame of parsed.frames) {
    frame.channel = frame.channel ? `${manual} · ${frame.channel}` : manual
    frame.device = manual
    const result = monitor.push(frame)
    if (!result) continue
    produced++
    publish(result)
  }
  if (parsed.frames.length > 0 && produced === 0) {
    errors.value = [...errors.value, i18next.t('uds.j1939.noDm')]
  } else if (parsed.frames.length === 0 && parsed.errors.length === 0) {
    errors.value = [i18next.t('uds.j1939.nothingToDecode')]
  }
}

function loadExample() {
  manualText.value = J1939_EXAMPLE_FRAMES
  decodeManual()
}

async function exportCsv() {
  if (!rows.value.length) {
    ElMessage.warning(i18next.t('uds.j1939.exportEmpty'))
    return
  }
  const selected = await window.electron.ipcRenderer.invoke('ipc-show-save-dialog', {
    title: i18next.t('uds.j1939.export'),
    defaultPath: 'j1939-dtc.csv',
    filters: [{ name: 'CSV', extensions: ['csv'] }]
  })
  if (selected.canceled || !selected.filePath) return
  await window.electron.ipcRenderer.invoke(
    'ipc-fs-writeFile',
    selected.filePath,
    faultRowsToCsv(rows.value)
  )
  ElMessage.success(i18next.t('uds.j1939.exported'))
}

async function loadSpnFile() {
  const selected = await window.electron.ipcRenderer.invoke('ipc-show-open-dialog', {
    title: i18next.t('uds.j1939.loadSpn'),
    filters: [
      { name: 'CSV', extensions: ['csv', 'txt'] },
      { name: 'All', extensions: ['*'] }
    ],
    properties: ['openFile']
  })
  if (selected.canceled || !selected.filePaths?.[0]) return
  const text = await window.electron.ipcRenderer.invoke(
    'ipc-fs-readFile',
    selected.filePaths[0],
    'utf-8'
  )
  csvNames.value = parseSpnCsv(String(text))
  ElMessage.success(i18next.t('uds.j1939.loadedSpn', { count: csvNames.value.size }))
}

function measureTable() {
  tableHeight.value = Math.max(120, tableWrap.value?.clientHeight ?? 240)
}

watch(globalStart, (running, previous) => {
  if (running && previous === false) {
    paused.value = false
    clearAll()
  }
})

onMounted(() => {
  window.logBus.on('canBase', onCan)
  observer = new ResizeObserver(measureTable)
  if (tableWrap.value) observer.observe(tableWrap.value)
  measureTable()
})

onUnmounted(() => {
  window.logBus.off('canBase', onCan)
  observer?.disconnect()
})
</script>

<style scoped>
.j1939 {
  display: flex;
  flex-direction: column;
  gap: 8px;
  box-sizing: border-box;
  padding: 8px 10px 10px;
  overflow: hidden;
  background: var(--el-bg-color);
}

.j1939-toolbar,
.j1939-summary,
.j1939-actions,
.j1939-decode-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.j1939-summary {
  color: var(--el-text-color-regular);
  font-size: 12px;
}

.j1939-decode {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 8px;
  align-items: stretch;
}

.j1939-decode-actions {
  flex-direction: column;
  align-items: stretch;
  justify-content: center;
}

.j1939-channel {
  width: 150px;
}

.j1939-legacy {
  width: 210px;
}

.j1939-search {
  width: 180px;
}

.j1939-table {
  flex: 1;
  min-height: 120px;
}

.j1939-detail {
  margin: 4px 12px 8px;
}

.j1939-lamp-detail {
  white-space: pre-line;
}

.j1939-changes {
  max-height: 132px;
  overflow: auto;
}

.j1939-change {
  font-size: 12px;
  line-height: 1.6;
  color: var(--el-text-color-regular);
}

.mono {
  font-family: Consolas, 'Courier New', monospace;
}
</style>
