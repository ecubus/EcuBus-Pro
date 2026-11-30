<template>
  <div class="ostrace-table">
    <div class="toolbar border-bottom">
      <div style="display: flex; align-items: center; gap: 4px">
        <el-button-group>
          <el-tooltip effect="light" :content="isPaused ? 'Resume' : 'Pause'" placement="bottom">
            <el-button
              :type="isPaused ? 'success' : 'warning'"
              link
              :class="{ 'pause-active': isPaused }"
              @click="isPaused = !isPaused"
            >
              <Icon :icon="isPaused ? playIcon : pauseIcon" />
            </el-button>
          </el-tooltip>
        </el-button-group>
        <el-divider direction="vertical" />
        <el-tooltip
          effect="light"
          :content="showWarning ? 'Hide Warning' : 'Show Warning'"
          placement="bottom"
          :show-after="500"
        >
          <el-switch
            v-model="showWarning"
            size="small"
            inline-prompt
            active-text="⚠"
            inactive-text=""
            style="--el-switch-on-color: var(--el-color-warning); margin-left: 8px"
          />
        </el-tooltip>
        <el-divider direction="vertical" />
        <el-tooltip effect="light" content="Export to Excel" placement="bottom" :show-after="500">
          <el-button link @click="exportToExcel">
            <Icon icon="mdi:microsoft-excel" style="font-size: 16px" />
          </el-button>
        </el-tooltip>
        <template v-if="selectionSummary">
          <el-divider direction="vertical" />
          <el-radio-group v-model="statsScope" size="small">
            <el-radio-button value="full">Full</el-radio-button>
            <el-radio-button value="selection">
              Selection ({{ selectionSpanLabel }})
            </el-radio-button>
          </el-radio-group>
        </template>
      </div>
    </div>

    <div class="main">
      <el-tabs v-model="activeTab" type="border-card" class="category-tabs">
        <el-tab-pane
          v-for="category in displayedCategoryData"
          :key="category.type"
          :name="category.type"
        >
          <template #label>
            <span>{{ category.label }}</span>
          </template>
          <VxeGrid
            :ref="(el) => setGridRef(category.type, el)"
            v-bind="getGridOptions(category.type)"
            :data="category.tableData"
            class="category-table"
          >
            <template
              v-for="column in getColumns(category.type)"
              :key="column.field"
              #[`default_${column.field}`]="{ row: dataRow }"
            >
              <span
                v-if="isJumpableMetric(category.type, column.field, dataRow)"
                class="jump-cell"
                title="Click to jump to worst-case instance on timeline"
                @click.stop="jumpToWorstCase(category.type, column.field, dataRow)"
              >
                {{ dataRow[column.field] }}
              </span>
              <span v-else>{{ dataRow[column.field] }}</span>
            </template>
          </VxeGrid>
        </el-tab-pane>
      </el-tabs>
    </div>
  </div>
</template>
<script lang="ts" setup>
import pauseIcon from '@iconify/icons-material-symbols/pause-circle-outline'
import playIcon from '@iconify/icons-material-symbols/play-circle-outline'
import { ref, onMounted, computed, onUnmounted, watch, nextTick, watchEffect } from 'vue'
import { Icon } from '@iconify/vue'
import { VxeGrid, VxeGridProps } from 'vxe-table'
import { useGlobalStart, useRuntimeStore } from '@r/stores/runtime'
import { useDataStore } from '@r/stores/data'
import { TaskType } from 'nodeCan/osEvent'
import type { RangeAnalysisResult } from './timingAnalyzer'
import ExcelJS from 'exceljs'
import { ElLoading } from 'element-plus'

const isPaused = ref(false)
const showWarning = ref(true)
const activeTab = ref<CategoryType>('cpu')
const statsScope = ref<'full' | 'selection'>('full')
const runtimeStore = useRuntimeStore()

const props = defineProps<{
  height: number
  width: number
  editIndex: string
}>()
const dataStore = useDataStore()
const orti = computed(() => dataStore.database.orti[props.editIndex.replace('_trace', '')])
const height = computed(() => props.height)

type CategoryType = 'task' | 'isr' | 'hook' | 'resource' | 'spinlock' | 'service' | 'cpu'

type TaskTableRow = {
  id: string
  name: string
  status: string
  activeCount: number
  startCount: number
  executionTimeMin: number | string
  executionTimeMax: number | string
  executionTimeAvg: number | string
  activationIntervalMin: number | string
  activationIntervalMax: number | string
  activationIntervalAvg: number | string
  delayTimeMin: number | string
  delayTimeMax: number | string
  delayTimeAvg: number | string
  taskLost: number | string
  jitterMax: number | string
  jitterMin: number | string
  jitter: number | string
}

