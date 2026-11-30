<template>
  <el-dialog
    :model-value="visible"
    title="OS Trace Timing Analysis (T1 / SystemView)"
    width="780px"
    align-center
    :append-to="appendTo"
    @update:model-value="$emit('update:visible', $event)"
  >
    <el-tabs v-model="activeTab" size="small">
      <!-- 1. Distribution: Histogram + Scatter Plot -->
      <el-tab-pane label="Distribution" name="distribution">
        <div class="dist-toolbar">
          <el-select
            v-model="selectedEntityKey"
            size="small"
            placeholder="Select Task / ISR"
            style="width: 240px"
            filterable
            @change="requestDist"
          >
            <el-option
              v-for="e in entities"
              :key="e.key"
              :label="`${e.name} (Core ${e.coreId})`"
              :value="e.key"
            />
          </el-select>
          <el-select
            v-model="selectedMetric"
            size="small"
            style="width: 110px"
            @change="requestDist"
          >
            <el-option label="CET" value="CET" />
            <el-option label="GET" value="GET" />
            <el-option label="RT" value="RT" />
            <el-option label="IPT (Delay)" value="IPT" />
          </el-select>
          <el-button size="small" type="primary" @click="requestDist">Refresh</el-button>
        </div>

        <div v-if="distribution && distribution.count > 0" class="dist-stats">
          <el-tag size="small" type="info">Count: {{ distribution.count }}</el-tag>
          <el-tag size="small">Min: {{ distribution.minUs }}us</el-tag>
          <el-tag size="small">Avg: {{ distribution.avgUs }}us</el-tag>
          <el-tag size="small">P50: {{ distribution.p50Us }}us</el-tag>
          <el-tag size="small" type="warning">P95: {{ distribution.p95Us }}us</el-tag>
          <el-tag size="small" type="warning">P99: {{ distribution.p99Us }}us</el-tag>
          <el-tag size="small" type="danger">Max: {{ distribution.maxUs }}us</el-tag>
        </div>
        <div v-else class="empty-hint">No completed instances for selected Task/ISR & metric.</div>

        <div class="canvas-grid">
          <div class="canvas-box">
            <div class="canvas-title">Histogram (Duration us vs Count)</div>
            <canvas ref="histCanvasRef" width="350" height="190"></canvas>
          </div>
          <div class="canvas-box">
            <div class="canvas-title">Scatter (Click outlier dot to jump on timeline)</div>
            <canvas
              ref="scatterCanvasRef"
              width="350"
              height="190"
              style="cursor: crosshair"
              @click="onScatterClick"
            ></canvas>
          </div>
        </div>
      </el-tab-pane>

      <!-- 2. Timing Constraints & Violations -->
      <el-tab-pane :label="`Constraints (${violations.length})`" name="constraints">
        <div class="constraint-form">
          <el-select
            v-model="newConstraintEntity"
            size="small"
            placeholder="Task / ISR"
            style="width: 180px"
            filterable
          >
            <el-option
              v-for="e in entities"
              :key="e.key"
              :label="`${e.name} (C${e.coreId})`"
              :value="e.key"
            />
          </el-select>
          <el-input-number
            v-model="newMaxCet"
            size="small"
            :min="0"
            :controls="false"
            placeholder="Max CET us"
            style="width: 95px"
          />
          <el-input-number
            v-model="newMaxRt"
            size="small"
            :min="0"
            :controls="false"
            placeholder="Max RT us"
            style="width: 95px"
          />
          <el-input-number
            v-model="newDeadline"
            size="small"
            :min="0"
            :controls="false"
            placeholder="Deadline us"
            style="width: 95px"
          />
          <el-input-number
            v-model="newMaxIpt"
            size="small"
            :min="0"
            :controls="false"
            placeholder="Max IPT us"
            style="width: 95px"
          />
          <el-button size="small" type="primary" @click="addConstraint">Add</el-button>
        </div>

        <el-table :data="constraints" size="small" max-height="130" border style="margin-top: 8px">
          <el-table-column prop="name" label="Entity" min-width="140" />
          <el-table-column prop="maxCetUs" label="Max CET (us)" width="105" />
          <el-table-column prop="maxRtUs" label="Max RT (us)" width="100" />
          <el-table-column prop="deadlineUs" label="Deadline (us)" width="105" />
          <el-table-column prop="maxIptUs" label="Max IPT (us)" width="100" />
          <el-table-column label="Op" width="70">
            <template #default="{ $index }">
              <el-button link type="danger" size="small" @click="removeConstraint($index)">
                Del
              </el-button>
            </template>
          </el-table-column>
        </el-table>

        <div class="canvas-title" style="margin-top: 10px">
          Detected Violations (Click row to jump)
        </div>
        <el-table
          :data="violations"
          size="small"
          max-height="160"
          border
          @row-click="onViolationClick"
        >
          <el-table-column prop="name" label="Entity" min-width="130" />
          <el-table-column prop="metric" label="Metric" width="85" />
          <el-table-column label="Actual (us)" width="100">
            <template #default="{ row }">
              <span style="color: var(--el-color-danger); font-weight: 600">
                {{ row.actualUs.toFixed(1) }}
              </span>
            </template>
          </el-table-column>
          <el-table-column prop="limitUs" label="Limit (us)" width="90" />
          <el-table-column label="Start (us)" width="120">
            <template #default="{ row }">{{ Math.round(row.startUs) }}</template>
          </el-table-column>
        </el-table>
      </el-tab-pane>

      <!-- 3. Instance Preemption & RT Attribution -->
      <el-tab-pane label="RT Attribution" name="attribution">
        <div v-if="attribution" class="attr-panel">
          <div class="dist-stats">
            <el-tag size="small" type="info"
              >{{ attribution.taskName }} (Core {{ attribution.coreId }})</el-tag
            >
            <el-tag size="small" type="danger">RT: {{ attribution.rtUs }}us</el-tag>
            <el-tag size="small" type="success">CET (Own): {{ attribution.cetUs }}us</el-tag>
            <el-tag size="small" type="warning">IPT: {{ attribution.iptUs }}us</el-tag>
            <el-tag size="small">Wait: {{ attribution.waitUs }}us</el-tag>
            <el-tag size="small" type="danger">Preempted: {{ attribution.preemptedUs }}us</el-tag>
          </div>

          <div v-if="attribution.rtUs > 0" class="stacked-bar">
            <div
              class="seg seg-ipt"
              :style="{ width: pct(attribution.iptUs, attribution.rtUs) }"
              :title="`IPT: ${attribution.iptUs}us`"
            />
            <div
              class="seg seg-cet"
              :style="{ width: pct(attribution.cetUs, attribution.rtUs) }"
              :title="`CET: ${attribution.cetUs}us`"
            />
            <div
              class="seg seg-preempt"
              :style="{ width: pct(attribution.preemptedUs, attribution.rtUs) }"
              :title="`Preempted: ${attribution.preemptedUs}us`"
            />
            <div
              class="seg seg-wait"
              :style="{ width: pct(attribution.waitUs, attribution.rtUs) }"
              :title="`Wait: ${attribution.waitUs}us`"
            />
          </div>

          <el-table
            :data="attribution.preemptors"
            size="small"
            max-height="200"
            border
            style="margin-top: 10px"
          >
            <el-table-column prop="name" label="Preemptor (ISR / Task)" min-width="180" />
            <el-table-column prop="count" label="Preemptions" width="110" />
            <el-table-column prop="durationUs" label="Total Time (us)" width="130" />
            <el-table-column label="Share of RT" width="110">
              <template #default="{ row }">
                {{
                  attribution.rtUs > 0
                    ? ((row.durationUs / attribution.rtUs) * 100).toFixed(1) + '%'
                    : '--'
                }}
              </template>
            </el-table-column>
          </el-table>
        </div>
        <div v-else class="empty-hint">
          Click any Task execution block on the timeline to inspect its RT & preemption breakdown.
        </div>
      </el-tab-pane>
    </el-tabs>
  </el-dialog>
