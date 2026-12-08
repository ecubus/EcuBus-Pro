<template>
  <div style="padding: 20px; min-width: 600px">
    <el-form
      ref="ruleFormRef"
      :model="data"
      label-width="150px"
      :rules="rules"
      size="small"
      hide-required-asterisk
      :disabled="globalStart"
    >
      <el-divider content-position="left">{{ i18next.t('uds.xcp.sections.general') }}</el-divider>
      <el-form-item :label="i18next.t('uds.xcp.labels.name')" prop="name">
        <el-input v-model="data.name" />
      </el-form-item>
      <el-form-item :label="i18next.t('uds.xcp.labels.transport')" prop="transport">
        <el-input
          v-if="data.transport === 'can'"
          :model-value="i18next.t('uds.xcp.tree.can')"
          disabled
        />
        <el-select v-else v-model="data.transport">
          <el-option :label="i18next.t('uds.xcp.tree.udp')" value="udp" />
          <el-option :label="i18next.t('uds.xcp.tree.tcp')" value="tcp" />
        </el-select>
      </el-form-item>
      <el-form-item :label="i18next.t('uds.xcp.labels.timeout')" prop="timeout">
        <el-input-number v-model="data.timeout" :min="1" :max="600000" controls-position="right" />
      </el-form-item>

      <template v-if="data.transport === 'can'">
        <el-divider content-position="left">{{ i18next.t('uds.xcp.sections.can') }}</el-divider>
        <el-form-item :label="i18next.t('uds.xcp.labels.device')" prop="device">
          <el-select
            v-model="data.device"
            clearable
            :placeholder="i18next.t('uds.xcp.placeholders.selectDevice')"
          >
            <el-option
              v-for="item in canDevices"
              :key="item.id"
              :label="item.name"
              :value="item.name"
            >
              <span style="float: left">{{ item.name }}</span>
              <span style="float: right; color: var(--el-text-color-secondary); font-size: 13px">
                {{ item.vendor.toUpperCase() }}
              </span>
            </el-option>
          </el-select>
        </el-form-item>
        <el-form-item label-width="0">
          <el-col :span="12">
            <el-form-item :label="i18next.t('uds.xcp.labels.canIdCmd')" prop="canIdCmd">
              <el-input v-model="canIdCmdText" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item :label="i18next.t('uds.xcp.labels.canIdResp')" prop="canIdResp">
              <el-input v-model="canIdRespText" />
            </el-form-item>
          </el-col>
        </el-form-item>
        <el-form-item label-width="0">
          <el-col :span="6">
            <el-form-item :label="i18next.t('uds.xcp.labels.extended')" prop="extended">
              <el-checkbox v-model="data.extended" />
            </el-form-item>
          </el-col>
          <el-col :span="6">
            <el-form-item :label="i18next.t('uds.xcp.labels.canfd')" prop="canfd">
              <el-checkbox v-model="data.canfd" />
            </el-form-item>
          </el-col>
          <el-col :span="6">
            <el-form-item :label="i18next.t('uds.xcp.labels.brs')" prop="brs">
              <el-checkbox v-model="data.brs" :disabled="!data.canfd" />
            </el-form-item>
          </el-col>
          <el-col :span="6">
            <el-form-item :label="i18next.t('uds.xcp.labels.padding')" prop="padding">
              <el-checkbox v-model="data.padding" />
            </el-form-item>
          </el-col>
        </el-form-item>
        <el-form-item label-width="0">
          <el-col :span="12">
            <el-form-item :label="i18next.t('uds.xcp.labels.paddingValue')" prop="paddingValue">
              <el-input v-model="paddingValueText" :disabled="!data.padding" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item :label="i18next.t('uds.xcp.labels.dlc')" prop="dlc">
              <el-input-number
                v-model="data.dlc"
                :min="1"
                :max="maxDlc"
                controls-position="right"
              />
            </el-form-item>
          </el-col>
        </el-form-item>
      </template>

      <template v-else>
        <el-divider content-position="left">{{
          i18next.t('uds.xcp.sections.ethernet')
        }}</el-divider>
        <el-form-item :label="i18next.t('uds.xcp.labels.device')" prop="device">
          <el-select
            v-model="data.device"
            clearable
            :placeholder="i18next.t('uds.xcp.placeholders.selectEthernetDevice')"
          >
            <el-option
              v-for="item in ethDevices"
              :key="item.id"
              :label="item.name"
              :value="item.name"
            />
          </el-select>
        </el-form-item>
        <el-form-item label-width="0">
          <el-col :span="12">
            <el-form-item :label="i18next.t('uds.xcp.labels.ip')" prop="ip">
              <el-input v-model="data.ip" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item :label="i18next.t('uds.xcp.labels.port')" prop="port">
              <el-input-number
                v-model="data.port"
                :min="1"
                :max="65535"
                controls-position="right"
              />
            </el-form-item>
          </el-col>
        </el-form-item>
      </template>

      <el-divider content-position="left">{{ i18next.t('uds.xcp.sections.a2l') }}</el-divider>
      <el-form-item :label="i18next.t('uds.xcp.labels.a2lFile')" prop="a2lFile">
        <div class="a2l-row">
          <el-input
            v-model="data.a2lFile"
            clearable
            :placeholder="i18next.t('uds.xcp.placeholders.a2lFile')"
          />
          <el-button :disabled="globalStart" @click="browseA2l">
            {{ i18next.t('uds.xcp.actions.browseA2l') }}
          </el-button>
          <el-button
            :loading="a2lBusy"
            :disabled="globalStart || !data.a2lFile?.trim()"
            @click="parseA2l"
          >
            {{ i18next.t('uds.xcp.actions.parseA2l') }}
          </el-button>
          <el-button :disabled="!data.a2lFile?.trim()" @click="openA2lViewer">
            {{ i18next.t('uds.xcp.actions.viewA2l') }}
          </el-button>
        </div>
      </el-form-item>
      <el-alert
        v-if="a2lSummaryText"
        :type="a2lHasWarnings ? 'warning' : 'info'"
        :closable="false"
        style="margin-bottom: 12px"
      >
        <pre class="probe-detail">{{ a2lSummaryText }}</pre>
      </el-alert>

      <el-divider content-position="left">{{ i18next.t('uds.xcp.sections.daq') }}</el-divider>
      <el-form-item :label="i18next.t('uds.xcp.labels.daqEvent')" prop="daqEvent">
        <el-select v-model="data.daqEvent" clearable filterable>
          <el-option
            v-for="ev in data.daqEvents"
            :key="`${ev.source}-${ev.channel}`"
            :label="`${ev.channel}: ${ev.name}`"
            :value="ev.channel"
          />
        </el-select>
      </el-form-item>
    </el-form>

    <el-alert
      v-if="hasValidationError"
      type="warning"
      :closable="false"
      :title="i18next.t('uds.xcp.validation.unsavedChanges')"
      style="margin-bottom: 12px"
    />

    <div class="actions">
      <el-button type="primary" size="small" :loading="busy" :disabled="globalStart" @click="probe">
        {{ i18next.t('uds.xcp.actions.probe') }}
      </el-button>
    </div>
    <el-alert v-if="resultText" type="success" :closable="false">
      <pre class="probe-detail">{{ resultText }}</pre>
    </el-alert>
  </div>