type IsrTableRow = {
  id: string
  name: string
  status: string
  runCount: number
  executionTimeMin: number | string
  executionTimeMax: number | string
  executionTimeAvg: number | string
  callIntervalMin: number | string
  callIntervalMax: number | string
  callIntervalAvg: number | string
}

type ResourceTableRow = {
  id: string
  name: string
  status: string
  acquireCount: number
  releaseCount: number
}

type ServiceTableRow = {
  id: string
  name: string
  count: number
  lastStatus: number | string
}

type HookTableRow = {
  id: string
  name: string
  count: number
  lastStatus: number | string
  lastTriggerTime?: number | string
}

type CpuTableRow = {
  id: string
  name: string
  coreId: number
  loadPercent: number | string
  executionTime: number | string
  totalTime: number | string
}

type CategoryData = {
  type: CategoryType
  label: string
  tableData: any[]
}

const categoryData = ref<CategoryData[]>([
  { type: 'cpu', label: 'CPU', tableData: [] },
  { type: 'task', label: 'Tasks', tableData: [] },
  { type: 'isr', label: 'ISRs', tableData: [] },
  { type: 'spinlock', label: 'Spinlocks', tableData: [] },
  { type: 'resource', label: 'Resources', tableData: [] },
  { type: 'hook', label: 'Hooks', tableData: [] },
  { type: 'service', label: 'Services', tableData: [] }
])

const gridRefs = ref<Record<CategoryType, any>>({
  cpu: null,
  task: null,
  isr: null,
  spinlock: null,
  hook: null,
  resource: null,
  service: null
})

const selectionSummary = computed<RangeAnalysisResult | null>(() => {
  const sel = runtimeStore.osTraceSelection
  if (!sel || !orti.value || sel.instance !== orti.value.name || !sel.stats) return null
  return sel.stats as RangeAnalysisResult
})

const selectionSpanLabel = computed(() => {
  const s = selectionSummary.value
  if (!s) return ''
  return s.spanUs >= 1000 ? `${(s.spanUs / 1000).toFixed(2)}ms` : `${Math.round(s.spanUs)}us`
})

watch(selectionSummary, (val) => {
  if (!val) statsScope.value = 'full'
})

const displayedCategoryData = computed<CategoryData[]>(() => {
  if (statsScope.value !== 'selection' || !selectionSummary.value) {
    return categoryData.value
  }
  const s = selectionSummary.value
  return [
    {
      type: 'cpu',
      label: 'CPU',
      tableData: s.cores.map((c) => ({
        id: `sel_core_${c.coreId}`,
        name: `Core ${c.coreId}`,
        coreId: c.coreId,
        loadPercent: c.loadPercent,
        totalTime: (c.totalUs / 1000).toFixed(2),
        overflowCount: c.overflowCount,
        lostFrames: c.lostFrames
      }))
    },
    {
      type: 'task',
      label: 'Tasks',
      tableData: s.tasks.map((t) => ({
        id: `sel_task_${t.coreId}_${t.id}`,
        coreId: t.coreId,
        entityId: t.id,
        name: t.name,
        status: '--',
        activeCount: t.activeCount,
        startCount: t.startCount,
        executionTimeMin: t.cetMinUs,
        executionTimeMax: t.cetMaxUs,
        executionTimeAvg: t.cetAvgUs,
        executionTimeMaxTs: t.maxCetTsUs,
        getMin: t.getMinUs,
        getMax: t.getMaxUs,
        getAvg: t.getAvgUs,
        getMaxTs: t.maxGetTsUs,
        rtMin: t.rtMinUs,
        rtMax: t.rtMaxUs,
        rtAvg: t.rtAvgUs,
        rtMaxTs: t.maxRtTsUs,
        activationIntervalMin: t.actIntMinUs,
        activationIntervalMax: t.actIntMaxUs,
        activationIntervalAvg: t.actIntAvgUs,
        delayTimeMin: t.iptMinUs,
        delayTimeMax: t.iptMaxUs,
        delayTimeAvg: t.iptAvgUs,
        delayTimeMaxTs: t.maxIptTsUs,
        taskLost: t.taskLostPct,
        jitterMax: t.jitterPct,
        jitterMin: '--',
        jitter: t.jitterPct
      }))
    },
    {
      type: 'isr',
      label: 'ISRs',
      tableData: s.isrs.map((isr) => ({
        id: `sel_isr_${isr.coreId}_${isr.id}`,
        coreId: isr.coreId,
        entityId: isr.id,
        name: isr.name,
        status: '--',
        runCount: isr.runCount,
        executionTimeMin: isr.cetMinUs,
        executionTimeMax: isr.cetMaxUs,
        executionTimeAvg: isr.cetAvgUs,
        executionTimeMaxTs: isr.maxCetTsUs,
        callIntervalMin: isr.callIntMinUs,
        callIntervalMax: isr.callIntMaxUs,
        callIntervalAvg: isr.callIntAvgUs
      }))
    },
    {
      type: 'spinlock',
      label: 'Spinlocks',
      tableData: s.locks
        .filter((l) => l.type === TaskType.SPINLOCK)
        .map((l) => ({
          id: `sel_spl_${l.coreId}_${l.id}`,
          coreId: l.coreId,
          entityId: l.id,
          name: l.name,
          status: '--',
          acquireCount: l.acquireCount,
          releaseCount: l.releaseCount,
          holdTimeMin: l.holdMinUs,
          holdTimeMax: l.holdMaxUs,
          holdTimeAvg: l.holdAvgUs,
          holdTimeMaxTs: l.maxHoldTsUs
        }))
    },
    {
      type: 'resource',
      label: 'Resources',
      tableData: s.locks
        .filter((l) => l.type === TaskType.RESOURCE)
        .map((l) => ({
          id: `sel_res_${l.coreId}_${l.id}`,
          coreId: l.coreId,
          entityId: l.id,
          name: l.name,
          status: '--',
          acquireCount: l.acquireCount,
          releaseCount: l.releaseCount,
          holdTimeMin: l.holdMinUs,
          holdTimeMax: l.holdMaxUs,
          holdTimeAvg: l.holdAvgUs,
          holdTimeMaxTs: l.maxHoldTsUs
        }))
    },
    ...categoryData.value.filter((c) => c.type === 'hook' || c.type === 'service')
  ]
})

