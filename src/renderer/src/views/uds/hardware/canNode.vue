<template>
  <el-form
    ref="ruleFormRef"
    :model="data"
    label-width="120px"
    size="small"
    class="hardware"
    :rules="rules"
    :disabled="globalStart"
    hide-required-asterisk
  >
    <el-divider content-position="left">
      {{ i18next.t('uds.hardware.canNode.sections.device') }}
    </el-divider>
    <el-form-item :label="i18next.t('uds.hardware.canNode.labels.name')" prop="name" required>
      <el-input v-model="data.name" />
    </el-form-item>
    <el-form-item :label="i18next.t('uds.hardware.canNode.labels.vendor')">
      <el-tag>
        {{ canVendorLabel(props.vendor) }}
      </el-tag>
    </el-form-item>
    <el-form-item :label="i18next.t('uds.hardware.canNode.labels.device')" prop="handle" required>
      <el-select v-model="data.handle" :loading="deviceLoading" style="width: 300px">
        <el-option
          v-for="item in deviceList"
          :key="item.handle"
          :label="item.label"
          :value="item.handle"
          :disabled="item.busy"
        >
          <span
            style="
              display: flex;
              justify-content: space-between;
              align-items: center;
              width: 100%;
              gap: 15px;
            "
          >
            <span>{{ item.label }}</span>
            <span
              v-if="item.serialNumber && props.vendor !== 'etas'"
              style="color: var(--el-text-color-secondary)"
            >
              #{{ item.serialNumber }}
            </span>
          </span>
        </el-option>
        <template #footer>
          <el-button
            text
            style="float: right; margin-bottom: 10px"
            size="small"
            icon="RefreshRight"
            @click="getDevice"
          >
            {{ i18next.t('uds.hardware.canNode.labels.refresh') }}
          </el-button>
        </template>
      </el-select>
      <el-alert
        v-if="props.vendor === 'etas' && !deviceLoading && !deviceList.length"
        class="etas-status"
        :type="deviceError ? 'error' : 'info'"
        :closable="false"
        show-icon
        :title="
          deviceError
            ? i18next.t('uds.hardware.canNode.messages.etasScanFailed')
            : i18next.t('uds.hardware.canNode.messages.etasEmpty')
        "
      >
        <div v-if="deviceError">{{ deviceError }}</div>
        <el-button link type="primary" @click="getDevice">
          {{ i18next.t('uds.hardware.canNode.labels.refresh') }}
        </el-button>
      </el-alert>
    </el-form-item>
    <el-form-item
      v-if="props.vendor == 'cansub'"
      :label="i18next.t('uds.hardware.canNode.labels.cansubHost')"
      prop="cansubHost"
    >
      <template #label="{ label }">
        <span class="vm">
          <span>{{ label }}</span>
          <el-tooltip
            :content="i18next.t('uds.hardware.canNode.tooltips.cansubHost')"
            placement="bottom"
            effect="light"
          >
            <el-icon class="question-icon"><QuestionFilled /></el-icon>
          </el-tooltip>
        </span>
      </template>
      <el-input v-model="data.cansubHost" placeholder="2c08fbb4-usb.local" style="width: 300px" />
    </el-form-item>
    <el-form-item
      v-if="props.vendor == 'renode'"
      :label="i18next.t('uds.hardware.canNode.labels.renodeHost')"
      prop="renodeHost"
    >
      <template #label="{ label }">
        <span class="vm">
          <span>{{ label }}</span>
          <el-tooltip
            :content="i18next.t('uds.hardware.canNode.tooltips.renodeHost')"
            placement="bottom"
            effect="light"
          >
            <el-icon class="question-icon"><QuestionFilled /></el-icon>
          </el-tooltip>
        </span>
      </template>
      <el-input v-model="data.renodeHost" style="width: 300px" />
    </el-form-item>
    <el-form-item
      v-if="props.vendor == 'renode'"
      :label="i18next.t('uds.hardware.canNode.labels.renodePort')"
      prop="renodePort"
    >
      <template #label="{ label }">
        <span class="vm">
          <span>{{ label }}</span>
          <el-tooltip
            :content="i18next.t('uds.hardware.canNode.tooltips.renodePort')"
            placement="bottom"
            effect="light"
          >
            <el-icon class="question-icon"><QuestionFilled /></el-icon>
          </el-tooltip>
        </span>
      </template>
      <el-input-number v-model="data.renodePort" :min="1" :max="65535" :step="1" />
    </el-form-item>
    <el-form-item
      v-if="props.vendor == 'renode'"
      :label="i18next.t('uds.hardware.canNode.labels.renodeMachine')"
      prop="renodeMachine"
    >
      <template #label="{ label }">
        <span class="vm">
          <span>{{ label }}</span>
          <el-tooltip
            :content="i18next.t('uds.hardware.canNode.tooltips.renodeMachine')"
            placement="bottom"
            effect="light"
          >
            <el-icon class="question-icon"><QuestionFilled /></el-icon>
          </el-tooltip>
        </span>
      </template>
      <el-input v-model="data.renodeMachine" style="width: 300px" />
    </el-form-item>
    <el-form-item
      v-if="props.vendor == 'renode'"
      :label="i18next.t('uds.hardware.canNode.labels.renodeBus')"
      prop="renodeBus"
    >
      <template #label="{ label }">
        <span class="vm">
          <span>{{ label }}</span>
          <el-tooltip
            :content="i18next.t('uds.hardware.canNode.tooltips.renodeBus')"
            placement="bottom"
            effect="light"
          >
            <el-icon class="question-icon"><QuestionFilled /></el-icon>
          </el-tooltip>
        </span>
      </template>
      <el-input v-model="data.renodeBus" style="width: 300px" />
    </el-form-item>
    <el-form-item
      v-if="props.vendor == 'toomoss'"
      :label="i18next.t('uds.hardware.canNode.labels.res120Enable')"
      prop="toomossRes"
      :placeholder="i18next.t('uds.hardware.canNode.options.disable')"
    >
      <el-select v-model="data.toomossRes" :loading="deviceLoading" style="width: 300px">
        <el-option :label="i18next.t('uds.hardware.canNode.options.enable')" :value="true" />
        <el-option :label="i18next.t('uds.hardware.canNode.options.disable')" :value="false" />
      </el-select>
    </el-form-item>
    <el-form-item
      v-else-if="props.vendor == 'candle' && getSelectedCandleDevice()?.extra?.candle?.Res"
      :label="i18next.t('uds.hardware.canNode.labels.res120Enable')"
      prop="candleRes"
      :placeholder="i18next.t('uds.hardware.canNode.options.disable')"
    >
      <el-select v-model="data.candleRes" :loading="deviceLoading" style="width: 300px">
        <el-option :label="i18next.t('uds.hardware.canNode.options.enable')" :value="true" />
        <el-option :label="i18next.t('uds.hardware.canNode.options.disable')" :value="false" />
      </el-select>
    </el-form-item>
    <el-form-item
      v-else-if="props.vendor == 'zlg'"
      :label="i18next.t('uds.hardware.canNode.labels.res120Enable')"
      prop="zlgRes"
      :placeholder="i18next.t('uds.hardware.canNode.options.disable')"
    >
      <el-select v-model="data.zlgRes" :loading="deviceLoading" style="width: 300px">
        <el-option :label="i18next.t('uds.hardware.canNode.options.enable')" :value="true" />
        <el-option :label="i18next.t('uds.hardware.canNode.options.disable')" :value="false" />
      </el-select>
    </el-form-item>
    <el-form-item
      v-else-if="
        props.vendor === 'kvaser' || props.vendor === 'etas' || props.vendor === 'cortexcan'
      "
      :label="i18next.t('uds.hardware.canNode.labels.silentMode')"
      prop="silent"
      :placeholder="i18next.t('uds.hardware.canNode.options.disable')"
    >
      <!-- add tips, silent mode will not send any message -->
      <template #label="{ label }">
        <span class="vm">
          <span style="margin-right: 2px">{{ label }}</span>
          <el-tooltip>
            <template #content>
              {{ i18next.t('uds.hardware.canNode.tooltips.silentMode') }}
            </template>

            <el-icon>
              <InfoFilled />
            </el-icon>
          </el-tooltip>
        </span>
      </template>
      <el-checkbox v-model="data.silent" />
    </el-form-item>
    <el-divider content-position="left">
      {{ i18next.t('uds.hardware.canNode.sections.canParameters') }}
    </el-divider>

    <el-form-item label-width="0">
      <el-col v-if="showCanFdCheckbox" :span="12">
        <el-form-item :label="i18next.t('uds.hardware.canNode.labels.canFdEnable')" prop="canfd">
          <el-checkbox v-model="data.canfd" @change="canFdChange" />
        </el-form-item>
      </el-col>
      <!-- Non-candle: clock frequency dropdown -->
      <el-col v-if="props.vendor !== 'candle'" :span="12">
        <el-form-item
          v-if="vendorConfigLimit.clock"
          :label="i18next.t('uds.hardware.canNode.labels.clockFreq')"
          prop="bitrate.clock"
        >
          <template #label="{ label }">
            <span class="vm">
              <span style="margin-right: 2px">{{ label }}</span>
              <el-tooltip>
                <template #content>
                  {{ i18next.t('uds.hardware.canNode.tooltips.clockFreq') }}
                </template>
                <el-icon><InfoFilled /></el-icon>
              </el-tooltip>
            </span>
          </template>
          <el-select
            v-model="data.bitrate.clock"
            size="small"
            :allow-create="props.vendor !== 'cansub' && props.vendor !== 'cortexcan'"
            filterable
            style="width: 300px"
            @change="clockChange"
          >
            <el-option
              v-for="item in vendorConfigLimit.clock"
              :key="item.clock"
              :label="item.name"
              :value="item.clock"
            />
          </el-select>
        </el-form-item>
      </el-col>
      <!-- Candle: clock is fixed, shown as info tag -->
      <el-col v-if="showCandleTimingTable" :span="12">
        <el-form-item :label="i18next.t('uds.hardware.canNode.labels.clockFreq')">
          <el-tag type="info"
            >{{ selectedCandleClock ?? '?' }} MHz（{{
              i18next.t('uds.hardware.canNode.labels.hardware')
            }}）</el-tag
          >
        </el-form-item>
      </el-col>
    </el-form-item>

    <el-form-item label-width="0" prop="bitrate">
      <el-table v-if="props.vendor === 'etas'" :data="tableList" border size="small">
        <el-table-column :label="i18next.t('uds.hardware.canNode.table.phase')" width="120">
          <template #default="{ $index }">
            {{
              $index === 0
                ? i18next.t('uds.hardware.canNode.table.arbitration')
                : i18next.t('uds.hardware.canNode.table.data')
            }}
          </template>
        </el-table-column>
        <el-table-column :label="i18next.t('uds.hardware.canNode.table.bitrate')" min-width="130">
          <template #default="{ row }">
            <el-input-number v-model="row.freq" :controls="false" style="width: 100%" />
          </template>
        </el-table-column>
        <el-table-column
          :label="i18next.t('uds.hardware.bitTimingCalculator.table.samplePoint')"
          min-width="150"
        >
          <template #default="{ row }">
            <el-input-number
              :model-value="samplePoint(row)"
              :value-on-clear="samplePoint(row)"
              :min="1"
              :max="99"
              :precision="0"
              controls-position="right"
              style="width: 100%"
              @change="setSamplePoint(row, $event)"
            />
          </template>
        </el-table-column>
        <el-table-column v-if="!data.canfd" label="SJW" width="100">
          <template #default="{ row }">
            <el-input-number
              v-model="row.sjw"
              :value-on-clear="1"
              :min="1"
              :max="etasMaxSjw(samplePoint(row))"
              :precision="0"
              controls-position="right"
              style="width: 100%"
            />
          </template>
        </el-table-column>
      </el-table>
      <vxe-grid v-else v-bind="gridOptions" style="width: 100%">
        <template #edit_freq="{ row }"
          ><el-input v-model.number="row.freq" style="width: 100%"
        /></template>
        <template #default_time="{ row }">
          <el-tooltip effect="light" placement="bottom"
            ><template #content>{{
              i18next.t('uds.hardware.canNode.tooltips.bitTimingCalculator')
            }}</template>
            <el-button type="primary" size="small" plain @click="showCalculator(row)"
              ><Icon :icon="tableIcon"
            /></el-button>
          </el-tooltip>
        </template>
        <template #default_clock="{ row, rowIndex }"
          ><span v-if="rowIndex == 0">{{ row.clock }}</span
          ><span v-else>{{ data.bitrate.clock }}</span></template
        >
        <template #edit_preScaler="{ row }"
          ><el-input-number v-model="row.preScaler" controls-position="right"
        /></template>
        <template #edit_sjw="{ row }"
          ><el-input-number v-model="row.sjw" :min="1" controls-position="right"
        /></template>
        <template #edit_timeSeg1="{ row }"
          ><el-input-number v-model="row.timeSeg1" controls-position="right"
        /></template>
        <template #edit_timeSeg2="{ row }"
          ><el-input-number v-model="row.timeSeg2" controls-position="right"
        /></template>
        <template #edit_zlg="{ row, rowIndex }"
          ><el-input v-if="rowIndex == 0" v-model="row.zlgSpec"
        /></template>
        <template #default_baudrate="{ row, rowIndex }"
          ><el-tag>{{ getBaudrateSP(row, rowIndex) }}</el-tag></template
        >
      </vxe-grid>
    </el-form-item>

    <!-- Candle: same vxe-grid style, clock is read-only tag -->
    <el-divider content-position="left">
      {{ i18next.t('uds.hardware.canNode.sections.database') }}
    </el-divider>
    <el-form-item :label="i18next.t('uds.hardware.canNode.labels.database')" prop="database">
      <el-select
        v-model="data.database"
        :placeholder="i18next.t('uds.hardware.canNode.options.noDatabase')"
        clearable
        style="width: 300px"
      >
        <el-option
          v-for="item in dbList"
          :key="item.value"
          :label="`CAN.${item.label}`"
          :value="item.value"
        >
          <div>
            <span>CAN.{{ item.label }}</span>
            <div
              v-if="item.filePath"
              style="font-size: 11px; color: var(--el-text-color-secondary); line-height: 1.2"
            >
              {{ item.filePath }}
            </div>
          </div>
        </el-option>
      </el-select>
    </el-form-item>
    <el-divider />
    <el-form-item label-width="0">
      <div style="text-align: left; width: 100%">
        <el-button v-if="editIndex == ''" type="primary" plain @click="onSubmit">
          {{ i18next.t('uds.hardware.canNode.buttons.addDevice') }}
        </el-button>
        <el-button v-else type="warning" plain @click="onSubmit">
          {{ i18next.t('uds.hardware.canNode.buttons.saveDevice') }}
        </el-button>
      </div>
    </el-form-item>
  </el-form>
  <BitTimingCalculator
    v-if="calculatorVisible"
    v-model="calculatorVisible"
    :height="height - 100"
    :freq="currentRow?.freq || 0"
    :clock="Number(data.bitrate.clock || 0)"
    :vendor="props.vendor"
    :ability="vendorConfigLimit"
    @result="handleCalculatorResult"
  />