</template>

<script lang="ts" setup>
import { computed, inject, nextTick, onBeforeMount, onUnmounted, ref, watch } from 'vue'
import type { FormInstance, FormRules } from 'element-plus'
import { ElMessage } from 'element-plus'
import { cloneDeep } from 'lodash'
import i18next from 'i18next'
import { useDataStore } from '@r/stores/data'
import { useProjectStore } from '@r/stores/project'
import { useGlobalStart } from '@r/stores/runtime'
import type { Layout } from '../layout'
import type { A2lParsePreview } from 'nodeCan/a2l'
import {
  defaultXcpConnection,
  mergeDaqEvents,
  validateXcpConnection,
  type XcpConnectionConfig,
  type XcpDaqEvent
} from 'nodeCan/xcpConfig'

const HEX_PATTERN = /^(0[xX][0-9a-fA-F]+|[0-9a-fA-F]+)$/

const props = defineProps<{ index: string; height: number }>()
const emit = defineEmits<{ change: [id: string, name: string] }>()

const db = useDataStore()
const project = useProjectStore()
const globalStart = useGlobalStart()
const layout = inject<Layout | undefined>('layout', undefined)
const ruleFormRef = ref<FormInstance>()
const data = ref<XcpConnectionConfig>(defaultXcpConnection({ id: props.index, name: '' }))
const canIdCmdText = ref('')
const canIdRespText = ref('')
const paddingValueText = ref('')
const busy = ref(false)
const a2lBusy = ref(false)
const resultText = ref('')
const a2lSummaryText = ref('')
const a2lHasWarnings = ref(false)
const hasValidationError = ref(false)