const tsFieldForMetric: Record<string, string> = {
  executionTimeMax: 'executionTimeMaxTs',
  getMax: 'getMaxTs',
  rtMax: 'rtMaxTs',
  delayTimeMax: 'delayTimeMaxTs',
  holdTimeMax: 'holdTimeMaxTs'
}

const isJumpableMetric = (type: CategoryType, field: string, row: any): boolean => {
  const tsField = tsFieldForMetric[field]
  if (!tsField) return false
  if (type !== 'task' && type !== 'isr' && type !== 'spinlock' && type !== 'resource') return false
  const tsVal = Number(row[tsField])
  return Number.isFinite(tsVal) && tsVal > 0
}

const jumpToWorstCase = (type: CategoryType, field: string, row: any) => {
  if (!orti.value) return
  const tsField = tsFieldForMetric[field]
  const tsUs = Number(row[tsField])
  if (!Number.isFinite(tsUs) || tsUs <= 0) return

  let coreId = row.coreId
  let entityId = row.entityId
  let taskType = TaskType.TASK
  if (type === 'isr') taskType = TaskType.ISR
  else if (type === 'spinlock') taskType = TaskType.SPINLOCK
  else if (type === 'resource') taskType = TaskType.RESOURCE

  if (coreId === undefined || entityId === undefined) {
    // Parse from key: OsTrace.{ortiId}.{Type}.{type}_{id}_{coreId}
    const tail =
      String(row.id || '')
        .split('.')
        .at(-1) || ''
    const parts = tail.split('_').map(Number)
    if (parts.length >= 3 && parts.every((n) => Number.isFinite(n))) {
      taskType = parts[0] as TaskType
      entityId = parts[1]
      coreId = parts[2]
    }
  }
  if (coreId === undefined || entityId === undefined) return
  runtimeStore.setOsTraceJump({
    instance: orti.value.name,
    coreId,
    type: taskType,
    id: entityId,
    tsUs,
    metric: field
  })
}

const setGridRef = (type: CategoryType, el: any) => {
  if (el) {
    gridRefs.value[type] = el
  }
}