</template>

<script lang="ts" setup>
import { ref, watch, nextTick } from 'vue'
import type { TaskType, TimingConstraint } from 'nodeCan/osEvent'
import type { ConstraintViolation, DistributionResult, InstanceAttribution } from './timingAnalyzer'

export interface AnalysisEntityOption {
  key: string
  coreId: number
  type: TaskType
  id: number
  name: string
}

const props = defineProps<{
  visible: boolean
  appendTo?: string
  entities: AnalysisEntityOption[]
  distribution: DistributionResult | null
  constraints: TimingConstraint[]
  violations: ConstraintViolation[]
  attribution: InstanceAttribution | null
  initialTab?: 'distribution' | 'constraints' | 'attribution'
}>()

const emit = defineEmits<{
  (e: 'update:visible', val: boolean): void
  (
    e: 'request-distribution',
    payload: { coreId: number; type: TaskType; id: number; metric: 'CET' | 'GET' | 'RT' | 'IPT' }
  ): void
  (e: 'update-constraints', constraints: TimingConstraint[]): void
  (e: 'jump-to', payload: { coreId: number; type: TaskType; id: number; tsUs: number }): void
}>()

const activeTab = ref<'distribution' | 'constraints' | 'attribution'>('distribution')
const selectedEntityKey = ref<string>('')
const selectedMetric = ref<'CET' | 'GET' | 'RT' | 'IPT'>('CET')