let isLoading = false
let unmounted = false
let probeToken = 0
let a2lToken = 0

const maxDlc = computed(() => (data.value.canfd ? 64 : 8))

const canDevices = computed(() => {
  const list: { id: string; name: string; vendor: string }[] = []
  for (const device of Object.values(db.devices)) {
    if (device.type === 'can' && device.canDevice?.name) {
      list.push({
        id: device.canDevice.id,
        name: device.canDevice.name,
        vendor: device.canDevice.vendor
      })
    }
  }
  return list
})

const ethDevices = computed(() => {
  const list: { id: string; name: string }[] = []
  for (const device of Object.values(db.devices)) {
    if (device.type === 'eth' && device.ethDevice?.name) {
      list.push({ id: device.ethDevice.id, name: device.ethDevice.name })
    }
  }
  return list
})

function hex(value: number): string {
  return '0x' + (value >>> 0).toString(16)
}

function parseHex(text: string): number | null {
  const raw = String(text).trim()
  if (!HEX_PATTERN.test(raw)) return null
  const value = parseInt(raw, 16)
  return Number.isSafeInteger(value) && value >= 0 ? value : null
}

const rules = computed<FormRules>(() => ({
  name: [{ required: true, trigger: ['change', 'blur'], validator: nameCheck }],
  timeout: [{ required: true, trigger: 'change', validator: timeoutCheck }],
  device: [
    {
      required: data.value.transport === 'can',
      trigger: 'change',
      validator: deviceCheck
    }
  ],
  canIdCmd: [{ trigger: ['change', 'blur'], validator: idCheck }],
  canIdResp: [{ trigger: ['change', 'blur'], validator: idCheck }],
  paddingValue: [{ trigger: ['change', 'blur'], validator: paddingCheck }],
  dlc: [{ trigger: 'change', validator: dlcCheck }],
  brs: [{ trigger: 'change', validator: brsCheck }],
  ip: [{ trigger: ['change', 'blur'], validator: ipCheck }],
  port: [{ trigger: 'change', validator: portCheck }],
  daqEvent: [{ trigger: 'change', validator: daqCheck }]
}))

function nameCheck(_rule: unknown, value: string, callback: (err?: Error) => void) {
  if (!value || !value.trim()) {
    callback(new Error(i18next.t('uds.xcp.validation.nameRequired')))
    return
  }
  const dup = Object.values(db.xcp ?? {}).some(
    (item) => item.name === value && item.id !== data.value.id
  )
  if (dup) callback(new Error(i18next.t('uds.xcp.validation.nameExists')))
  else callback()
}

function timeoutCheck(_rule: unknown, value: number, callback: (err?: Error) => void) {
  if (!Number.isInteger(value) || value < 1 || value > 600000) {
    callback(new Error(i18next.t('uds.xcp.validation.timeout')))
  } else callback()
}

function deviceCheck(_rule: unknown, value: string, callback: (err?: Error) => void) {
  if (data.value.transport === 'can' && (!value || !value.trim())) {
    callback(new Error(i18next.t('uds.xcp.validation.deviceRequired')))
  } else callback()
}

function idCheck(rule: { field?: string }, _value: number, callback: (err?: Error) => void) {
  if (data.value.transport !== 'can') {
    callback()
    return
  }
  const text = rule.field === 'canIdCmd' ? canIdCmdText.value : canIdRespText.value
  const parsed = parseHex(text)
  if (parsed === null) {
    callback(new Error(i18next.t('uds.xcp.validation.hexInvalid')))
    return
  }
  const maxId = data.value.extended ? 0x1fffffff : 0x7ff
  if (parsed < 0 || parsed > maxId) {
    callback(
      new Error(i18next.t('uds.xcp.validation.canIdRange', { max: '0x' + maxId.toString(16) }))
    )
    return
  }
  const otherText = rule.field === 'canIdCmd' ? canIdRespText.value : canIdCmdText.value
  const otherParsed = parseHex(otherText)
  if (otherParsed !== null && parsed === otherParsed) {
    callback(new Error(i18next.t('uds.xcp.validation.canIdDiffer')))
    return
  }
  callback()
}