</template>

<script lang="ts" setup>
import {
  Ref,
  computed,
  inject,
  nextTick,
  onBeforeMount,
  onMounted,
  onUnmounted,
  ref,
  toRef,
  watch,
  watchEffect
} from 'vue'
import { v4 } from 'uuid'
import {
  CanVendor,
  canVendorLabel,
  CanBaseInfo,
  CanDevice,
  CanBitrate,
  bitrateMismatch,
  etasMaxSjw,
  isValidBitrateHz,
  nominalBitrateHz,
  planNominalUpdate,
  prescalerForRequestedRate,
  RENODE_DEFAULT_BUS,
  RENODE_DEFAULT_HOST,
  RENODE_DEFAULT_MACHINE,
  RENODE_DEFAULT_PORT
} from 'nodeCan/can'
import { type FormRules, type FormInstance, ElMessage } from 'element-plus'
import errorParse from '@r/util/ipcError'
import { InfoFilled, QuestionFilled } from '@element-plus/icons-vue'
import { assign, cloneDeep } from 'lodash'
import { useDataStore } from '@r/stores/data'
import { VxeGridProps, VxeGrid } from 'vxe-table'
import { Icon } from '@iconify/vue'
import tableIcon from '@iconify/icons-mdi/table'
import BitTimingCalculator from './BitTimingCalculator.vue'
import { useGlobalStart } from '@r/stores/runtime'
import i18next from 'i18next'

