<template>
  <div style="display: relative">
    <el-tabs v-model="activeName" style="width: 600px">
      <el-tab-pane :label="i18next.t('uds.network.logConfig.tabs.general')" name="general">
        <div style="height: 270px; width: 570px; overflow-y: auto">
          <el-form
            ref="ruleFormRef"
            :model="formData"
            label-width="100px"
            :rules="rules"
            size="small"
            :disabled="globalStart"
            hide-required-asterisk
          >
            <el-form-item
              :label="i18next.t('uds.network.logConfig.labels.name')"
              prop="name"
              required
            >
              <el-input
                v-model="formData.name"
                :placeholder="i18next.t('uds.network.logConfig.placeholders.name')"
              />
            </el-form-item>

            <el-form-item
              :label="i18next.t('uds.network.logConfig.labels.logEnable')"
              prop="disabled"
            >
              <el-switch
                :model-value="!formData.disabled"
                :active-text="i18next.t('uds.network.logConfig.options.enabled')"
                :inactive-text="i18next.t('uds.network.logConfig.options.disabled')"
                @update:model-value="formData.disabled = !$event"
              />
            </el-form-item>
            <el-form-item :label="i18next.t('uds.network.logConfig.labels.transport')" prop="type">
              <el-select
                v-model="formData.type"
                :placeholder="i18next.t('uds.network.logConfig.placeholders.transport')"
              >
                <el-option :label="i18next.t('uds.network.logConfig.options.file')" value="file" />
                <el-option
                  :label="i18next.t('uds.network.logConfig.options.socket')"
                  value="socket"
                  disabled
                />
              </el-select>
            </el-form-item>
            <el-form-item :label="i18next.t('uds.network.logConfig.labels.format')" prop="format">
              <el-select
                v-model="formData.format"
                :placeholder="i18next.t('uds.network.logConfig.placeholders.format')"
              >
                <el-option
                  :label="i18next.t('uds.network.logConfig.options.ascFormat')"
                  value="asc"
                />
                <el-option
                  :label="i18next.t('uds.network.logConfig.options.blfFormat')"
                  value="blf"
                />
                <el-option
                  :label="i18next.t('uds.network.logConfig.options.csvFormat')"
                  value="csv"
                  disabled
                />
              </el-select>
            </el-form-item>
            <el-form-item
              v-if="formData.format == 'blf'"
              :label="i18next.t('uds.network.logConfig.labels.compression')"
            >
              <el-select
                v-model="formData.compression"
                :placeholder="i18next.t('uds.network.logConfig.placeholders.compressionLevel')"
              >
                <el-option
                  :label="i18next.t('uds.network.logConfig.options.defaultCompression')"
                  :value="-1"
                />
                <el-option
                  :label="i18next.t('uds.network.logConfig.options.noCompression')"
                  :value="0"
                />
                <el-option
                  :label="i18next.t('uds.network.logConfig.options.fastCompression')"
                  :value="1"
                />
                <el-option
                  :label="i18next.t('uds.network.logConfig.options.balancedCompression')"
                  :value="6"
                />
                <el-option
                  :label="i18next.t('uds.network.logConfig.options.maxCompression')"
                  :value="9"
                />
              </el-select>
            </el-form-item>
            <el-form-item
              v-if="formData.type == 'file'"
              :label="i18next.t('uds.network.logConfig.labels.destinationFolder')"
              prop="path"
            >
              <el-input
                v-model="destinationFolder"
                :placeholder="i18next.t('uds.network.logConfig.placeholders.destinationFolder')"
              >
                <template #append>
                  <el-button size="small" @click="browseDirectory">{{
                    i18next.t('uds.network.logConfig.buttons.browse')
                  }}</el-button>
                </template>
              </el-input>
            </el-form-item>
            <el-form-item
              v-if="formData.type == 'file'"
              :label="i18next.t('uds.network.logConfig.labels.fileNameRule')"
            >
              <div class="file-name-rule">
                <el-input
                  v-model="fileNameRule"
                  :placeholder="i18next.t('uds.network.logConfig.placeholders.fileNameRule')"
                >
                  <template #append>
                    <el-dropdown trigger="click" @command="insertFieldCode">
                      <el-button size="small">
                        {{ i18next.t('uds.network.logConfig.buttons.fieldCodes') }}
                        <el-icon class="el-icon--right"><ArrowDown /></el-icon>
                      </el-button>
                      <template #dropdown>
                        <el-dropdown-menu>
                          <el-dropdown-item :command="LOG_FILE_FIELD_CODES.localTime">
                            {{ i18next.t('uds.network.logConfig.fieldCodes.localTime') }}
                          </el-dropdown-item>
                          <el-dropdown-item :command="LOG_FILE_FIELD_CODES.loggerName">
                            {{ i18next.t('uds.network.logConfig.fieldCodes.loggerName') }}
                          </el-dropdown-item>
                          <el-dropdown-item :command="LOG_FILE_FIELD_CODES.projectName">
                            {{ i18next.t('uds.network.logConfig.fieldCodes.projectName') }}
                          </el-dropdown-item>
                        </el-dropdown-menu>
                      </template>
                    </el-dropdown>
                  </template>
                </el-input>
                <div class="file-name-example">
                  {{ i18next.t('uds.network.logConfig.messages.fileNameExample') }}:
                  {{ fileNamePreview }}
                </div>
              </div>
            </el-form-item>

            <el-form-item
              :label="i18next.t('uds.network.logConfig.labels.recordTypes')"
              prop="method"
            >
              <div>
                <el-checkbox
                  v-for="city in methods"
                  :key="city"
                  v-model="methodRef[city.value]"
                  border
                  :disabled="city.disabled || (city.value == 'LIN' && formData.format == 'blf')"
                  :label="city.label"
                  :value="city.value"
                  @change="handleMethodChange(city, $event)"
                >
                  {{ city.label }}
                </el-checkbox>
              </div>
            </el-form-item>
          </el-form>
        </div>
      </el-tab-pane>

      <el-tab-pane :label="i18next.t('uds.network.logConfig.tabs.connected')" name="Connected">
        <div
          style="
            text-align: center;
            padding-top: 10px;
            padding-bottom: 10px;
            width: 570px;
            height: 250px;
            overflow: auto;
          "
        >
          <el-transfer
            v-model="formData.channel"
            class="canit"
            style="text-align: left; display: inline-block"
            :data="allDeviceLabel"
            :titles="[
              i18next.t('uds.network.logConfig.transfer.valid'),
              i18next.t('uds.network.logConfig.transfer.assigned')
            ]"
          />
        </div>
      </el-tab-pane>
    </el-tabs>

    <!-- 添加底部按钮区域 -->
    <div style="float: right; margin-right: 30px">
      <el-button size="small" @click="handleCancel">{{
        i18next.t('uds.network.logConfig.buttons.cancel')
      }}</el-button>
      <el-button size="small" type="primary" :disabled="globalStart" @click="handleConfirm">{{
        i18next.t('uds.network.logConfig.buttons.ok')
      }}</el-button>
    </div>
  </div>
