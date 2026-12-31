<template>
  <div>
    <div class="tools">
      <el-button-group>
        <el-tooltip
          effect="light"
          :content="i18next.t('uds.tester.sequence.tooltips.addSequence')"
          placement="bottom"
        >
          <el-button type="primary" size="small" link plain :disabled="start" @click="addNewSeq">
            <Icon :icon="addCircle" class="icon" />
          </el-button>
        </el-tooltip>
        <el-tooltip
          effect="light"
          :content="i18next.t('uds.tester.sequence.tooltips.copySequence')"
          placement="bottom"
        >
          <el-button
            type="primary"
            size="small"
            link
            plain
            :disabled="start || !activeTabName || tester.seqList.length === 0"
            @click="copyCurrentSequence"
          >
            <Icon :icon="copyIcon" class="icon" />
          </el-button>
        </el-tooltip>
      </el-button-group>
      <el-divider direction="vertical" />
      <el-tooltip
        effect="light"
        :content="i18next.t('uds.tester.sequence.tooltips.testerPresent')"
        placement="bottom"
      >
        <el-button
          :disabled="!tester.udsTime.testerPresentEnable"
          type="warning"
          size="small"
          link
          plain
          :class="{ 'tester-present-active': presentStart }"
          @click="switchTesterPresent"
        >
          <Icon :icon="presentIcon" class="icon" />
        </el-button>
      </el-tooltip>
      <el-divider direction="vertical" />
      <el-button-group>
        <el-tooltip
          effect="light"
          :content="i18next.t('uds.tester.sequence.tooltips.runSequence')"
          placement="bottom"
        >
          <el-button
            :disabled="!activeTabName || start || !tester.targetDeviceId"
            type="success"
            size="small"
            link
            plain
            @click="startSeq"
          >
            <Icon :icon="playIcon" class="icon" />
          </el-button>
        </el-tooltip>
        <!-- stop -->
        <el-tooltip
          effect="light"
          :content="i18next.t('uds.tester.sequence.tooltips.stopSequence')"
          placement="bottom"
        >
          <el-button
            :disabled="!activeTabName || !start"
            type="danger"
            size="small"
            link
            plain
            @click="stopSeq"
          >
            <Icon :icon="stopIcon" class="icon" />
          </el-button>
        </el-tooltip>
      </el-button-group>
      <el-divider direction="vertical" />
      <el-tooltip
        effect="light"
        :content="i18next.t('uds.tester.sequence.tooltips.cycleRun')"
        placement="bottom"
        :show-after="500"
      >
        <Icon :icon="cycleIcon" style="color: var(--el-color-info)" />
      </el-tooltip>
      <el-input-number
        v-model="seqCycle"
        :min="1"
        :step="1"
        style="width: 80px; margin-left: 10px"
        size="small"
        controls-position="right"
      />
      <el-divider direction="vertical" />
      <Icon :icon="deviceIcon" style="color: var(--el-color-info)" />
      <el-select
        v-model="tester.targetDeviceId"
        :placeholder="i18next.t('uds.tester.sequence.placeholders.device')"
        clearable
        style="width: 300px; margin-left: 10px"
        size="small"
      >
        <el-option v-for="(item, key) in devices" :key="key" :label="getName(item)" :value="key">
          <span style="float: left">{{ getName(item) }}</span>
          <span style="float: right; color: var(--el-text-color-secondary); font-size: 12px">
            {{ getVendor(item) }}
          </span>
        </el-option>
      </el-select>
    </div>
    <div v-if="tester.seqList.length > 0">
      <el-tabs
        v-model="activeTabName"
        tab-position="left"
        class="seqTabs seqTabs1"
        closable
        @tab-remove="removeTab"
      >
        <el-tab-pane
          v-for="(item, index) in tester.seqList"
          :key="index"
          :name="`index${index}`"
          :label="item.name ? item.name : `Addr${index}`"
        >
          <template #label>
            <span class="custom-tabs-label">
              <span
                :class="{
                  addrError: errors[index]
                }"
                >{{ item.name ? item.name : `Seq${index}` }}</span
              >
            </span>
          </template>

          <subseqeunce
            :id="props.editIndex"
            :ref="(e: any) => (subSeqRef[index] = e)"
            v-model="tester.seqList[index]"
            :index="index"
            :height="tableHeight"
            :disabled="start"
          />
        </el-tab-pane>
      </el-tabs>
    </div>
    <div v-else>
      <el-empty class="seqTabs">
        <el-button type="primary" link icon="Plus" @click="addNewSeq">
          {{ i18next.t('uds.tester.sequence.empty.addFirst') }}
        </el-button>
      </el-empty>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { v4 } from 'uuid'