const props = defineProps<{
  index: string
  vendor: CanVendor
  height: number
}>()
const height = toRef(props, 'height')
const ruleFormRef = ref<FormInstance>()

const devices = useDataStore()
const globalStart = useGlobalStart()

const data = ref<CanBaseInfo>({
  id: '',
  name: '',
  handle: '',
  vendor: 'simulate',
  canfd: false,
  database: '',

  bitrate: {
    sjw: 1,
    timeSeg1: 13,
    timeSeg2: 2,
    preScaler: 10,
    freq: 500000,
    clock: '80'
  }
})

const tableList = computed(() => {
  const list = [data.value.bitrate]
  if (data.value.canfd && data.value.bitratefd) {
    list.push(data.value.bitratefd)
  }
  return list
})

// OCI uses whole percentages. Store the ratio without assuming a controller clock.
function samplePoint(row: CanBitrate) {
  return Math.round((100 * (row.timeSeg1 + 1)) / (row.timeSeg1 + row.timeSeg2 + 1))
}

watchEffect(() => {
  if (props.vendor !== 'etas' || data.value.canfd) return
  const row = data.value.bitrate
  row.sjw = Math.max(1, Math.min(row.sjw ?? 1, etasMaxSjw(samplePoint(row))))
})

function setSamplePoint(row: CanBitrate, percent?: number) {
  if (percent == null) return
  // Two units per percent keep both segments positive even at 1%.
  const sample = percent * 2
  row.timeSeg1 = sample - 1
  row.timeSeg2 = 200 - sample
}

const clockChange = (value: string) => {
  //form validate
  ruleFormRef.value?.validateField('bitrate')
  if (data.value.canfd) {
    ruleFormRef.value?.validateField('bitratefd')
  }
}

const configInfo: Record<CanVendor, any> = {
  etas: {
    clock: false,
    can: {
      bitrate: { freq: 500000, timeSeg1: 7, timeSeg2: 2, sjw: 1, preScaler: 1 }
    },
    canFd: {
      bitratefd: { freq: 2000000, timeSeg1: 7, timeSeg2: 2, sjw: 1, preScaler: 1 }
    }
  },
  ecubus: {
    clock: false,
    timeSeg1: false,
    timeSeg2: false,
    sjw: false,
    preScaler: false,
    freq: true,
    zlgSpec: false,
    can: {},
    canFd: {}
  },
  zlg: {
    clock: false,
    timeSeg1: false,
    timeSeg2: false,
    sjw: false,
    preScaler: false,
    freq: true,
    zlgSpec: true,
    can: {},
    canFd: {}
  },
  slcan: {
    clock: false,
    timeSeg1: false,
    timeSeg2: false,
    sjw: false,
    preScaler: false,
    freq: true,
    zlgSpec: false,
    can: {},
    canFd: {}
  },
  peak: {
    clock: true,
    timeSeg1: true,
    timeSeg2: true,
    sjw: true,
    preScaler: true,
    freq: true,
    zlgSpec: false,
    can: {
      clock: [
        { clock: '8', name: '8' },
        { clock: '20', name: '20' },
        { clock: '24', name: '24' },
        { clock: '30', name: '30' },
        { clock: '40', name: '40' },
        { clock: '60', name: '60' },
        { clock: '80', name: '80' }
      ],
      preScaler: {
        min: 1,
        max: 32
      },
      tsg1: {
        min: 2,
        max: 256
      },
      tsg2: {
        min: 1,
        max: 128
      },
      bitrate: {
        sjw: 1,
        timeSeg1: 13,
        timeSeg2: 2,
        preScaler: 10,
        freq: 500000,
        clock: '80'
      }
    },
    canFd: {
      clock: [
        { clock: '20', name: '20' },
        { clock: '24', name: '24' },
        { clock: '30', name: '30' },
        { clock: '40', name: '40' },
        { clock: '60', name: '60' },
        { clock: '80', name: '80' }
      ],
      preScaler: {
        min: 1,
        max: 256
      },
      tsg1: {
        min: 2,
        max: 256
      },
      tsg2: {
        min: 1,
        max: 128
      },
      bitrate: {
        sjw: 1,
        timeSeg1: 13,
        timeSeg2: 2,
        preScaler: 10,
        freq: 500000,
        clock: '80'
      },
      bitratefd: {
        sjw: 1,
        timeSeg1: 7,
        timeSeg2: 2,
        preScaler: 4,
        freq: 2000000,
        clock: '80'
      }
    }
  },
  candle: {
    clock: true,
    timeSeg1: true,
    timeSeg2: true,
    sjw: true,
    preScaler: true,
    freq: true,
    zlgSpec: false,
    can: {
      clock: [
        { clock: '8', name: '8' },
        { clock: '20', name: '20' },
        { clock: '24', name: '24' },
        { clock: '30', name: '30' },
        { clock: '40', name: '40' },
        { clock: '60', name: '60' },
        { clock: '80', name: '80' }
      ],
      preScaler: {
        min: 1,
        max: 32
      },
      tsg1: {
        min: 2,
        max: 256
      },
      tsg2: {
        min: 1,
        max: 128
      },
      bitrate: {
        sjw: 1,
        timeSeg1: 13,
        timeSeg2: 2,
        preScaler: 10,
        freq: 500000,
        clock: '80'
      }
    },
    canFd: {
      clock: [
        { clock: '20', name: '20' },
        { clock: '24', name: '24' },
        { clock: '30', name: '30' },
        { clock: '40', name: '40' },
        { clock: '60', name: '60' },
        { clock: '80', name: '80' }
      ],
      preScaler: {
        min: 1,
        max: 256
      },
      tsg1: {
        min: 2,
        max: 256
      },
      tsg2: {
        min: 1,
        max: 128
      },
      bitrate: {
        sjw: 1,
        timeSeg1: 13,
        timeSeg2: 2,
        preScaler: 10,
        freq: 500000,
        clock: '80'
      },
      bitratefd: {
        sjw: 1,
        timeSeg1: 7,
        timeSeg2: 2,
        preScaler: 4,
        freq: 2000000,
        clock: '80'
      }
    }
  },
  vector: {
    clock: true,
    timeSeg1: true,
    timeSeg2: true,
    sjw: true,
    preScaler: true,
    freq: true,
    zlgSpec: false,
    can: {
      clock: [{ clock: '16', name: '16' }],
      preScaler: {
        min: 1,
        max: 32
      },
      tsg1: {
        min: 2,
        max: 256
      },
      tsg2: {
        min: 1,
        max: 128
      },
      bitrate: {
        sjw: 1,
        timeSeg1: 13,
        timeSeg2: 2,
        preScaler: 2,
        freq: 500000,
        clock: '16'
      }
    },
    canFd: {
      clock: [{ clock: '80', name: '80' }],
      preScaler: {
        min: 1,
        max: 256
      },
      tsg1: {
        min: 2,
        max: 256
      },
      tsg2: {
        min: 1,
        max: 128
      },
      bitrate: {
        sjw: 1,
        timeSeg1: 13,
        timeSeg2: 2,
        preScaler: 10,
        freq: 500000,
        clock: '80'
      },
      bitratefd: {
        sjw: 1,
        timeSeg1: 7,
        timeSeg2: 2,
        preScaler: 4,
        freq: 2000000,
        clock: '80'
      }
    }
  },
  kvaser: {
    clock: true,
    timeSeg1: true,
    timeSeg2: true,
    sjw: true,
    preScaler: true,
    freq: true,
    zlgSpec: false,
    can: {
      clock: [
        { clock: '16', name: '16' },
        { clock: '20', name: '20' }
      ],
      preScaler: {
        min: 2,
        max: 8
      },
      tsg1: {
        min: 2,
        max: 256
      },
      tsg2: {
        min: 2,
        max: 128
      },
      bitrate: {
        sjw: 1,
        timeSeg1: 13,
        timeSeg2: 2,
        preScaler: 2,
        freq: 500000,
        clock: '16'
      }
    },
    canFd: {
      clock: [{ clock: '80', name: '80' }],
      bitrate: {
        sjw: 1,
        timeSeg1: 13,
        timeSeg2: 2,
        preScaler: 10,
        freq: 500000,
        clock: '80'
      },
      bitratefd: {
        sjw: 1,
        timeSeg1: 7,
        timeSeg2: 2,
        preScaler: 4,
        freq: 2000000,
        clock: '80'
      },
      preScaler: {
        min: 1,
        max: 32
      }
    }
  },
  simulate: {
    clock: false,
    timeSeg1: false,
    timeSeg2: false,
    sjw: false,
    preScaler: false,
    freq: true,
    zlgSpec: false,
    can: {},
    canFd: {}
  },
  toomoss: {
    clock: true,
    timeSeg1: true,
    timeSeg2: true,
    sjw: true,
    preScaler: true,
    freq: true,
    zlgSpec: false,
    can: {
      clock: [
        { clock: '80', name: '80' },
        { clock: '40', name: '40' }
      ],
      preScaler: {
        min: 1,
        max: 256
      },
      bitrate: {
        sjw: 1,
        timeSeg1: 13,
        timeSeg2: 2,
        preScaler: 10,
        freq: 500000,
        clock: '80'
      }
    },
    canFd: {
      clock: [
        { clock: '80', name: '80' },
        { clock: '40', name: '40' }
      ],
      bitrate: {
        sjw: 1,
        timeSeg1: 13,
        timeSeg2: 2,
        preScaler: 10,
        freq: 500000,
        clock: '80'
      },
      bitratefd: {
        sjw: 1,
        timeSeg1: 7,
        timeSeg2: 2,
        preScaler: 4,
        freq: 2000000,
        clock: '80'
      },
      preScaler: {
        min: 1,
        max: 256
      }
    }
  },
  renode: {
    clock: false,
    timeSeg1: false,
    timeSeg2: false,
    sjw: false,
    preScaler: false,
    freq: true,
    zlgSpec: false,
    can: {},
    canFd: {}
  },
  cansub: {
    clock: true,
    timeSeg1: true,
    timeSeg2: true,
    sjw: true,
    preScaler: true,
    freq: true,
    zlgSpec: false,
    can: {
      clock: [{ clock: '80', name: '80' }],
      preScaler: {
        min: 1,
        max: 512
      },
      tsg1: {
        min: 2,
        max: 256
      },
      tsg2: {
        min: 2,
        max: 128
      },
      bitrate: {
        sjw: 4,
        timeSeg1: 63,
        timeSeg2: 16,
        preScaler: 2,
        freq: 500000,
        clock: '80'
      }
    },
    canFd: {
      clock: [{ clock: '80', name: '80' }],
      preScaler: {
        min: 1,
        max: 32
      },
      tsg1: {
        min: 2,
        max: 256
      },
      tsg2: {
        min: 2,
        max: 128
      },
      bitrate: {
        sjw: 4,
        timeSeg1: 63,
        timeSeg2: 16,
        preScaler: 2,
        freq: 500000,
        clock: '80'
      },
      bitratefd: {
        sjw: 4,
        timeSeg1: 15,
        timeSeg2: 4,
        preScaler: 2,
        freq: 2000000,
        clock: '80'
      }
    }
  },
  cortexcan: {
    clock: true,
    timeSeg1: true,
    timeSeg2: true,
    sjw: true,
    preScaler: true,
    freq: true,
    zlgSpec: false,
    can: {
      clock: [{ clock: '120', name: '120' }],
      preScaler: { min: 1, max: 512 },
      tsg1: { min: 2, max: 256 },
      tsg2: { min: 1, max: 128 },
      bitrate: {
        sjw: 1,
        timeSeg1: 15,
        timeSeg2: 4,
        preScaler: 12,
        freq: 500000,
        clock: '120'
      },
      bitratefd: {
        sjw: 1,
        timeSeg1: 11,
        timeSeg2: 3,
        preScaler: 4,
        freq: 2000000,
        clock: '120'
      }
    },
    canFd: {
      clock: [{ clock: '120', name: '120' }],
      preScaler: { min: 1, max: 512 },
      tsg1: { min: 2, max: 256 },
      tsg2: { min: 1, max: 128 },
      bitrate: {
        sjw: 1,
        timeSeg1: 15,
        timeSeg2: 4,
        preScaler: 12,
        freq: 500000,
        clock: '120'
      },
      bitratefd: {
        sjw: 1,
        timeSeg1: 11,
        timeSeg2: 3,
        preScaler: 4,
        freq: 2000000,
        clock: '120'
      }
    }
  }
}