function paddingCheck(_rule: unknown, _value: number, callback: (err?: Error) => void) {
  if (data.value.transport !== 'can' || !data.value.padding) {
    callback()
    return
  }
  const parsed = parseHex(paddingValueText.value)
  if (parsed === null) {
    callback(new Error(i18next.t('uds.xcp.validation.hexInvalid')))
    return
  }
  if (parsed < 0 || parsed > 255) {
    callback(new Error(i18next.t('uds.xcp.validation.paddingValue')))
  } else callback()
}

function dlcCheck(_rule: unknown, value: number, callback: (err?: Error) => void) {
  if (data.value.transport !== 'can') {
    callback()
    return
  }
  const limit = maxDlc.value
  if (!Number.isInteger(value) || value < 1 || value > limit) {
    callback(new Error(i18next.t('uds.xcp.validation.dlc', { max: limit })))
  } else callback()
}

function brsCheck(_rule: unknown, _value: boolean, callback: (err?: Error) => void) {
  if (data.value.brs && !data.value.canfd) callback(new Error(i18next.t('uds.xcp.validation.brs')))
  else callback()
}

function ipCheck(_rule: unknown, value: string, callback: (err?: Error) => void) {
  if (data.value.transport === 'can') {
    callback()
    return
  }
  if (!value || !/^[A-Za-z0-9._:-]+$/.test(value)) {
    callback(new Error(i18next.t('uds.xcp.validation.ip')))
  } else callback()
}

function portCheck(_rule: unknown, value: number, callback: (err?: Error) => void) {
  if (data.value.transport === 'can') {
    callback()
    return
  }
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    callback(new Error(i18next.t('uds.xcp.validation.port')))
  } else callback()
}

function daqCheck(_rule: unknown, value: number | undefined, callback: (err?: Error) => void) {
  if (value != null && (!Number.isInteger(value) || value < 0)) {
    callback(new Error(i18next.t('uds.xcp.validation.daqEvent')))
  } else callback()
}

function hasValidHexInputs(): boolean {
  if (data.value.transport !== 'can') return true
  if (parseHex(canIdCmdText.value) === null) return false
  if (parseHex(canIdRespText.value) === null) return false
  if (data.value.padding && parseHex(paddingValueText.value) === null) return false
  return true
}

function save() {
  if (isLoading || !db.xcp?.[data.value.id]) return
  const errors = validateXcpConnection(data.value)
  const duplicate = Object.values(db.xcp ?? {}).some(
    (item) => item.name === data.value.name && item.id !== data.value.id
  )
  const dlcOutOfRange = data.value.transport === 'can' && data.value.dlc > maxDlc.value
  if (errors.length || duplicate || dlcOutOfRange || !hasValidHexInputs()) {
    hasValidationError.value = true
    nextTick(() => {
      ruleFormRef.value?.validate().catch(() => undefined)
    })
    return
  }
  hasValidationError.value = false
  db.xcp[data.value.id] = defaultXcpConnection(cloneDeep(data.value))
  emit('change', data.value.id, data.value.name)
}

function formatProbe(payload: {
  connect: {
    maxCto: number
    maxDto: number
    protocolLayerVersion: number
    transportLayerVersion: number
    resource: Record<string, boolean>
  }
  status: { sessionStatus: { daqRunning: boolean } }
  events: XcpDaqEvent[]
}): string {
  const version = (value: number) => `${(value >> 4) & 0xf}.${value & 0xf}`
  const resources = Object.entries(payload.connect.resource)
    .filter(([, on]) => on)
    .map(([name]) => name)
    .join(', ')
  const events = payload.events.map((event) => `${event.channel} ${event.name}`).join(', ')
  const daqRunningText = payload.status.sessionStatus.daqRunning
    ? i18next.t('uds.xcp.probe.yes')
    : i18next.t('uds.xcp.probe.no')
  return [
    i18next.t('uds.xcp.connected'),
    `${i18next.t('uds.xcp.probe.maxCto')} ${payload.connect.maxCto}  ${i18next.t('uds.xcp.probe.maxDto')} ${payload.connect.maxDto}`,
    `${i18next.t('uds.xcp.probe.protocol')} ${version(payload.connect.protocolLayerVersion)}  ${i18next.t('uds.xcp.probe.transport')} ${version(payload.connect.transportLayerVersion)}`,
    `${i18next.t('uds.xcp.probe.resources')} ${resources || '-'}`,
    `${i18next.t('uds.xcp.probe.daqRunning')} ${daqRunningText}`,
    events ? `${i18next.t('uds.xcp.probe.events')} ${events}` : ''
  ]
    .filter(Boolean)
    .join('\n')
}