const newConstraintEntity = ref<string>('')
const newMaxCet = ref<number | undefined>(undefined)
const newMaxRt = ref<number | undefined>(undefined)
const newDeadline = ref<number | undefined>(undefined)
const newMaxIpt = ref<number | undefined>(undefined)

const histCanvasRef = ref<HTMLCanvasElement | null>(null)
const scatterCanvasRef = ref<HTMLCanvasElement | null>(null)

let scatterPlotMeta: {
  minTs: number
  maxTs: number
  maxDur: number
  padL: number
  padR: number
  padT: number
  padB: number
} | null = null

watch(
  () => props.visible,
  (v) => {
    if (v) {
      if (props.initialTab) activeTab.value = props.initialTab
      if (!selectedEntityKey.value && props.entities.length > 0) {
        selectedEntityKey.value = props.entities[0].key
        requestDist()
      } else if (props.distribution) {
        nextTick(drawCharts)
      }
    }
  }
)

watch(
  () => props.distribution,
  () => {
    nextTick(drawCharts)
  }
)

function requestDist() {
  const ent = props.entities.find((e) => e.key === selectedEntityKey.value)
  if (!ent) return
  emit('request-distribution', {
    coreId: ent.coreId,
    type: ent.type,
    id: ent.id,
    metric: selectedMetric.value
  })
}

function addConstraint() {
  const ent = props.entities.find((e) => e.key === newConstraintEntity.value)
  if (!ent) return
  if (!newMaxCet.value && !newMaxRt.value && !newDeadline.value && !newMaxIpt.value) return
  const next = [
    ...props.constraints.filter(
      (c) => !(c.coreId === ent.coreId && c.type === ent.type && c.id === ent.id)
    ),
    {
      coreId: ent.coreId,
      type: ent.type,
      id: ent.id,
      name: ent.name,
      maxCetUs: newMaxCet.value || undefined,
      maxRtUs: newMaxRt.value || undefined,
      deadlineUs: newDeadline.value || undefined,
      maxIptUs: newMaxIpt.value || undefined
    }
  ]
  emit('update-constraints', next)
}

function removeConstraint(index: number) {
  const next = props.constraints.slice()
  next.splice(index, 1)
  emit('update-constraints', next)
}

function onViolationClick(row: ConstraintViolation) {
  emit('jump-to', {
    coreId: row.coreId,
    type: row.type,
    id: row.entityId,
    tsUs: row.startUs
  })
}

function pct(part: number, total: number): string {
  if (total <= 0) return '0%'
  return `${Math.min(100, Math.max(0, (part / total) * 100)).toFixed(1)}%`
}