/** Look up the currently selected candle device from the device list */
function getSelectedCandleDevice(): CanDevice | undefined {
  if (props.vendor !== 'candle') return undefined
  // Explicitly check for empty string or null/undefined (handle can be 0!)
  if (data.value.handle === '' || data.value.handle == null) return undefined
  return deviceList.value.find((d) => d.handle === data.value.handle)
}

/** Build dynamic candle config from the selected device's BT_CONST / BT_CONST_EXT capabilities */
function getCandleDynamicConfig(isFd: boolean) {
  const dev = getSelectedCandleDevice()
  const cap = dev?.extra?.candle?.cap
  if (!cap) {
    // No device selected yet, fallback to static config
    return configInfo.candle[isFd ? 'canFd' : 'can']
  }

  const clockMhz = Math.round(cap.fclk_can / 1000000)
  const clockStr = String(clockMhz)

  const arbLimits = {
    preScaler: { min: cap.brp_min, max: cap.brp_max },
    tsg1: { min: cap.tseg1_min, max: cap.tseg1_max },
    tsg2: { min: cap.tseg2_min, max: cap.tseg2_max }
  }

  const baseConfig = {
    clock: [{ clock: clockStr, name: `${clockStr} (HW)` }],
    ...arbLimits,
    bitrate: {
      sjw: Math.min(1, cap.sjw_max),
      timeSeg1: Math.min(13, cap.tseg1_max),
      timeSeg2: Math.max(2, cap.tseg2_min),
      preScaler: Math.min(10, cap.brp_max),
      freq: 500000,
      clock: clockStr
    }
  }

  if (isFd && dev?.extra?.candle?.dataCap) {
    const dataCap = dev.extra.candle?.dataCap
    // Only add FD defaults; validation limits stay from bt_const (baseConfig)
    // so both arb and data rows are validated against arbitration constraints
    return {
      ...baseConfig,
      bitratefd: {
        sjw: Math.min(1, dataCap.sjw_max),
        timeSeg1: Math.min(7, dataCap.tseg1_max),
        timeSeg2: Math.max(2, dataCap.tseg2_min),
        preScaler: Math.min(4, dataCap.brp_max),
        freq: 2000000,
        clock: clockStr
      }
    }
  }

  return baseConfig
}

const showCandleTimingTable = computed(() => {
  if (props.vendor !== 'candle') return false
  if (data.value.handle === '' || data.value.handle == null) return false
  const dev = getSelectedCandleDevice()
  return !!dev?.extra?.candle?.cap
})

const showCanFdCheckbox = computed(() => {
  if (props.vendor !== 'candle') return true
  const dev = getSelectedCandleDevice()
  return !!dev?.extra?.candle?.fdSupported
})