const getColumns = (type: CategoryType) => {
  switch (type) {
    case 'cpu':
      return [
        { field: 'name', title: 'Core Name', minWidth: 130 },
        { field: 'coreId', title: 'Core ID', width: 90 },
        { field: 'loadPercent', title: 'Load (%)', width: 110 },
        { field: 'totalTime', title: 'Total Time (ms)', width: 130 },
        { field: 'overflowCount', title: 'Overflows', width: 100 },
        { field: 'lostFrames', title: 'Lost Frames', width: 110 }
      ]
    case 'task':
      return [
        { field: 'name', title: 'Name', minWidth: 110 },
        { field: 'status', title: 'Status', width: 90 },
        { field: 'activeCount', title: 'Active', width: 80 },
        { field: 'startCount', title: 'Start', width: 80 },
        { field: 'executionTimeMin', title: 'CET Min (μs)', width: 100 },
        { field: 'executionTimeMax', title: 'CET Max (μs)', width: 100 },
        { field: 'executionTimeAvg', title: 'CET Avg (μs)', width: 100 },
        { field: 'getMin', title: 'GET Min (μs)', width: 100 },
        { field: 'getMax', title: 'GET Max (μs)', width: 100 },
        { field: 'getAvg', title: 'GET Avg (μs)', width: 100 },
        { field: 'rtMin', title: 'RT Min (μs)', width: 95 },
        { field: 'rtMax', title: 'RT Max (μs)', width: 95 },
        { field: 'rtAvg', title: 'RT Avg (μs)', width: 95 },
        { field: 'delayTimeMin', title: 'IPT Min (μs)', width: 95 },
        { field: 'delayTimeMax', title: 'IPT Max (μs)', width: 95 },
        { field: 'delayTimeAvg', title: 'IPT Avg (μs)', width: 95 },
        { field: 'activationIntervalMin', title: 'Act Int Min (μs)', width: 110 },
        { field: 'activationIntervalMax', title: 'Act Int Max (μs)', width: 110 },
        { field: 'activationIntervalAvg', title: 'Act Int Avg (μs)', width: 110 },
        { field: 'taskLost', title: 'Task Lost (%)', width: 100 },
        { field: 'jitterMax', title: 'Jitter Max (%)', width: 100 },
        { field: 'jitterMin', title: 'Jitter Min (%)', width: 100 },
        { field: 'jitter', title: 'Jitter (%)', width: 80 }
      ]
    case 'isr':
      return [
        { field: 'name', title: 'Name', minWidth: 150 },
        { field: 'status', title: 'Status', width: 100 },
        { field: 'runCount', title: 'Run Count', width: 110 },
        { field: 'executionTimeMin', title: 'CET Min (μs)', width: 110 },
        { field: 'executionTimeMax', title: 'CET Max (μs)', width: 110 },
        { field: 'executionTimeAvg', title: 'CET Avg (μs)', width: 110 },
        { field: 'callIntervalMin', title: 'Call Int Min (μs)', width: 130 },
        { field: 'callIntervalMax', title: 'Call Int Max (μs)', width: 130 },
        { field: 'callIntervalAvg', title: 'Call Int Avg (μs)', width: 130 }
      ]
    case 'spinlock':
    case 'resource':
      return [
        { field: 'name', title: 'Name', minWidth: 140 },
        { field: 'status', title: 'Status', width: 95 },
        { field: 'acquireCount', title: 'Acquire Count', width: 115 },
        { field: 'releaseCount', title: 'Release Count', width: 115 },
        { field: 'holdTimeMin', title: 'Hold Min (μs)', width: 110 },
        { field: 'holdTimeMax', title: 'Hold Max (μs)', width: 110 },
        { field: 'holdTimeAvg', title: 'Hold Avg (μs)', width: 110 }
      ]
    case 'service':
      return [
        { field: 'name', title: 'Name', minWidth: 150 },
        { field: 'count', title: 'Count', width: 120 },
        { field: 'lastStatus', title: 'Last Status', width: 120 }
      ]
    case 'hook':
      return [
        { field: 'name', title: 'Name', minWidth: 150 },
        { field: 'count', title: 'Count', width: 120 },
        { field: 'lastStatus', title: 'Last Status', width: 120 },
        { field: 'lastTriggerTime', title: 'Last Trigger Time (μs)', width: 180 }
      ]
    default:
      return []
  }
}

// 判断单元格是否需要报警
const getCellClassName = (val: any): string => {
  // 如果warning开关关闭，不显示任何报警
  if (!showWarning.value) {
    return ''
  }

  const field = val.column.field

  const value = val.row[field]

  // 跳过非数字值
  if (value === '--' || value === undefined || value === null) {
    return ''
  }

  const numValue = typeof value === 'string' ? parseFloat(value) : value
  if (isNaN(numValue)) {
    return ''
  }

  // CPU Load > 70% or packet loss
  if (field === 'loadPercent' && numValue > 70) {
    return 'cell-warning'
  }
  if ((field === 'overflowCount' || field === 'lostFrames') && numValue > 0) {
    return 'cell-warning'
  }

  // Task相关报警

  // Delay > 1ms (1000μs)
  if (field === 'delayTimeMax' && numValue > 1000) {
    return 'cell-warning'
  }

  // TaskLost > 1%
  if (field === 'taskLost' && numValue > 1) {
    return 'cell-warning'
  }

  // Jitter > 1%
  if (field === 'jitter' && numValue > 1) {
    return 'cell-warning'
  }

  //jitterMax > 1%
  if (field === 'jitterMax' && numValue > 1) {
    return 'cell-warning'
  }

  return ''
}