import {
  Param,
  param2len,
  param2str,
  paramSetVal,
  DataType,
  UdsDevice,
  Sequence
} from 'nodeCan/uds'
import { onMounted, ref, nextTick, computed, toRef, onBeforeMount, onUnmounted } from 'vue'
import subseqeunce from './subsequence.vue'
import { useDataStore } from '@r/stores/data'
import addCircle from '@iconify/icons-material-symbols/add-circle-outline-rounded'
import copyIcon from '@iconify/icons-material-symbols/content-copy'
import playIcon from '@iconify/icons-material-symbols/play-circle-outline'
import stopIcon from '@iconify/icons-material-symbols/stop-circle-outline'
import logIcon from '@iconify/icons-material-symbols/text-ad-outline-rounded'
import cycleIcon from '@iconify/icons-material-symbols/cycle'
import { Icon } from '@iconify/vue'
import { ElMessageBox } from 'element-plus'
import { useProjectStore } from '@r/stores/project'
import { cloneDeep } from 'lodash'
import deviceIcon from '@iconify/icons-material-symbols/important-devices-outline'
import presentIcon from '@iconify/icons-mdi/presentation-play'
import { TesterInfo } from 'nodeCan/tester'
import { useGlobalStart } from '@r/stores/runtime'
import { error } from 'electron-log'
import i18next from 'i18next'
import { canVendorLabel } from 'nodeCan/can'

const seqCycle = ref(1)
const dataBase = useDataStore()
const activeTabName = ref('')
const errors = ref<Record<string, any>>({})
const props = defineProps<{
  editIndex: string
  width: number
  height: number
}>()
const tester = toRef(dataBase.tester, props.editIndex)
const h = toRef(props, 'height')
const w = toRef(props, 'width')
const globalStart = useGlobalStart()
const devices = computed(() => {
  const devicesList: Record<string, UdsDevice> = {}
  for (const key of Object.keys(dataBase.devices)) {
    const device = dataBase.devices[key]
    if (device.type == tester.value.type) {
      devicesList[key] = device
    }
  }
  return devicesList
})

function getName(device: UdsDevice) {
  if (device.type == 'can') {
    return device.canDevice?.name
  } else if (device.type == 'eth') {
    return device.ethDevice?.name
  } else if (device.type == 'lin') {
    return device.linDevice?.name
  } else {
    return ''
  }
}
function getVendor(device: UdsDevice) {
  if (device.type == 'can') {
    return canVendorLabel(device.canDevice?.vendor)
  } else if (device.type == 'eth') {
    return device.ethDevice?.vendor.toLocaleUpperCase()
  } else if (device.type == 'lin') {
    return device.linDevice?.vendor.toLocaleUpperCase()
  } else {
    return ''
  }
}
const subSeqRef = ref<Record<number, any>>({})

const start = ref(false)
function removeTab(index: string) {
  const num = parseInt(index.replace('index', ''))
  ElMessageBox.confirm(
    i18next.t('uds.tester.sequence.dialogs.deleteSequenceMessage', {
      name: tester.value.seqList[num].name || `Seq${num}`
    }),
    i18next.t('uds.tester.sequence.dialogs.warning'),
    {
      confirmButtonText: i18next.t('uds.tester.sequence.dialogs.ok'),
      cancelButtonText: i18next.t('uds.tester.sequence.dialogs.cancel'),
      type: 'warning',
      buttonSize: 'small',
      appendTo: `#win${props.editIndex}_sequence`
    }
  )
    .then(() => {
      tester.value.seqList.splice(num, 1)
      if (tester.value.seqList.length > 0)
        activeTabName.value = `index${tester.value.seqList.length - 1}`
      else activeTabName.value = ''
    })
    .catch(() => {
      // do nothing
    })
}
function addNewSeq() {
  tester.value.seqList.push({
    name: `Seq${tester.value.seqList.length}`,
    services: []
  })
  activeTabName.value = `index${tester.value.seqList.length - 1}`
}