const selectedCandleClock = computed(() => {
  if (props.vendor !== 'candle') return null
  const dev = getSelectedCandleDevice()
  if (!dev?.extra?.candle?.cap || !dev.extra.candle.cap.fclk_can) return null
  return Math.round(dev.extra.candle.cap.fclk_can / 1000000)
})

const vendorConfigLimit = computed(() => {
  if (props.vendor === 'candle') {
    return getCandleDynamicConfig(data.value.canfd)
  }
  return configInfo[props.vendor][data.value.canfd ? 'canFd' : 'can']
})

const gridOptions = computed(() => {
  const v: VxeGridProps<CanBitrate> = {
    border: true,
    size: 'mini',
    minHeight: 30,
    columnConfig: {
      resizable: true
    },
    editConfig: {
      trigger: 'click',
      mode: 'row',
      autoClear: true
    },
    rowClassName: ({ rowIndex }) => {
      if (rowIndex == 0 && error0.value) {
        return 'can-node-error-row'
      }
      if (rowIndex == 1 && error1.value) {
        return 'can-node-error-row'
      }
      return ''
    },
    columns: [
      // {
      //   field: 'clock',
      //   title: 'Clock',
      //   minWidth: 180,
      //   visible: configInfo[props.vendor].clock,
      //   editRender: {},
      //   slots: { edit: 'edit_clock', default: 'default_clock' }
      // },
      {
        field: 'time',

        fixed: 'left',
        width: 60,
        visible: configInfo[props.vendor].time,

        slots: { default: 'default_time' }
      },
      {
        field: 'freq',
        title: i18next.t('uds.hardware.canNode.table.frequency'),
        minWidth: 150,
        fixed: 'left',
        visible: configInfo[props.vendor].freq,
        editRender: {},
        slots: { edit: 'edit_freq' }
      },
      {
        field: 'timeSeg1',
        title: i18next.t('uds.hardware.canNode.table.tseg1'),
        width: 150,
        visible: configInfo[props.vendor].timeSeg1,
        editRender: {},
        slots: { edit: 'edit_timeSeg1' }
      },
      {
        field: 'timeSeg2',
        title: i18next.t('uds.hardware.canNode.table.tseg2'),
        width: 150,
        visible: configInfo[props.vendor].timeSeg2,
        editRender: {},
        slots: { edit: 'edit_timeSeg2' }
      },
      {
        field: 'sjw',
        title: i18next.t('uds.hardware.canNode.table.sjw'),
        width: 150,
        visible: configInfo[props.vendor].sjw,
        editRender: {},
        slots: { edit: 'edit_sjw' }
      },
      {
        field: 'preScaler',
        title: i18next.t('uds.hardware.canNode.table.preScaler'),
        width: 150,
        visible: configInfo[props.vendor].preScaler,
        editRender: {},
        slots: { edit: 'edit_preScaler' }
      },
      {
        field: 'zlgSpec',
        title: i18next.t('uds.hardware.canNode.table.zlgSpec'),
        minWidth: 300,
        visible: configInfo[props.vendor].zlgSpec,
        editRender: {},
        slots: { edit: 'edit_zlg' }
      },
      {
        field: 'baudrate',
        title: i18next.t('uds.hardware.canNode.table.baudrate'),
        align: 'center',
        fixed: 'right',
        minWidth: 200,
        slots: { default: 'default_baudrate' }
      }
    ],
    data: tableList.value
  }
  return v
})

const dbList = computed(() => {
  const list: { label: string; value: string; filePath?: string }[] = []
  for (const key of Object.keys(devices.database.can)) {
    list.push({
      label: devices.database.can[key].name,
      value: key,
      filePath: devices.database.can[key].filePath
    })
  }
  return list
})

function canFdChange() {
  nextTick(() => {
    if (vendorConfigLimit.value.clock) {
      // The FD clock list may not contain the classic clock. Keep the requested
      // bit rate by changing the prescaler instead of letting the new clock rewrite it.
      if (!vendorConfigLimit.value.clock.some((item) => item.clock == data.value.bitrate.clock)) {
        const nextClock = Number(vendorConfigLimit.value.clock[0].clock)
        const quanta = data.value.bitrate.timeSeg1 + data.value.bitrate.timeSeg2 + 1
        const prescaler = prescalerForRequestedRate(nextClock, data.value.bitrate.freq, quanta)
        nominalSyncHold = true
        data.value.bitrate.clock = vendorConfigLimit.value.clock[0].clock
        data.value.bitrate.preScaler = prescaler
        nextTick(() => {
          nominalSyncHold = false
        })
      }
    }
    if (data.value.canfd) {
      if (!data.value.bitratefd) {
        if (vendorConfigLimit.value.bitratefd) {
          data.value.bitratefd = cloneDeep(vendorConfigLimit.value.bitratefd)
        } else {
          data.value.bitratefd = cloneDeep(data.value.bitrate)
        }
      }
    }
    ruleFormRef.value?.validateField('bitrate')
    if (data.value.canfd) {
      ruleFormRef.value?.validateField('bitratefd')
    }
  })
}

onMounted(() => {
  if (editIndex.value == '' && vendorConfigLimit.value.bitrate) {
    data.value.bitrate = cloneDeep(vendorConfigLimit.value.bitrate)
  }
  // ruleFormRef.value?.validate()
})

//peak baudrate calc
/*
sjw<=tseg2<=tseg1
f_clock=20000000,nom_brp=1,nom_tseg1=14,nom_tseg2=5,nom_sjw=1  sample point = (tseg1+1)/(tseg1+tseg2+1) =15/20
f_clock=20000000,nom_brp=5,nom_tseg1=2,nom_tseg2=1,nom_sjw=1  sample point = (tseg1+1)/(tseg1+tseg2+1) =3/4
f_clock=20000000,nom_brp=1,nom_tseg1=14,nom_tseg2=5,nom_sjw=5  sample point = (tseg1+1)/(tseg1+tseg2+1) =15/20
*/

function getBaudrateSP(speed: CanBitrate, index: number) {
  if (
    props.vendor == 'peak' ||
    props.vendor == 'kvaser' ||
    props.vendor == 'toomoss' ||
    props.vendor == 'vector' ||
    props.vendor == 'candle' ||
    props.vendor == 'cansub' ||
    props.vendor == 'cortexcan'
  ) {
    let f_clock = Number(speed.clock || 80) * 1000000
    if (index == 1) {
      f_clock = Number(data.value.bitrate.clock || 80) * 1000000
    }
    const nom_brp = speed.preScaler
    const nom_tseg1 = speed.timeSeg1
    const nom_tseg2 = speed.timeSeg2
    const nom_sjw = speed.sjw
    const sample_point = (nom_tseg1 + 1) / (nom_tseg1 + nom_tseg2 + 1)
    const baudrate = f_clock / (nom_brp * (nom_tseg1 + nom_tseg2 + 1))
    return `${(baudrate / 1000).toFixed(0)}K / ${(sample_point * 100).toFixed(2)}%`
  } else if (props.vendor == 'simulate' || props.vendor == 'renode') {
    return `${speed.freq / 1000}K/ ${i18next.t('uds.hardware.canNode.messages.dontCare')}`
  } else if (props.vendor == 'zlg') {
    if (data.value.bitrate.zlgSpec) {
      return i18next.t('uds.hardware.canNode.messages.zlgCheckCalculator')
    } else {
      return speed.freq ? `${speed.freq}Hz` : ''
    }
  }

  return ''
}

const deviceList = ref<CanDevice[]>([])
const deviceLoading = ref(false)
const deviceError = ref('')