</template>
<script lang="ts" setup>
import { ArrowDown } from '@element-plus/icons-vue'
import { ref, onMounted, onUnmounted, computed, toRef, nextTick, watch, watchEffect } from 'vue'
import {
  CAN_ID_TYPE,
  CanBaseInfo,
  CanDevice,
  CanInterAction,
  CanMsgType,
  getDlcByLen
} from 'nodeCan/can'
import { useDataStore } from '@r/stores/data'
import buildIcon from '@iconify/icons-material-symbols/build-circle-outline-sharp'
import successIcon from '@iconify/icons-material-symbols/check-circle-outline'
import refreshIcon from '@iconify/icons-material-symbols/refresh'
import dangerIcon from '@iconify/icons-material-symbols/dangerous-outline-rounded'
import newIcon from '@iconify/icons-material-symbols/new-window'
import { Icon } from '@iconify/vue'
import { useProjectStore } from '@r/stores/project'
import { ElMessage, ElMessageBox, FormInstance, FormRules, TransferKey } from 'element-plus'
import { cloneDeep } from 'lodash'
import { TesterInfo } from 'nodeCan/tester'
import { getCeilInstance } from './udsView'
import { useGlobalStart } from '@r/stores/runtime'
import i18next from 'i18next'
import {
  CAN_LOG_METHODS,
  LIN_LOG_METHODS,
  isValidLogFileNameRule,
  LOG_FILE_FIELD_CODES,
  resolveLogFileName,
  resolveLogSelection
} from 'nodeCan/logFile'

const activeName = ref('general')
const props = defineProps<{
  editIndex: string
}>()
const globalStart = useGlobalStart()
const editIndex = toRef(props, 'editIndex')
const dataBase = useDataStore()
const methodRef = ref<Record<string, boolean>>({})
const project = useProjectStore()
const formData = ref(cloneDeep(dataBase.logs[editIndex.value]))
formData.value.channel ??= []
formData.value.method ??= []
if (formData.value.format === 'blf' && formData.value.compression === undefined) {
  formData.value.compression = -1
}
const initialPathInfo = window.path.parse(formData.value.path || '')
const initialDirectory = initialPathInfo.dir
  ? window.path.isAbsolute(initialPathInfo.dir) || !project.projectInfo.path
    ? initialPathInfo.dir
    : window.path.join(project.projectInfo.path, initialPathInfo.dir)
  : project.projectInfo.path