const getGridOptions = (type: CategoryType): VxeGridProps => {
  return {
    size: 'mini',
    border: true,
    showOverflow: true,
    height: height.value - 66, // 减去 toolbar(40px) 和 tabs header(约50px)
    columnConfig: {
      resizable: true
    },
    columns: getColumns(type).map((col) => ({
      ...col,
      slots: { default: `default_${col.field}` }
    })),
    rowConfig: {
      keyField: 'id'
    },
    cellClassName: (val) => getCellClassName(val),
    align: 'center',
    scrollX: {
      enabled: true
    },
    scrollY: {
      enabled: true
    }
  }
}

const globalStart = useGlobalStart()

// 解析变量ID以确定类型和名称
const parseVarId = (id: string) => {
  // Format: OsTrace.{ortiId}.{Type}.{key}.{metric}
  // Example: OsTrace.ECU_1.Task.T_1_0.Status
  const parts = id.split('.')
  if (parts.length == 4) {
    const type = 'cpu' as CategoryType
    const key = parts.slice(0, -1).join('.')
    const metric = parts.at(-1)
    return { type, key, metric, fullId: id }
  } else {
    const type = parts[2].toLowerCase() as CategoryType
    const key = parts.slice(0, -1).join('.')
    const metric = parts.at(-1)

    return { type, key, metric, fullId: id }
  }
}

// 格式化数值
const formatValue = (value: number | string): string => {
  if (typeof value === 'number') {
    if (Number.isInteger(value)) {
      return value.toString()
    }
    return parseFloat(value.toFixed(2)).toString()
  }
  return value
}

// 映射metric名称到字段名
const metricMap: Record<string, string> = {
  LoadPercent: 'loadPercent',
  TotalTime: 'totalTime',
  OverflowCount: 'overflowCount',
  LostFrames: 'lostFrames',
  Status: 'status',
  ActiveCount: 'activeCount',
  StartCount: 'startCount',
  ExecutionTimeMin: 'executionTimeMin',
  ExecutionTimeMax: 'executionTimeMax',
  ExecutionTimeAvg: 'executionTimeAvg',
  ExecutionTimeMaxTs: 'executionTimeMaxTs',
  GetMin: 'getMin',
  GetMax: 'getMax',
  GetAvg: 'getAvg',
  GetMaxTs: 'getMaxTs',
  RtMin: 'rtMin',
  RtMax: 'rtMax',
  RtAvg: 'rtAvg',
  RtMaxTs: 'rtMaxTs',
  ActivationIntervalMin: 'activationIntervalMin',
  ActivationIntervalMax: 'activationIntervalMax',
  ActivationIntervalAvg: 'activationIntervalAvg',
  DelayTimeMin: 'delayTimeMin',
  DelayTimeMax: 'delayTimeMax',
  DelayTimeAvg: 'delayTimeAvg',
  DelayTimeMaxTs: 'delayTimeMaxTs',
  TaskLost: 'taskLost',
  JitterMax: 'jitterMax',
  JitterMin: 'jitterMin',
  Jitter: 'jitter',
  RunCount: 'runCount',
  CallIntervalMin: 'callIntervalMin',
  CallIntervalMax: 'callIntervalMax',
  CallIntervalAvg: 'callIntervalAvg',
  AcquireCount: 'acquireCount',
  ReleaseCount: 'releaseCount',
  HoldTimeMin: 'holdTimeMin',
  HoldTimeMax: 'holdTimeMax',
  HoldTimeAvg: 'holdTimeAvg',
  HoldTimeMaxTs: 'holdTimeMaxTs',
  Count: 'count',
  LastStatus: 'lastStatus',
  LastTriggerTime: 'lastTriggerTime'
}

// 待更新的数据存储
const pendingUpdates = new Map<
  string,
  { value: number | string; parsed: ReturnType<typeof parseVarId> }
>()
let rafId: number | null = null