// Sync clock frequency from the selected candle device's actual hardware capability.
// Watches both deviceList (async load) and handle (user selection) for candle devices only.
/** Pick the best (tseg1, tseg2, prescaler) for candle hardware that exactly matches freq */
function autoPickCandleTiming(
  freq: number,
  cap: {
    brp_min: number
    brp_max: number
    tseg1_min: number
    tseg1_max: number
    tseg2_min: number
    tseg2_max: number
    sjw_max: number
  },
  clockHz: number
) {
  const results: { t1: number; t2: number; sp: number; sjw: number; presc: number }[] = []
  for (let presc = cap.brp_min; presc <= cap.brp_max; presc++) {
    if (clockHz % presc !== 0) continue
    const totalTq = clockHz / (presc * freq)
    if (totalTq !== Math.floor(totalTq)) continue
    for (let t1 = cap.tseg1_min; t1 <= cap.tseg1_max; t1++) {
      const t2 = totalTq - t1 - 1
      if (t2 < cap.tseg2_min || t2 > cap.tseg2_max) continue
      if (t1 < t2) continue
      results.push({
        t1,
        t2,
        sp: Math.round(((t1 + 1) / (t1 + t2 + 1)) * 10000) / 100,
        sjw: Math.min(1, cap.sjw_max),
        presc
      })
    }
  }
  if (!results.length) return null
  // Prefer sample point in 75%-85%, closest to 80%
  const inRange = results.filter((r) => r.sp >= 75 && r.sp <= 85)
  const pool = inRange.length > 0 ? inRange : results
  let best = pool[0]
  for (const r of pool) {
    if (Math.abs(r.sp - 80) < Math.abs(best.sp - 80)) best = r
  }
  return best
}

watch([deviceList, () => data.value.handle], () => {
  if (props.vendor !== 'candle') return
  const dev = getSelectedCandleDevice()
  if (!dev?.extra?.candle?.cap) return
  // Disable CAN FD if the selected device doesn't support it
  if (!dev.extra.candle?.fdSupported && data.value.canfd) {
    data.value.canfd = false
  }
  const clockMhz = Math.round(dev.extra.candle.cap.fclk_can / 1000000)
  const clockStr = String(clockMhz)
  const clockChanged = data.value.bitrate.clock !== clockStr
  if (clockChanged) {
    data.value.bitrate.clock = clockStr
    if (data.value.bitratefd) {
      data.value.bitratefd.clock = clockStr
    }
  }
  // Auto-pick timing params that match the current freq with device's actual clock
  const best = autoPickCandleTiming(
    data.value.bitrate.freq,
    dev.extra.candle.cap,
    clockMhz * 1000000
  )
  if (best) {
    data.value.bitrate.timeSeg1 = best.t1
    data.value.bitrate.timeSeg2 = best.t2
    data.value.bitrate.sjw = best.sjw
    data.value.bitrate.preScaler = best.presc
  }
  nextTick(() => {
    ruleFormRef.value?.validateField('bitrate')
    if (data.value.canfd) {
      ruleFormRef.value?.validateField('bitratefd')
    }
  })
})

// When user edits the baud rate, auto-pick optimal timing for candle
watch(
  () => [data.value.bitrate.freq, data.value.bitratefd?.freq],
  () => {
    if (props.vendor !== 'candle') return
    const dev = getSelectedCandleDevice()
    if (!dev?.extra?.candle?.cap) return
    const clockHz = (selectedCandleClock.value ?? 0) * 1000000
    if (!clockHz) return

    const best = autoPickCandleTiming(data.value.bitrate.freq, dev.extra.candle.cap, clockHz)
    if (best) {
      data.value.bitrate.timeSeg1 = best.t1
      data.value.bitrate.timeSeg2 = best.t2
      data.value.bitrate.sjw = best.sjw
      data.value.bitrate.preScaler = best.presc
    }
    if (data.value.canfd && data.value.bitratefd && dev.extra.candle?.dataCap) {
      const bestFd = autoPickCandleTiming(
        data.value.bitratefd.freq,
        dev.extra.candle.dataCap,
        clockHz
      )
      if (bestFd) {
        data.value.bitratefd.timeSeg1 = bestFd.t1
        data.value.bitratefd.timeSeg2 = bestFd.t2
        data.value.bitratefd.sjw = bestFd.sjw
        data.value.bitratefd.preScaler = bestFd.presc
      }
    }
    nextTick(() => {
      ruleFormRef.value?.validateField('bitrate')
      if (data.value.canfd) ruleFormRef.value?.validateField('bitratefd')
    })
  }
)

const CORTEXCAN_CLOCK_HZ = 120_000_000
const CORTEXCAN_NOMINAL_LIMITS = { preScaler: 512, tseg1: 256, tseg2: 128 }
const CORTEXCAN_DATA_LIMITS = { preScaler: 32, tseg1: 32, tseg2: 16 }

function autoPickCortexCanTiming(freq: number, isFd: boolean) {
  if (!Number.isFinite(freq) || freq <= 0) return null
  const limits = isFd ? CORTEXCAN_DATA_LIMITS : CORTEXCAN_NOMINAL_LIMITS
  const results: { t1: number; t2: number; sp: number; sjw: number; presc: number }[] = []
  for (let presc = 1; presc <= limits.preScaler; presc++) {
    if (CORTEXCAN_CLOCK_HZ % presc !== 0) continue
    const totalTq = CORTEXCAN_CLOCK_HZ / (presc * freq)
    if (!Number.isInteger(totalTq)) continue
    for (let t1 = 2; t1 <= limits.tseg1 && t1 <= totalTq - 2; t1++) {
      const t2 = totalTq - t1 - 1
      if (t2 < 1 || t2 > limits.tseg2) continue
      if (t1 < t2) continue
      results.push({
        t1,
        t2,
        sp: Math.round(((t1 + 1) / (t1 + t2 + 1)) * 10000) / 100,
        sjw: 1,
        presc
      })
    }
  }
  if (!results.length) return null
  const inRange = results.filter((r) => r.sp >= 75 && r.sp <= 85)
  const pool = inRange.length > 0 ? inRange : results
  let best = pool[0]
  for (const r of pool) {
    if (Math.abs(r.sp - 80) < Math.abs(best.sp - 80)) best = r
  }
  return best
}

let cortexcanAutoSync = false
function applyCortexCanTiming(row: CanBitrate, isFd: boolean) {
  const best = autoPickCortexCanTiming(Number(row.freq), isFd)
  if (!best) return
  row.timeSeg1 = best.t1
  row.timeSeg2 = best.t2
  row.sjw = best.sjw
  row.preScaler = best.presc
}

watch(
  () => data.value.bitrate.freq,
  () => {
    if (!cortexcanAutoSync || props.vendor !== 'cortexcan') return
    applyCortexCanTiming(data.value.bitrate, false)
    nextTick(() => {
      ruleFormRef.value?.validateField('bitrate')
      if (data.value.canfd) ruleFormRef.value?.validateField('bitratefd')
    })
  }
)

watch(
  () => data.value.bitratefd?.freq,
  () => {
    if (!cortexcanAutoSync || props.vendor !== 'cortexcan' || !data.value.bitratefd) return
    applyCortexCanTiming(data.value.bitratefd, true)
    nextTick(() => {
      if (data.value.canfd) ruleFormRef.value?.validateField('bitratefd')
    })
  }
)

async function getDevice() {
  if (deviceLoading.value) return
  deviceLoading.value = true
  deviceError.value = ''
  try {
    deviceList.value = await window.electron.ipcRenderer.invoke(
      'ipc-get-can-devices',
      props.vendor.toUpperCase()
    )
  } catch (error) {
    deviceError.value = errorParse(String(error))
    if (props.vendor === 'etas') {
      deviceList.value = []
    } else {
      ElMessage.error(deviceError.value)
    }
  } finally {
    deviceLoading.value = false
  }
}