function drawCharts() {
  const dist = props.distribution
  if (!dist || dist.count === 0) return

  // 1. Histogram
  const hc = histCanvasRef.value
  if (hc) {
    const ctx = hc.getContext('2d')
    if (ctx) {
      const w = hc.width
      const h = hc.height
      ctx.clearRect(0, 0, w, h)
      const padL = 36
      const padR = 10
      const padT = 10
      const padB = 24
      const plotW = w - padL - padR
      const plotH = h - padT - padB
      const maxCount = Math.max(1, ...dist.buckets.map((b) => b.count))
      const barW = plotW / Math.max(1, dist.buckets.length)

      ctx.strokeStyle = '#909399'
      ctx.beginPath()
      ctx.moveTo(padL, padT)
      ctx.lineTo(padL, padT + plotH)
      ctx.lineTo(padL + plotW, padT + plotH)
      ctx.stroke()

      ctx.fillStyle = '#409EFF'
      dist.buckets.forEach((b, i) => {
        const bh = (b.count / maxCount) * plotH
        ctx.fillRect(padL + i * barW + 1, padT + plotH - bh, Math.max(2, barW - 2), bh)
      })

      ctx.fillStyle = '#606266'
      ctx.font = '10px sans-serif'
      ctx.fillText(`${dist.minUs}us`, padL, h - 6)
      ctx.fillText(`${dist.maxUs}us`, padL + plotW - 44, h - 6)
      ctx.fillText(`${maxCount}`, 4, padT + 10)
    }
  }

  // 2. Scatter plot
  const sc = scatterCanvasRef.value
  if (sc && dist.points.length > 0) {
    const ctx = sc.getContext('2d')
    if (ctx) {
      const w = sc.width
      const h = sc.height
      ctx.clearRect(0, 0, w, h)
      const padL = 42
      const padR = 10
      const padT = 10
      const padB = 24
      const plotW = w - padL - padR
      const plotH = h - padT - padB

      const minTs = dist.points[0].tsUs
      const maxTs = Math.max(minTs + 1, dist.points[dist.points.length - 1].tsUs)
      const maxDur = Math.max(1, dist.maxUs)
      scatterPlotMeta = { minTs, maxTs, maxDur, padL, padR, padT, padB }

      ctx.strokeStyle = '#909399'
      ctx.beginPath()
      ctx.moveTo(padL, padT)
      ctx.lineTo(padL, padT + plotH)
      ctx.lineTo(padL + plotW, padT + plotH)
      ctx.stroke()

      // P95 reference line
      const p95Y = padT + plotH - (dist.p95Us / maxDur) * plotH
      ctx.strokeStyle = '#E6A23C'
      ctx.setLineDash([4, 3])
      ctx.beginPath()
      ctx.moveTo(padL, p95Y)
      ctx.lineTo(padL + plotW, p95Y)
      ctx.stroke()
      ctx.setLineDash([])

      for (const pt of dist.points) {
        const x = padL + ((pt.tsUs - minTs) / (maxTs - minTs)) * plotW
        const y = padT + plotH - (pt.durationUs / maxDur) * plotH
        ctx.fillStyle = pt.durationUs >= dist.p95Us ? '#F56C6C' : '#409EFF'
        ctx.fillRect(x - 1.5, y - 1.5, 3, 3)
      }

      ctx.fillStyle = '#606266'
      ctx.font = '10px sans-serif'
      ctx.fillText(`${maxDur.toFixed(0)}us`, 2, padT + 10)
      ctx.fillText('0', 18, padT + plotH)
      ctx.fillText('Time ->', padL + plotW / 2 - 18, h - 6)
    }
  }
}

function onScatterClick(e: MouseEvent) {
  const dist = props.distribution
  const sc = scatterCanvasRef.value
  const ent = props.entities.find((x) => x.key === selectedEntityKey.value)
  if (!dist || !sc || !ent || !scatterPlotMeta || dist.points.length === 0) return

  const rect = sc.getBoundingClientRect()
  const mx = ((e.clientX - rect.left) / rect.width) * sc.width
  const my = ((e.clientY - rect.top) / rect.height) * sc.height
  const { minTs, maxTs, maxDur, padL, padR, padT, padB } = scatterPlotMeta
  const plotW = sc.width - padL - padR
  const plotH = sc.height - padT - padB

  let nearest = dist.points[0]
  let bestDist2 = Infinity
  for (const pt of dist.points) {
    const px = padL + ((pt.tsUs - minTs) / (maxTs - minTs)) * plotW
    const py = padT + plotH - (pt.durationUs / maxDur) * plotH
    const d2 = (px - mx) * (px - mx) + (py - my) * (py - my)
    if (d2 < bestDist2) {
      bestDist2 = d2
      nearest = pt
    }
  }
  emit('jump-to', {
    coreId: ent.coreId,
    type: ent.type,
    id: ent.id,
    tsUs: nearest.tsUs
  })
}
</script>

<style scoped>
.dist-toolbar,
.constraint-form {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.dist-stats {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin: 10px 0;
}
.canvas-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.canvas-box {
  border: 1px solid var(--el-border-color);
  border-radius: 4px;
  padding: 6px;
}
.canvas-title {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-bottom: 4px;
}
.empty-hint {
  color: var(--el-text-color-secondary);
  font-size: 12px;
  padding: 16px 0;
  text-align: center;
}
.stacked-bar {
  display: flex;
  height: 18px;
  width: 100%;
  border-radius: 3px;
  overflow: hidden;
  border: 1px solid var(--el-border-color);
}
.seg {
  height: 100%;
}
.seg-ipt {
  background: #e6a23c;
}
.seg-cet {
  background: #67c23a;
}
.seg-preempt {
  background: #f56c6c;
}
.seg-wait {
  background: #909399;
}
</style>