const destinationFolder = ref(initialDirectory)
const fileNameRule = ref(initialPathInfo.name || LOG_FILE_FIELD_CODES.localTime)
const projectName = computed(() => {
  if (!project.projectInfo.name) return ''
  return window.path.parse(project.projectInfo.name).name
})
const fileNamePreview = computed(() => {
  const fileName = resolveLogFileName(fileNameRule.value, {
    loggerName: formData.value.name,
    projectName: projectName.value
  })
  return `${fileName}.${formData.value.format}`
})

function buildConfiguredLogPath(): string {
  const fileName = `${fileNameRule.value.trim()}.${formData.value.format}`
  const selectedPath = window.path.join(destinationFolder.value.trim(), fileName)

  if (project.projectInfo.path && window.path.isAbsolute(selectedPath)) {
    return window.path.relative(project.projectInfo.path, selectedPath)
  }
  return selectedPath
}

function insertFieldCode(fieldCode: string) {
  fileNameRule.value += fieldCode
}
const nameCheck = (rule: any, value: any, callback: any) => {
  if (value) {
    for (const key of Object.keys(dataBase.logs)) {
      const hasName = dataBase.logs[key].name
      if (hasName == value && key != editIndex.value) {
        callback(new Error(i18next.t('uds.network.logConfig.validation.logNameExists')))
      }
    }
    callback()
  } else {
    callback(new Error(i18next.t('uds.network.logConfig.validation.inputNodeName')))
  }
}

const methods = [
  {
    label: i18next.t('uds.network.logConfig.recordTypes.can'),
    value: 'CAN',
    methods: CAN_LOG_METHODS,
    disabled: false
  },
  {
    label: i18next.t('uds.network.logConfig.recordTypes.lin'),
    value: 'LIN',
    methods: LIN_LOG_METHODS,
    disabled: false
  },
  {
    label: i18next.t('uds.network.logConfig.recordTypes.eth'),
    value: 'ETH',
    methods: ['ipBase', 'ipError'],
    disabled: true
  },
  {
    label: i18next.t('uds.network.logConfig.recordTypes.uds'),
    value: 'UDS',
    methods: ['udsSent', 'udsRecv', 'udsNegRecv', 'udsError', 'udsScript', 'udsSystem'],
    disabled: true
  }
]

const rules = computed(() => {
  const rules: FormRules = {
    name: [
      {
        required: true,
        trigger: 'blur',
        validator: nameCheck
      }
    ],
    method: [
      {
        validator: (_rule, _value, callback) => {
          if (selection.value.hasRecordType) return callback()
          const key = formData.value.format === 'blf' ? 'selectCan' : 'selectRecordType'
          callback(new Error(i18next.t(`uds.network.logConfig.validation.${key}`)))
        }
      }
    ],
    path: [
      {
        validator: (rule: any, value: any, callback: any) => {
          if (formData.value.type != 'file') {
            callback()
          } else if (!destinationFolder.value.trim()) {
            callback(
              new Error(i18next.t('uds.network.logConfig.validation.inputDestinationFolder'))
            )
          } else if (!fileNameRule.value.trim()) {
            callback(new Error(i18next.t('uds.network.logConfig.validation.inputFileNameRule')))
          } else if (!isValidLogFileNameRule(fileNameRule.value)) {
            callback(new Error(i18next.t('uds.network.logConfig.validation.invalidFileNameRule')))
          } else {
            callback()
          }
        }
      }
    ]
  }
  return rules
})

function handleMethodChange(
  method: { value: string; methods: string[]; disabled: boolean },
  checked: boolean
) {
  const methodList = method.methods
  if (checked) {
    for (const m of methodList) {
      if (formData.value.method.indexOf(m) == -1) {
        formData.value.method.push(m)
      }
    }
  } else {
    for (const m of methodList) {
      if (formData.value.method.indexOf(m) != -1) {
        formData.value.method.splice(formData.value.method.indexOf(m), 1)
      }
    }
  }
  ruleFormRef.value?.clearValidate('method')
}
async function browseDirectory() {
  const r = await window.electron.ipcRenderer.invoke('ipc-show-open-dialog', {
    defaultPath: destinationFolder.value || project.projectInfo.path,
    title: i18next.t('uds.network.logConfig.dialog.selectLogFolder'),
    properties: ['openDirectory']
  })

  const directory = r.filePaths[0]
  if (directory) {
    destinationFolder.value = directory
  }
}

// const db = computed(() => {
//     const list: {
//         label: string,
//         value: string
//     }[] = []
//     if (props.type == 'lin') {
//         for (const key of Object.keys(dataBase.database.lin)) {

