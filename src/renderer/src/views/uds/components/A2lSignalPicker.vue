<template>
  <div
    class="a2l-picker"
    :class="{ compact }"
    :style="{ height: height ? height + 'px' : undefined }"
  >
    <div class="filters">
      <el-select v-model="connectionId" size="small" :placeholder="t('selectSource')">
        <el-option v-for="cfg in connections" :key="cfg.id" :label="cfg.name" :value="cfg.id" />
      </el-select>
      <el-select v-model="moduleName" size="small" :placeholder="t('module')">
        <el-option v-for="name in modules" :key="name" :value="name" />
      </el-select>
      <el-select v-model="kind" size="small">
        <el-option
          v-for="key in ['measurement', 'characteristic']"
          :key="key"
          :value="key"
          :label="t('kinds.' + key)"
        />
      </el-select>
      <el-input v-model="query" size="small" clearable :placeholder="t('searchPlaceholder')" />
    </div>
    <small>{{ t('bindingHint') }}</small>
    <el-alert v-if="error" type="warning" :closable="false" :title="error" />
    <template v-else>
      <div v-if="compact" v-loading="loading" class="items">
        <button
          v-for="item in items"
          :key="item.row.name"
          :title="item.row.description"
          :disabled="disabled || !item.node"
          draggable="true"
          @dragstart="drag($event, item.node)"
          @dblclick="select(item.node)"
          @keydown.enter.prevent="select(item.node)"
        >
          {{ item.row.name }} {{ item.row.unit }}
        </button>
        <small v-if="!loading && !items.length">{{ t('noMatches') }}</small>
      </div>
      <el-table
        v-else
        v-loading="loading"
        :data="items"
        height="100%"
        size="small"
        border
        @row-dblclick="(item) => select(item.node)"
      >
        <el-table-column
          prop="row.name"
          :label="t('columns.name')"
          min-width="155"
          show-overflow-tooltip
        />
        <el-table-column
          prop="row.description"
          :label="t('columns.description')"
          min-width="130"
          show-overflow-tooltip
        />
        <el-table-column prop="row.dataType" :label="t('columns.type')" width="108" />
        <el-table-column prop="row.unit" :label="t('columns.unit')" width="76" />
        <el-table-column :label="t('columns.address')" width="112">
          <template #default="{ row: item }">{{
            item.row.address == null ? '-' : '0x' + item.row.address.toString(16)
          }}</template>
        </el-table-column>
        <el-table-column fixed="right" width="78">
          <template #default="{ row: item }">
            <el-button
              size="small"
              link
              type="primary"
              :disabled="!item.node"
              @click="select(item.node)"
            >
              {{ t('bind') }}
            </el-button>
          </template>
        </el-table-column>
      </el-table>
      <el-pagination
        v-if="total > limit"
        v-model:current-page="page"
        size="small"
        :page-size="limit"
        :total="total"
        :layout="compact ? 'prev, slot, next' : 'prev, pager, next'"
      >
        <span>{{ page }} / {{ Math.ceil(total / limit) }}</span>
      </el-pagination>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import i18next from 'i18next'
import { useDataStore } from '@r/stores/data'
import { useProjectStore } from '@r/stores/project'
import { a2lSignalNode } from '@r/stores/a2lSignals'
import type { A2lSignalRow } from 'nodeCan/a2lSignal'
import type { A2lParsePreview } from 'nodeCan/a2l'

type Node = NonNullable<ReturnType<typeof a2lSignalNode>>
const props = defineProps<{ height?: number; compact?: boolean; disabled?: boolean }>()
const emit = defineEmits<{ add: [node: Node]; drag: [node: Node] }>()
const t = (key: string) => i18next.t('uds.xcp.viewer.' + key)
const data = useDataStore()
const project = useProjectStore()
const connections = computed(() => Object.values(data.xcp ?? {}).filter((c) => c.a2lFile))
const connectionId = ref('')
const connection = computed(() => connections.value.find((c) => c.id === connectionId.value))
const modules = ref<string[]>([])
const moduleName = ref('')
const query = ref('')
const kind = ref('measurement')
const error = ref('')
const loading = ref(false)
const limit = 50
const page = ref(1)
const total = ref(0)
const items = shallowRef<{ row: A2lSignalRow; node?: Node }[]>([])
const file = computed(() => ({
  filePath: connection.value?.a2lFile,
  projectPath: project.projectInfo.path
}))

watch(
  connections,
  (list) => {
    if (!list.some((c) => c.id === connectionId.value)) connectionId.value = list[0]?.id ?? ''
  },
  { immediate: true }
)

watch(
  file,
  async (payload, _, cleanup) => {
    let cancelled = false
    cleanup(() => {
      cancelled = true
    })
    modules.value = []
    moduleName.value = ''
    error.value = ''
    if (!payload.filePath) return
    loading.value = true
    try {
      const preview: A2lParsePreview = await window.electron.ipcRenderer.invoke(
        'ipc-xcp-parse-a2l',
        payload
      )
      if (cancelled) return
      modules.value = preview.summary.modules.map((m) => m.name)
      moduleName.value = modules.value[0] ?? ''
    } catch (e) {
      if (!cancelled) error.value = String(e)
    } finally {
      if (!cancelled) loading.value = false
    }
  },
  { immediate: true }
)

watch([moduleName, kind, query], () => {
  page.value = 1
})
watch([file, moduleName, kind, query, page], (_, __, cleanup) => {
  items.value = []
  const cfg = connection.value
  if (!cfg || !moduleName.value) {
    total.value = 0
    return
  }
  let cancelled = false
  error.value = ''
  loading.value = true
  const timer = setTimeout(async () => {
    try {
      const result: { total: number; items: A2lSignalRow[] } =
        await window.electron.ipcRenderer.invoke('ipc-xcp-a2l-query', {
          ...file.value,
          forBinding: true,
          filter: {
            moduleName: moduleName.value,
            kind: kind.value,
            query: query.value,
            offset: (page.value - 1) * limit,
            limit
          }
        })
      if (cancelled) return
      total.value = result.total
      items.value = result.items.map((row) => ({
        row,
        node: a2lSignalNode(cfg, moduleName.value, row)
      }))
    } catch (e) {
      if (!cancelled) error.value = String(e)
    } finally {
      if (!cancelled) loading.value = false
    }
  }, 150)
  cleanup(() => {
    cancelled = true
    clearTimeout(timer)
  })
})

function select(node?: Node) {
  if (node && !props.disabled) emit('add', node)
}
function drag(event: DragEvent, node?: Node) {
  if (!node || props.disabled) return event.preventDefault()
  event.dataTransfer?.setData('application/ecubus-panel-source', node.id)
  emit('drag', node)
}
</script>

<style scoped>
.a2l-picker,
.items {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-height: 0;
}
.filters {
  display: flex;
  gap: 6px;
}
.a2l-picker > .el-table {
  flex: 1;
  min-height: 0;
}
.compact .filters {
  flex-direction: column;
}
small {
  color: var(--el-text-color-secondary);
}
.items button {
  padding: 6px;
  text-align: left;
  overflow-wrap: anywhere;
  border: 1px solid var(--el-border-color-lighter);
  background: var(--el-bg-color);
  color: var(--el-text-color-regular);
  font-size: 11px;
  cursor: grab;
}
.items button:disabled {
  opacity: 0.5;
  cursor: default;
}
.items button:hover {
  border-color: var(--el-color-primary);
}
</style>