function copyCurrentSequence() {
  if (!activeTabName.value || start.value) {
    return
  }
  const num = parseInt(activeTabName.value.replace('index', ''), 10)
  if (Number.isNaN(num) || !tester.value.seqList[num]) {
    return
  }
  const source = tester.value.seqList[num]
  const copy = cloneDeep(source) as Sequence
  const baseName = source.name || `Seq${num}`
  copy.name = i18next.t('uds.tester.sequence.copyNameTemplate', { name: baseName })
  for (const svc of copy.services) {
    svc.uuid = v4()
  }
  tester.value.seqList.splice(num + 1, 0, copy)
  activeTabName.value = `index${num + 1}`
}

const project = useProjectStore()

function startSeq() {
  if (start.value == false && tester.value.targetDeviceId) {
    for (const v of Object.values(subSeqRef.value)) {
      v?.clear()
    }
    if (globalStart.value == false) {
      ElMessageBox.alert(
        i18next.t('uds.tester.sequence.messages.onlyDuringMeasurement'),
        i18next.t('uds.tester.sequence.dialogs.warning'),
        {
          confirmButtonText: i18next.t('uds.tester.sequence.dialogs.ok'),
          type: 'warning',
          buttonSize: 'small',
          appendTo: `#win${props.editIndex}_sequence`
        }
      )
      return
    }
    start.value = true
    const seqIndex = parseInt(activeTabName.value.replace('index', ''))
    window.electron.ipcRenderer
      .invoke(
        'ipc-run-sequence',
        project.projectInfo.path,
        project.projectInfo.name,
        cloneDeep(tester.value),
        cloneDeep(dataBase.devices[tester.value.targetDeviceId]),
        seqIndex,
        seqCycle.value
      )
      .catch((e) => {
        error(e)
      })
      .finally(() => {
        start.value = false
      })
  }
}
function stopSeq() {
  if (start.value == true) {
    window.electron.ipcRenderer.invoke('ipc-stop-sequence', props.editIndex)
    start.value = false
  }
}

const tableHeight = computed(() => {
  return h.value - 45
})

onBeforeMount(() => {
  if (tester.value.seqList.length > 0) activeTabName.value = `index${0}`
})

const presentStart = ref(false)
function presentChange({ values }: { values: any[] }) {
  const present = values
  for (const p of present) {
    if (p.message.method == 'setOption' && p.message.data.cmd == 'startTesterPresent') {
      if (tester.value.id == p.message.data.val.id) {
        presentStart.value = true
      }
    }
  }
}

async function switchTesterPresent() {
  if (globalStart.value == false) {
    ElMessageBox.alert(
      i18next.t('uds.tester.sequence.messages.onlyDuringMeasurement'),
      i18next.t('uds.tester.sequence.dialogs.warning'),
      {
        confirmButtonText: i18next.t('uds.tester.sequence.dialogs.ok'),
        type: 'warning',
        buttonSize: 'small',
        appendTo: `#win${props.editIndex}_sequence`
      }
    )
    return
  }
  await window.electron.ipcRenderer.invoke(
    'ipc-switch-tester-present',
    cloneDeep(tester.value),
    !presentStart.value
  )
  presentStart.value = !presentStart.value
}
onMounted(() => {
  window.logBus.on('setOption', presentChange)
})
onUnmounted(() => {
  window.logBus.off('setOption', presentChange)
})
</script>
<style scoped>
.seqTabs {
  height: v-bind(tableHeight + 'px') !important;
}
</style>
<style lang="scss">
.seqTabs1 {
  .el-tabs__content {
    padding: 0px !important;
  }
}

.tools {
  margin: 5px;
  margin-left: 10px;
  margin-right: 10px;
  padding: 4px;
  border: 1px dashed var(--el-color-info-light-5);
  border-radius: 4px;
  display: flex;
  align-items: center;
}

.custom-tabs-label {
  width: 60px;
  overflow: hidden;
  text-overflow: ellipsis;
  text-align: center;
  height: 20px;
}

.icon {
  font-size: 20px;
}

.tester-present-active {
  background-color: var(--el-color-success-light-9) !important;
  border-color: var(--el-color-success-light-7) !important;
}
</style>