//             list.push({ label: dataBase.database.lin[key].name, value: key })

//         }
//     }
//     return list
// })

// const dbName = ref('')
// const getUsedDb = () => {
//     const device = data.value.channel[0]
//     if (device && dataBase.devices[device] && dataBase.devices[device].type == 'lin' && dataBase.devices[device].linDevice && dataBase.devices[device].linDevice.database) {
//         dbName.value = dataBase.devices[device].linDevice.database
//     } else {
//         dbName.value = ''
//         data.value.workNode = ''
//     }
// }
// watchEffect(() => {
//     getUsedDb()
// })

watch(
  () => formData.value.format,
  (val) => {
    if (val === 'blf' && formData.value.compression === undefined) {
      formData.value.compression = -1
    }
    // The BLF writer only supports CAN
    if (val === 'blf' && methodRef.value.LIN) {
      methodRef.value.LIN = false
      handleMethodChange(methods.find((m) => m.value == 'LIN')!, false)
    }
  }
)

interface Option {
  key: string
  label: string
  disabled: boolean
}
const allDeviceLabel = computed(() => {
  const dd: Option[] = []
  for (const d of Object.keys(allDevices.value)) {
    const deviceDisabled = false
    dd.push({
      key: d,
      label: allDevices.value[d].name,
      disabled: globalStart.value || deviceDisabled
    })
  }
  for (const id of formData.value.channel) {
    if (!allDevices.value[id]) {
      dd.push({
        key: id,
        label: i18next.t('uds.network.logConfig.validation.missingDevice', { id }),
        disabled: globalStart.value
      })
    }
  }
  return dd
})
const allDevices = computed(() => {
  const dd: Record<
    string,
    {
      name: string
    }
  > = {}
  for (const d in dataBase.devices) {
    if (dataBase.devices[d].type == 'can' && dataBase.devices[d].canDevice) {
      dd[d] = dataBase.devices[d].canDevice
    } else if (dataBase.devices[d].type == 'eth' && dataBase.devices[d].ethDevice) {
      dd[d] = dataBase.devices[d].ethDevice
    } else if (dataBase.devices[d].type == 'lin' && dataBase.devices[d].linDevice) {
      dd[d] = dataBase.devices[d].linDevice
    } else if (dataBase.devices[d].type == 'pwm' && dataBase.devices[d].pwmDevice) {
      dd[d] = dataBase.devices[d].pwmDevice
    } else if (dataBase.devices[d].type == 'serial' && dataBase.devices[d].serialDevice) {
      dd[d] = dataBase.devices[d].serialDevice
    }
  }
  return dd
})

const ruleFormRef = ref<FormInstance>()
const selection = computed(() => resolveLogSelection(formData.value, dataBase.devices))

// 取消修改
const handleCancel = () => {
  ElMessageBox.close()
}

// 确认修改
const handleConfirm = async () => {
  if (!ruleFormRef.value) return

  const valid = await ruleFormRef.value.validate().catch(() => false)
  if (!valid) {
    activeName.value = 'general'
    await nextTick()
    if (!selection.value.hasRecordType) ruleFormRef.value.scrollToField('method')
    return
  }
  const { channels, ignoredDevices, ignoredMethods } = selection.value
  if (!channels.length) {
    activeName.value = 'Connected'
    const key = formData.value.channel.length ? 'noMatchingDevice' : 'selectDevice'
    ElMessage.warning(i18next.t(`uds.network.logConfig.validation.${key}`))
    return
  }
  if (ignoredDevices.length || ignoredMethods.length) {
    ElMessage.warning(
      i18next.t('uds.network.logConfig.validation.ignoredSelections', {
        items: [...ignoredDevices, ...ignoredMethods].join(', ')
      })
    )
  }
  formData.value.path = buildConfiguredLogPath()
  dataBase.logs[editIndex.value] = cloneDeep(formData.value)
  getCeilInstance(editIndex.value)?.changeName(formData.value.name)
  ElMessageBox.close()
}

// 监听data变化，更新formData

onMounted(() => {
  // refreshBuildStatus()
  for (const m of methods) {
    for (const sm of formData.value.method) {
      if (m.methods.includes(sm)) {
        methodRef.value[m.value] = true
      }
    }
  }
})
</script>
<style lang="scss">
.canit {
  --el-transfer-panel-body-height: 200px;
}

.dataI {
  .el-input-group__prepend {
    padding: 0 5px !important;
  }
}

.file-name-rule {
  width: 100%;
}

.file-name-example {
  margin-top: 4px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 18px;
}
</style>
<style scoped>
.lr {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 32px;
}

.buildStatus {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 5px;
  margin-top: 5px;
}
</style>