const nameCheck = (rule: any, value: any, callback: any) => {
  if (value) {
    for (const id of Object.keys(devices.devices)) {
      const hasName = devices.devices[id].canDevice?.name
      if (hasName == value && id != editIndex.value) {
        callback(new Error(i18next.t('uds.hardware.canNode.validation.nameExists')))
      }
    }
    callback()
  } else {
    callback(new Error(i18next.t('uds.hardware.canNode.validation.inputNodeName')))
  }
}
const error0 = ref(false)
const error1 = ref(false)
const bitrateCheck = (rule: any, value: any, callback: any) => {
  error0.value = false
  error1.value = false
  if (props.vendor === 'etas') {
    if (
      tableList.value.some(({ freq }) => !Number.isInteger(freq) || freq <= 0 || freq > 0xffffffff)
    ) {
      return callback(new Error(i18next.t('uds.hardware.canNode.validation.invalidBitrate')))
    }
    return callback()
  }
  if (tracksNominalFreq(props.vendor)) {
    const { bitrate, bitratefd, canfd } = data.value
    const nominal = bitrateMismatch(bitrate)
    const fd = canfd && bitratefd ? bitrateMismatch(bitratefd, Number(bitrate.clock)) : undefined
    const mismatch = nominal ?? fd
    if (mismatch) {
      error0.value = !!nominal
      error1.value = !!fd
      if (!isValidBitrateHz(mismatch.frequencyHz)) {
        const key = nominal ? 'inputFrequency' : 'inputDataFrequency'
        return callback(new Error(i18next.t(`uds.hardware.canNode.validation.${key}`)))
      }
      const key = nominal ? 'inputCorrectFrequency' : 'inputCorrectDataFrequency'
      return callback(
        new Error(
          i18next.t(`uds.hardware.canNode.validation.${key}`, {
            freq: mismatch.timingHz
          })
        )
      )
    }
  }
  if (
    props.vendor == 'peak' ||
    props.vendor == 'kvaser' ||
    props.vendor == 'toomoss' ||
    props.vendor == 'candle' ||
    props.vendor == 'cansub' ||
    props.vendor == 'cortexcan'
  ) {
    if (data.value.bitrate.clock == undefined) {
      callback(new Error(i18next.t('uds.hardware.canNode.validation.selectClock')))
    }
    //must be in clockList
    // if (!clockList.value.some((item) => item.clock == data.value.bitrate.clock)) {
    //   callback(new Error('Please select correct clock'))
    // }
    if (data.value.bitrate.timeSeg1 + 1 < data.value.bitrate.timeSeg2) {
      error0.value = true
      callback(new Error(i18next.t('uds.hardware.canNode.validation.tseg1GreaterThanTseg2')))
    }
    if (data.value.bitrate.sjw > data.value.bitrate.timeSeg2) {
      error0.value = true
      callback(new Error(i18next.t('uds.hardware.canNode.validation.sjwLessThanTseg2')))
    }
    //brp from 1-1024
    if (vendorConfigLimit.value.preScaler) {
      if (
        data.value.bitrate.preScaler < vendorConfigLimit.value.preScaler.min ||
        data.value.bitrate.preScaler > vendorConfigLimit.value.preScaler.max
      ) {
        error0.value = true
        callback(
          new Error(
            i18next.t('uds.hardware.canNode.validation.prescaleBetween', {
              min: vendorConfigLimit.value.preScaler.min,
              max: vendorConfigLimit.value.preScaler.max
            })
          )
        )
      }
    }

    if (vendorConfigLimit.value.tsg1) {
      if (
        data.value.bitrate.timeSeg1 < vendorConfigLimit.value.tsg1.min ||
        data.value.bitrate.timeSeg1 > vendorConfigLimit.value.tsg1.max
      ) {
        error0.value = true
        callback(
          new Error(
            i18next.t('uds.hardware.canNode.validation.tseg1Between', {
              min: vendorConfigLimit.value.tsg1.min,
              max: vendorConfigLimit.value.tsg1.max
            })
          )
        )
      }
    }
    if (vendorConfigLimit.value.tsg2) {
      if (
        data.value.bitrate.timeSeg2 < vendorConfigLimit.value.tsg2.min ||
        data.value.bitrate.timeSeg2 > vendorConfigLimit.value.tsg2.max
      ) {
        error0.value = true
        callback(
          new Error(
            i18next.t('uds.hardware.canNode.validation.tseg2Between', {
              min: vendorConfigLimit.value.tsg2.min,
              max: vendorConfigLimit.value.tsg2.max
            })
          )
        )
      }
    }

    if (data.value.canfd && data.value.bitratefd) {
      if (data.value.bitratefd.timeSeg1 + 1 <= data.value.bitratefd.timeSeg2) {
        error1.value = true
        callback(new Error(i18next.t('uds.hardware.canNode.validation.dataTseg1GreaterThanTseg2')))
      }
      if (data.value.bitratefd.sjw > data.value.bitratefd.timeSeg2) {
        error1.value = true
        callback(new Error(i18next.t('uds.hardware.canNode.validation.dataSjwLessThanTseg2')))
      }
      if (vendorConfigLimit.value.preScaler) {
        if (
          data.value.bitratefd.preScaler < vendorConfigLimit.value.preScaler.min ||
          data.value.bitratefd.preScaler > vendorConfigLimit.value.preScaler.max
        ) {
          error1.value = true
          callback(
            new Error(
              i18next.t('uds.hardware.canNode.validation.dataPrescaleBetween', {
                min: vendorConfigLimit.value.preScaler.min,
                max: vendorConfigLimit.value.preScaler.max
              })
            )
          )
        }
      }
      if (vendorConfigLimit.value.tsg1) {
        if (
          data.value.bitratefd.timeSeg1 < vendorConfigLimit.value.tsg1.min ||
          data.value.bitratefd.timeSeg1 > vendorConfigLimit.value.tsg1.max
        ) {
          error1.value = true
          callback(
            new Error(
              i18next.t('uds.hardware.canNode.validation.dataTseg1Between', {
                min: vendorConfigLimit.value.tsg1.min,
                max: vendorConfigLimit.value.tsg1.max
              })
            )
          )
        }
      }
      if (vendorConfigLimit.value.tsg2) {
        if (
          data.value.bitratefd.timeSeg2 < vendorConfigLimit.value.tsg2.min ||
          data.value.bitratefd.timeSeg2 > vendorConfigLimit.value.tsg2.max
        ) {
          error1.value = true
          callback(
            new Error(
              i18next.t('uds.hardware.canNode.validation.dataTseg2Between', {
                min: vendorConfigLimit.value.tsg2.min,
                max: vendorConfigLimit.value.tsg2.max
              })
            )
          )
        }
      }
    }
    if (
      props.vendor == 'toomoss' ||
      props.vendor == 'peak' ||
      props.vendor == 'candle' ||
      props.vendor == 'cansub' ||
      props.vendor == 'cortexcan'
    ) {
      const calcFreq =
        (Number(data.value.bitrate.clock || 40) * 1000000) /
        (data.value.bitrate.preScaler *
          (data.value.bitrate.timeSeg1 + data.value.bitrate.timeSeg2 + 1))
      if (calcFreq != data.value.bitrate.freq) {
        error0.value = true
        callback(
          new Error(
            i18next.t('uds.hardware.canNode.validation.inputCorrectFrequency', { freq: calcFreq })
          )
        )
      }
      if (data.value.canfd && data.value.bitratefd) {
        const calcFreq =
          (Number(data.value.bitrate.clock || 40) * 1000000) /
          (data.value.bitratefd.preScaler *
            (data.value.bitratefd.timeSeg1 + data.value.bitratefd.timeSeg2 + 1))
        if (calcFreq != data.value.bitratefd.freq) {
          error1.value = true
          callback(
            new Error(
              i18next.t('uds.hardware.canNode.validation.inputCorrectDataFrequency', {
                freq: calcFreq
              })
            )
          )
        }
      }
    }
  } else if (props.vendor == 'zlg') {
    if (data.value.bitrate.zlgSpec) {
      callback()
    } else {
      if (data.value.bitrate.freq) {
        if (data.value.canfd && data.value.bitratefd) {
          if (data.value.bitratefd.freq) {
            callback()
          } else {
            error1.value = true
            callback(new Error(i18next.t('uds.hardware.canNode.validation.inputDataFrequency')))
          }
        } else {
          callback()
        }
      } else {
        error0.value = true
        callback(new Error(i18next.t('uds.hardware.canNode.validation.inputFrequency')))
      }
    }
  }
  callback()
}