// 批量更新数据
const flushUpdates = () => {
  rafId = null

  if (isPaused.value || pendingUpdates.size === 0) {
    pendingUpdates.clear()
    return
  }

  // 批量处理所有待更新的数据
  pendingUpdates.forEach(({ value, parsed }, key) => {
    if (!parsed) return

    const { type, key: itemKey, metric } = parsed

    // 查找对应的category
    const category = categoryData.value.find((c) => c.type === type)
    if (!category) return

    // 查找行数据（应该已经由onMounted初始化）
    let row = category.tableData.find((r) => r.id === itemKey)
    if (!row) {
      // 如果没找到，说明可能是动态添加的，创建新行
      row = {
        id: itemKey,
        name: itemKey
      }

      // 根据类型初始化不同字段
      switch (type) {
        case 'cpu':
          Object.assign(row, {
            coreId: 0,
            loadPercent: '--',
            executionTime: '--',
            totalTime: '--',
            overflowCount: 0,
            lostFrames: 0
          })
          break
        case 'task':
          Object.assign(row, {
            status: '--',
            activeCount: 0,
            startCount: 0,
            executionTimeMin: '--',
            executionTimeMax: '--',
            executionTimeAvg: '--',
            getMin: '--',
            getMax: '--',
            getAvg: '--',
            rtMin: '--',
            rtMax: '--',
            rtAvg: '--',
            activationIntervalMin: '--',
            activationIntervalMax: '--',
            activationIntervalAvg: '--',
            delayTimeMin: '--',
            delayTimeMax: '--',
            delayTimeAvg: '--',
            taskLost: '--',
            jitterMax: '--',
            jitterMin: '--',
            jitter: '--'
          })
          break
        case 'isr':
          Object.assign(row, {
            status: '--',
            runCount: 0,
            executionTimeMin: '--',
            executionTimeMax: '--',
            executionTimeAvg: '--',
            callIntervalMin: '--',
            callIntervalMax: '--',
            callIntervalAvg: '--'
          })
          break
        case 'spinlock':
        case 'resource':
          Object.assign(row, {
            status: '--',
            acquireCount: 0,
            releaseCount: 0,
            holdTimeMin: '--',
            holdTimeMax: '--',
            holdTimeAvg: '--'
          })
          break
        case 'service':
          Object.assign(row, {
            count: 0,
            lastStatus: '--'
          })
          break
        case 'hook':
          Object.assign(row, {
            count: 0,
            lastStatus: '--',
            lastTriggerTime: '--'
          })
          break
      }

      category.tableData.push(row)
    }

    // 更新对应的metric值
    const fieldName = metricMap[metric!]
    if (fieldName && row) {
      row[fieldName] = formatValue(value)
    }
  })

  // 清空待更新数据
  pendingUpdates.clear()
}

// 数据更新处理
function dataUpdate({
  key,
  values
}: {
  key: string
  values: [number, { value: number | string; rawValue: number }][]
}) {
  if (isPaused.value || !values || values.length === 0) {
    return
  }

  const latestData = values[values.length - 1]
  const parsed = parseVarId(key)

  if (!parsed) return

  const value = latestData[1].value

  // 存储待更新的数据
  pendingUpdates.set(key, { value, parsed })

  // 如果还没有调度 RAF，则调度一个
  if (rafId === null) {
    rafId = requestAnimationFrame(flushUpdates)
  }
}
watch(globalStart, (newVal) => {
  isPaused.value = false
  if (newVal) {
    initializeData()
  } else {
    if (rafId !== null) {
      cancelAnimationFrame(rafId)
      rafId = null
    }
  }
})

let bindKeys: string[] = []
// 清理旧的事件监听
const cleanupEventListeners = () => {
  bindKeys.forEach((key) => {
    window.logBus.off(key, dataUpdate)
  })
  bindKeys = []
}