async function probe() {
  if (globalStart.value || busy.value) return
  try {
    await ruleFormRef.value?.validate()
  } catch {
    ElMessage.error(i18next.t('uds.xcp.validation.fixErrors'))
    return
  }
  const token = ++probeToken
  busy.value = true
  resultText.value = ''
  try {
    const payload = await window.electron.ipcRenderer.invoke('ipc-xcp-probe', cloneDeep(data.value))
    if (unmounted || token !== probeToken || globalStart.value) return
    const existingA2l = data.value.daqEvents.filter((event) => event.source === 'a2l')
    data.value.daqEvents = mergeDaqEvents(existingA2l, payload.events)
    if (data.value.daqEvent == null && data.value.daqEvents.length) {
      data.value.daqEvent = data.value.daqEvents[0].channel
    }
    resultText.value = formatProbe(payload)
  } catch (err) {
    if (unmounted || token !== probeToken) return
    ElMessage.error(
      i18next.t('uds.xcp.messages.probeFailed', {
        error: err instanceof Error ? err.message : String(err)
      })
    )
  } finally {
    if (!unmounted && token === probeToken) {
      busy.value = false
    }
  }
}

function formatA2lPreview(preview: A2lParsePreview): string {
  const { summary } = preview
  const version = summary.asap2Version
    ? `ASAP2 ${summary.asap2Version.major}.${summary.asap2Version.minor}`
    : ''
  const moduleLines = summary.modules.map(
    (mod) =>
      `${mod.name}: ${i18next.t('uds.xcp.a2l.counts', {
        measurements: mod.measurementCount,
        characteristics: mod.characteristicCount,
        compuMethods: mod.compuMethodCount,
        events: mod.eventCount
      })}`
  )
  const lines = [
    [summary.projectName, version].filter(Boolean).join('  '),
    ...moduleLines,
    summary.warnings.length
      ? i18next.t('uds.xcp.a2l.warnings', { count: summary.warnings.length })
      : ''
  ].filter(Boolean)
  return lines.join('\n')
}

async function browseA2l() {
  if (globalStart.value) return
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
  data.value.a2lFile = project.projectInfo.path
    ? window.path.relative(project.projectInfo.path, file)
    : file
  await parseA2l()
}

function openA2lViewer() {
  const filePath = data.value.a2lFile?.trim()
  if (!filePath || !layout) return
  layout.addWin('a2l', 'a2l', { params: { a2lFile: filePath } })
}

async function parseA2l() {
  const filePath = data.value.a2lFile?.trim()
  if (globalStart.value || a2lBusy.value || !filePath) return
  const token = ++a2lToken
  a2lBusy.value = true
  a2lSummaryText.value = ''
  a2lHasWarnings.value = false
  try {
    const preview = (await window.electron.ipcRenderer.invoke('ipc-xcp-parse-a2l', {
      filePath,
      projectPath: project.projectInfo.path || undefined
    })) as A2lParsePreview
    if (unmounted || token !== a2lToken || globalStart.value) return
    const a2lEvents: XcpDaqEvent[] = (preview.xcpIfData?.events ?? []).map((ev) => ({
      channel: ev.channel,
      name: ev.name,
      timeCycle: ev.timeCycle,
      timeUnit: ev.timeUnit,
      priority: ev.priority,
      source: 'a2l'
    }))
    if (a2lEvents.length) {
      const slaveEvents = data.value.daqEvents.filter((event) => event.source === 'slave')
      data.value.daqEvents = mergeDaqEvents(a2lEvents, slaveEvents)
      if (data.value.daqEvent == null && data.value.daqEvents.length) {
        data.value.daqEvent = data.value.daqEvents[0].channel
      }
    }
    a2lHasWarnings.value = preview.summary.warnings.length > 0
    a2lSummaryText.value = formatA2lPreview(preview)
  } catch (err) {
    if (unmounted || token !== a2lToken) return
    ElMessage.error(
      i18next.t('uds.xcp.messages.a2lParseFailed', {
        error: err instanceof Error ? err.message : String(err)
      })
    )
  } finally {
    if (!unmounted && token === a2lToken) {
      a2lBusy.value = false
    }
  }
}