const rules: FormRules<CanBaseInfo> = {
  name: [{ required: true, trigger: 'blur', validator: nameCheck }],
  handle: [
    {
      required: true,
      message: i18next.t('uds.hardware.canNode.validation.selectDevice'),
      trigger: 'change'
    },
    {
      trigger: 'change',
      validator: (_rule, handle, callback) => {
        if (props.vendor === 'etas' && handle) {
          for (const [id, device] of Object.entries(devices.devices)) {
            const can = device.canDevice
            if (id !== editIndex.value && can?.vendor === 'etas' && can.handle === handle) {
              return callback(
                new Error(
                  i18next.t('uds.hardware.canNode.validation.etasChannelInUse', { name: can.name })
                )
              )
            }
          }
        }
        callback()
      }
    }
  ],
  cansubHost: [
    {
      required: props.vendor === 'cansub',
      message: i18next.t('uds.hardware.canNode.validation.inputCansubHost'),
      trigger: 'blur'
    }
  ],
  'bitrate.clock': {
    required: configInfo[props.vendor].clock,
    type: 'number',
    message: i18next.t('uds.hardware.canNode.validation.clockMustBeNumber'),
    transform(value: string) {
      return Number(value)
    }
  },
  bitrate: [
    {
      validator: bitrateCheck
    }
  ],
  bitratefd: [
    {
      validator: bitrateCheck
    }
  ]
}

const editIndex = ref(props.index)

const emits = defineEmits(['change'])
const onSubmit = () => {
  ruleFormRef.value?.validate((valid) => {
    if (valid) {
      data.value.vendor = props.vendor
      if (editIndex.value == '') {
        const id = v4()
        data.value.id = id
        devices.devices[id] = {
          type: 'can',
          canDevice: cloneDeep(data.value)
        }
        emits('change', id, data.value.name)
      } else {
        data.value.id = editIndex.value
        devices.devices[editIndex.value].canDevice = cloneDeep(data.value)
        emits('change', editIndex.value, data.value.name)
      }
      dataModify.value = false
    }
  })
}
const dataModify = defineModel<boolean>({
  default: false
})
let watcher: any

onBeforeMount(() => {
  getDevice()
  if (editIndex.value) {
    const editData = devices.devices[editIndex.value]
    if (editData && editData.type == 'can' && editData.canDevice) {
      data.value = cloneDeep(editData.canDevice)
      if (data.value.database && devices.database.can[data.value.database] == undefined) {
        data.value.database = undefined
      }
    } else {
      data.value.name = `${canVendorLabel(props.vendor)}_${Object.keys(devices.devices).length}`
      editIndex.value = ''
    }
  }
  if (props.vendor === 'renode') {
    data.value.renodeHost ??= RENODE_DEFAULT_HOST
    data.value.renodePort ??= RENODE_DEFAULT_PORT
    data.value.renodeMachine ??= RENODE_DEFAULT_MACHINE
    data.value.renodeBus ??= RENODE_DEFAULT_BUS
  }
  if (props.vendor === 'etas' && data.value.canfd && !data.value.bitratefd) {
    data.value.bitratefd = cloneDeep(configInfo.etas.canFd.bitratefd)
  }
})
onMounted(() => {
  // Defer watcher to next tick so VXE-Table's _X_ROW_KEY injection
  // on bitrate rows doesn't trigger false dirty detection
  nextTick(() => {
    watcher = watch(
      data,
      () => {
        dataModify.value = true
      },
      { deep: true }
    )
    nominalSyncHold = false
    cortexcanAutoSync = true
  })
})
onUnmounted(() => {
  watcher?.()
})

const showCalculator = (row: CanBitrate) => {
  calculatorVisible.value = true
  currentRow.value = row
}

const calculatorVisible = ref(false)
const currentRow = ref<CanBitrate | null>(null)

function tracksNominalFreq(vendor: string) {
  return vendor === 'kvaser' || vendor === 'vector'
}

// True while loading a saved device or applying our own prescaler update.
// Those changes must not be treated as the user editing the timing.
let nominalSyncHold = true

function syncNominalFreq(row: CanBitrate, clockMHz: number) {
  const hz = nominalBitrateHz(row, clockMHz)
  if (hz > 0) row.freq = hz
}

watch(
  () =>
    tracksNominalFreq(props.vendor)
      ? [
          data.value.bitrate.clock,
          data.value.bitrate.preScaler,
          data.value.bitrate.timeSeg1,
          data.value.bitrate.timeSeg2,
          data.value.bitrate.freq,
          data.value.bitratefd?.preScaler,
          data.value.bitratefd?.timeSeg1,
          data.value.bitratefd?.timeSeg2,
          data.value.bitratefd?.freq
        ]
      : null,
  (now, prev) => {
    if (!tracksNominalFreq(props.vendor)) return
    const update = planNominalUpdate({
      held: nominalSyncHold,
      clockMHz: Number(data.value.bitrate.clock || 16),
      prev,
      next: now
    })
    if (update.holdEcho) {
      nominalSyncHold = true
      nextTick(() => {
        nominalSyncHold = false
      })
    }
    if (update.nominalPrescaler != null) data.value.bitrate.preScaler = update.nominalPrescaler
    if (update.nominalFreq != null) data.value.bitrate.freq = update.nominalFreq
    const fd = data.value.bitratefd
    if (!fd) return
    if (update.fdPrescaler != null) fd.preScaler = update.fdPrescaler
    if (update.fdFreq != null) fd.freq = update.fdFreq
  }
)

const handleCalculatorResult = (result: any) => {
  if (currentRow.value) {
    const index = tableList.value.indexOf(currentRow.value)

    if (index == 0) {
      data.value.bitrate.timeSeg1 = result.t1
      data.value.bitrate.timeSeg2 = result.t2
      data.value.bitrate.sjw = result.sjw
      data.value.bitrate.preScaler = result.presc
      if (tracksNominalFreq(props.vendor)) {
        syncNominalFreq(data.value.bitrate, Number(data.value.bitrate.clock || 16))
      }
    } else if (index == 1 && data.value.bitratefd) {
      data.value.bitratefd.timeSeg1 = result.t1
      data.value.bitratefd.timeSeg2 = result.t2
      data.value.bitratefd.sjw = result.sjw
      data.value.bitratefd.preScaler = result.presc
      if (tracksNominalFreq(props.vendor)) {
        syncNominalFreq(data.value.bitratefd, Number(data.value.bitrate.clock || 16))
      }
    }
    nextTick(() => {
      ruleFormRef.value?.validateField('bitrate')
      if (data.value.canfd && data.value.bitratefd) {
        ruleFormRef.value?.validateField('bitratefd')
      }
    })
  }
}

// Expose save method for parent component to call
function save() {
  return new Promise<boolean>((resolve) => {
    ruleFormRef.value?.validate((valid) => {
      if (valid) {
        data.value.vendor = props.vendor
        if (editIndex.value == '') {
          const id = v4()
          data.value.id = id
          devices.devices[id] = {
            type: 'can',
            canDevice: cloneDeep(data.value)
          }
          emits('change', id, data.value.name)
        } else {
          data.value.id = editIndex.value
          devices.devices[editIndex.value].canDevice = cloneDeep(data.value)
          emits('change', editIndex.value, data.value.name)
        }
        dataModify.value = false
        resolve(true)
      } else {
        resolve(false)
      }
    })
  })
}
defineExpose({ save })
</script>
<style scoped>
.hardware {
  margin: 20px;
}

.etas-status {
  margin-top: 8px;
  overflow-wrap: anywhere;
}

.vm {
  display: flex;
  align-items: center;
  /* 垂直居中对齐 */
}

.question-icon {
  margin-left: 4px;
  font-size: 14px;
  color: var(--el-text-color-secondary);
  cursor: help;
}
</style>
<style>
.can-node-error-row {
  background-color: var(--el-color-danger-light-3);
}
</style>