// 初始化数据
const initializeData = () => {
  if (!orti.value) return

  // 取消待执行的 RAF
  if (rafId !== null) {
    cancelAnimationFrame(rafId)
    rafId = null
  }

  // 清空待更新数据
  pendingUpdates.clear()

  // 清理旧数据
  categoryData.value.forEach((category) => {
    category.tableData = []
  })

  // 清理旧的事件监听
  cleanupEventListeners()

  const ortiId = orti.value.id
  const getKey = (type: TaskType, id: number, coreId: number): string => {
    const map: Record<TaskType, string> = {
      [TaskType.TASK]: 'Task',
      [TaskType.ISR]: 'ISR',
      [TaskType.RESOURCE]: 'Resource',
      [TaskType.SERVICE]: 'Service',
      [TaskType.HOOK]: 'Hook',
      [TaskType.SPINLOCK]: 'Spinlock',
      [TaskType.LINE]: 'Line',
      [TaskType.RUNABLE]: 'Runable',
      [TaskType.OVERFLOW]: 'Overflow'
    }
    return `${ortiId}.${map[type]}.${type}_${id}_${coreId}`
  }

  // 初始化 CPU Cores 数据
  const cpuCategory = categoryData.value.find((c) => c.type === 'cpu')
  if (cpuCategory && orti.value.coreConfigs) {
    // 获取所有不同的 coreId
    const uniqueCoreIds = new Set<number>()
    orti.value.coreConfigs.forEach((config) => {
      uniqueCoreIds.add(config.coreId)
    })

    // 为每个 core 创建一行
    uniqueCoreIds.forEach((coreId) => {
      const key = `OsTrace.${ortiId}.Core${coreId}`
      const row: any = {
        id: key,
        name: `Core ${coreId}`,
        coreId: coreId,
        loadPercent: '--',
        executionTime: '--',
        totalTime: '--',
        overflowCount: 0,
        lostFrames: 0
      }

      const keys = ['LoadPercent', 'TotalTime', 'OverflowCount', 'LostFrames']
      keys.forEach((xkey) => {
        bindKeys.push(`${key}.${xkey}`)
      })

      cpuCategory.tableData.push(row)
    })
  }

  // 初始化 Tasks 数据
  if (orti.value.coreConfigs) {
    const taskCategory = categoryData.value.find((c) => c.type === 'task')
    if (taskCategory) {
      orti.value.coreConfigs
        .filter((config) => config.type === 0)
        .forEach((taskConfig) => {
          const key = `OsTrace.${getKey(TaskType.TASK, taskConfig.id, taskConfig.coreId)}`

          const row: any = {
            id: key,
            coreId: taskConfig.coreId,
            entityId: taskConfig.id,
            name: taskConfig.name,
            status: '--',
            activeCount: 0,
            startCount: 0,
            executionTimeMin: '--',
            executionTimeMax: '--',
            executionTimeAvg: '--',
            getMin: '--',
            getMax: '--',
            getAvg: '--',
            rtMin: '--',
            rtMax: '--',
            rtAvg: '--',
            activationIntervalMin: '--',
            activationIntervalMax: '--',
            activationIntervalAvg: '--',
            delayTimeMin: '--',
            delayTimeMax: '--',
            delayTimeAvg: '--',
            taskLost: '--',
            jitterMax: '--',
            jitterMin: '--',
            jitter: '--'
          }
          const keys = [
            'Status',
            'ActiveCount',
            'StartCount',
            'ExecutionTimeMin',
            'ExecutionTimeMax',
            'ExecutionTimeAvg',
            'ExecutionTimeMaxTs',
            'GetMin',
            'GetMax',
            'GetAvg',
            'GetMaxTs',
            'RtMin',
            'RtMax',
            'RtAvg',
            'RtMaxTs',
            'ActivationIntervalMin',
            'ActivationIntervalMax',
            'ActivationIntervalAvg',
            'DelayTimeMin',
            'DelayTimeMax',
            'DelayTimeAvg',
            'DelayTimeMaxTs',
            'TaskLost',
            'JitterMax',
            'JitterMin',
            'Jitter'
          ]
          keys.forEach((xkey) => {
            bindKeys.push(`${key}.${xkey}`)
          })
          taskCategory.tableData.push(row)
        })
    }
  }

  // 初始化 ISRs 数据
  if (orti.value.coreConfigs) {
    const isrCategory = categoryData.value.find((c) => c.type === 'isr')
    if (isrCategory) {
      orti.value.coreConfigs
        .filter((config) => config.type === 1) // ISR type
        .forEach((isrConfig) => {
          const key = `OsTrace.${getKey(TaskType.ISR, isrConfig.id, isrConfig.coreId)}`
          const row: any = {
            id: key,
            coreId: isrConfig.coreId,
            entityId: isrConfig.id,
            name: isrConfig.name,
            status: '--',
            runCount: 0,
            executionTimeMin: '--',
            executionTimeMax: '--',
            executionTimeAvg: '--',
            callIntervalMin: '--',
            callIntervalMax: '--',
            callIntervalAvg: '--'
          }
          const keys = [
            'Status',
            'RunCount',
            'ExecutionTimeMin',
            'ExecutionTimeMax',
            'ExecutionTimeAvg',
            'ExecutionTimeMaxTs',
            'CallIntervalMin',
            'CallIntervalMax',
            'CallIntervalAvg'
          ]
          keys.forEach((xkey) => {
            bindKeys.push(`${key}.${xkey}`)
          })
          isrCategory.tableData.push(row)
        })
    }
  }

  // 初始化 Resources 数据
  if (orti.value.resourceConfigs) {
    const resourceCategory = categoryData.value.find((c) => c.type === 'resource')
    if (resourceCategory) {
      orti.value.resourceConfigs.forEach((resourceConfig) => {
        const key = `OsTrace.${getKey(TaskType.RESOURCE, resourceConfig.id, resourceConfig.coreId)}`
        const row: any = {
          id: key,
          coreId: resourceConfig.coreId,
          entityId: resourceConfig.id,
          name: resourceConfig.name,
          status: '--',
          acquireCount: 0,
          releaseCount: 0,
          holdTimeMin: '--',
          holdTimeMax: '--',
          holdTimeAvg: '--'
        }
        resourceCategory.tableData.push(row)
        const keys = [
          'Status',
          'AcquireCount',
          'ReleaseCount',
          'HoldTimeMin',
          'HoldTimeMax',
          'HoldTimeAvg',
          'HoldTimeMaxTs'
        ]
        keys.forEach((xkey) => {
          bindKeys.push(`${key}.${xkey}`)
        })
      })
    }
  }

  // 初始化 Services 数据
  if (orti.value.serviceConfigs) {
    const serviceCategory = categoryData.value.find((c) => c.type === 'service')
    if (serviceCategory) {
      orti.value.serviceConfigs.forEach((serviceConfig) => {
        const key = `OsTrace.${getKey(TaskType.SERVICE, serviceConfig.id, 0)}`
        const row: any = {
          id: key,
          name: serviceConfig.name,
          count: 0,
          lastStatus: '--'
        }
        serviceCategory.tableData.push(row)
        const keys = ['Count', 'LastStatus']
        keys.forEach((xkey) => {
          bindKeys.push(`${key}.${xkey}`)
        })
      })
    }
  }

  // 初始化 Hooks 数据
  if (orti.value.hostConfigs) {
    const hookCategory = categoryData.value.find((c) => c.type === 'hook')
    if (hookCategory) {
      orti.value.hostConfigs.forEach((hookConfig) => {
        const key = `OsTrace.${getKey(TaskType.HOOK, hookConfig.id, 0)}`
        const row: any = {
          id: key,
          name: hookConfig.name,
          count: 0,
          lastStatus: '--',
          lastTriggerTime: '--'
        }
        hookCategory.tableData.push(row)
        const keys = ['Count', 'LastStatus', 'LastTriggerTime']
        keys.forEach((xkey) => {
          bindKeys.push(`${key}.${xkey}`)
        })
      })
    }
  }

  // 监听所有OsTrace相关的变量
  bindKeys.forEach((key) => {
    window.logBus.on(key, dataUpdate)
  })
}