function loadConnection(id: string) {
  isLoading = true
  probeToken += 1
  a2lToken += 1
  busy.value = false
  a2lBusy.value = false
  resultText.value = ''
  a2lSummaryText.value = ''
  a2lHasWarnings.value = false
  hasValidationError.value = false

  const saved = db.xcp?.[id]
  data.value = saved
    ? defaultXcpConnection(cloneDeep(saved))
    : defaultXcpConnection({ id, name: '' })

  if (data.value.transport === 'can' && data.value.device) {
    const known = canDevices.value.some((item) => item.name === data.value.device)
    if (!known) data.value.device = ''
  }
  if (data.value.transport !== 'can' && data.value.device) {
    const known = ethDevices.value.some((item) => item.name === data.value.device)
    if (!known) data.value.device = ''
  }

  canIdCmdText.value = hex(data.value.canIdCmd)
  canIdRespText.value = hex(data.value.canIdResp)
  paddingValueText.value = hex(data.value.paddingValue)

  nextTick(() => {
    isLoading = false
    ruleFormRef.value?.clearValidate()
  })
}

watch(canIdCmdText, (text) => {
  if (isLoading) return
  const parsed = parseHex(text)
  if (parsed !== null) data.value.canIdCmd = parsed
  save()
  nextTick(() => {
    ruleFormRef.value?.validateField(['canIdCmd', 'canIdResp']).catch(() => undefined)
  })
})

watch(canIdRespText, (text) => {
  if (isLoading) return
  const parsed = parseHex(text)
  if (parsed !== null) data.value.canIdResp = parsed
  save()
  nextTick(() => {
    ruleFormRef.value?.validateField(['canIdResp', 'canIdCmd']).catch(() => undefined)
  })
})

watch(paddingValueText, (text) => {
  if (isLoading) return
  const parsed = parseHex(text)
  if (parsed !== null) data.value.paddingValue = parsed
  save()
  nextTick(() => {
    ruleFormRef.value?.validateField(['paddingValue']).catch(() => undefined)
  })
})

watch(
  () => data.value.canfd,
  (canfd) => {
    if (isLoading) return
    if (!canfd) {
      if (data.value.brs) data.value.brs = false
      if (data.value.dlc > 8) data.value.dlc = 8
    }
    nextTick(() => {
      ruleFormRef.value?.validateField(['brs', 'dlc']).catch(() => undefined)
    })
  }
)

watch(
  () => data.value.extended,
  () => {
    if (isLoading) return
    nextTick(() => {
      ruleFormRef.value?.validateField(['canIdCmd', 'canIdResp']).catch(() => undefined)
    })
  }
)

watch(
  () => data.value.padding,
  () => {
    if (isLoading) return
    nextTick(() => {
      ruleFormRef.value?.validateField(['paddingValue']).catch(() => undefined)
    })
  }
)

watch(
  () => data.value.a2lFile,
  (val) => {
    if (isLoading) return
    if (!val || !val.trim()) {
      a2lSummaryText.value = ''
      a2lHasWarnings.value = false
    }
  }
)

watch(data, () => save(), { deep: true })

watch(
  () => props.index,
  (id) => {
    loadConnection(id)
  }
)

onBeforeMount(() => {
  loadConnection(props.index)
})

onUnmounted(() => {
  unmounted = true
  probeToken += 1
  a2lToken += 1
})
</script>

<style scoped>
.a2l-row {
  display: flex;
  gap: 8px;
  width: 100%;
}
.actions {
  display: flex;
  gap: 8px;
  margin: 4px 0 12px;
}
.probe-detail {
  margin: 0;
  white-space: pre-wrap;
  font-family: inherit;
  line-height: 1.5;
}
</style>