watchEffect(() => {
  initializeData()
})

// Export to Excel function
const exportToExcel = async () => {
  const loadingInstance = ElLoading.service({
    lock: true,
    text: 'Exporting to Excel...',
    background: 'rgba(0, 0, 0, 0.7)'
  })

  try {
    const workbook = new ExcelJS.Workbook()

    // Export each category as a separate sheet
    categoryData.value.forEach((category) => {
      const worksheet = workbook.addWorksheet(category.label)

      // Get columns for this category
      const columns = getColumns(category.type)

      // Define worksheet columns
      worksheet.columns = columns.map((col) => ({
        header: col.title,
        key: col.field,
        width: (col.width || col.minWidth || 100) / 8 // Convert px to Excel width units
      }))

      // Add data rows
      category.tableData.forEach((row) => {
        const rowData: any = {}
        columns.forEach((col) => {
          rowData[col.field] = row[col.field]
        })
        worksheet.addRow(rowData)
      })

      // Style the header row
      worksheet.getRow(1).font = { bold: true }
      worksheet.getRow(1).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFE0E0E0' }
      }

      // Apply alignment to all cells
      worksheet.eachRow((row, rowNumber) => {
        row.eachCell((cell) => {
          cell.alignment = { vertical: 'middle', horizontal: 'center' }
        })
      })
    })

    // Generate and download the file
    const buffer = await workbook.xlsx.writeBuffer()
    const blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    })
    const url = window.URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    const timestamp = new Date().toISOString().slice(0, 19).replace(/:/g, '-')
    a.download = `ostrace_data_${timestamp}.xlsx`
    document.body.appendChild(a)
    a.click()
    window.URL.revokeObjectURL(url)
    document.body.removeChild(a)
  } catch (error) {
    console.error('Error exporting to Excel:', error)
  } finally {
    loadingInstance.close()
  }
}

onUnmounted(() => {
  // 取消待执行的 RAF
  if (rafId !== null) {
    cancelAnimationFrame(rafId)
    rafId = null
  }

  // 清空待更新数据
  pendingUpdates.clear()

  // 解除所有事件监听
  cleanupEventListeners()
})
</script>
<style scoped>
.ostrace-table {
  height: v-bind(height + 'px');
  display: flex;
  flex-direction: column;
  width: 100%;
}

.toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;

  padding-left: 5px;
  padding: 1px;
}

.pause-active {
  box-shadow: inset 0 0 4px var(--el-color-info-light-5);
  border-radius: 4px;
  background-color: rgba(0, 0, 0, 0.05);
}

.main {
  flex: 1;
  overflow: hidden;
  position: relative;
}

.category-table {
  width: 100%;
}

.border-bottom {
  border-bottom: solid 1px var(--el-border-color);
  background-color: var(--el-background-color);
}
</style>
<style>
.category-tabs {
  .el-tabs__content {
    padding: 0px !important;
  }
}
</style>
<style lang="scss" scoped>
::v-deep(.vxe-table .vxe-body--column.cell-warning) {
  background-color: var(--el-color-warning-light-3);
}
.jump-cell {
  color: var(--el-color-primary);
  text-decoration: underline;
  cursor: pointer;
}
.jump-cell:hover {
  font-weight: 600;
}
</style>
