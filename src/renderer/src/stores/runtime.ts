// stores/counter.js
import { defineStore } from 'pinia'
import { computed, toRef } from 'vue'

export type TestTree = {
  label: string
  canAdd: boolean
  id: string
  type: 'test' | 'config' | 'root'
  children: TestTree[]
  time?: string
  status?: 'pass' | 'fail' | 'skip' | 'running'
  /** `name:line:column` from discovery. Not a tree key; same-named cases share it. */
  eventKey?: string
  disabled?: boolean
  testCnt?: number
  nesting?: number
  parent?: TestTree
}

export interface OsTraceJumpTarget {
  instance: string
  coreId: number
  type: number
  id: number
  /** Timestamp in microseconds (absolute in offline mode or relative+offset) */
  tsUs: number
  durationUs?: number
  metric?: string
  seq: number
}

export interface OsTraceSelectionSummary {
  instance: string
  startUs: number
  endUs: number
  stats?: any
}

export type RunTimeStatus = {
  testStates: {
    tData: TestTree[]
    activeTest?: TestTree
    realActiveId?: string
    isRunning: Record<string, boolean>
  }
  signalSession: string
  startedSession: string
  measurementStartMs: number
  globalStart: boolean
  canPeriodsReady: boolean
  canPeriods: Record<string, boolean>
  someipPeriods: Record<string, boolean>
  rearrangeWindows: boolean
  traceLinkId: string
  traceLinkIdBack: string
  osTraceJump: OsTraceJumpTarget | null
  osTraceSelection: OsTraceSelectionSummary | null
}

export const useRuntimeStore = defineStore('useRuntimeStore', {
  state: (): RunTimeStatus => ({
    testStates: {
      tData: [],
      isRunning: {}
    },
    canPeriodsReady: false,
    canPeriods: {},
    someipPeriods: {},
    signalSession: '',
    startedSession: '',
    measurementStartMs: 0,
    globalStart: false,
    rearrangeWindows: false,
    traceLinkId: '',
    traceLinkIdBack: '',
    osTraceJump: null,
    osTraceSelection: null
  }),

  actions: {
    setCanPeriod(key: string, value: boolean) {
      this.canPeriods[key] = value
    },
    removeCanPeriod(key: string) {
      delete this.canPeriods[key]
    },
    setSomeipPeriod(key: string, value: boolean) {
      this.someipPeriods[key] = value
    },
    removeSomeipPeriod(key: string) {
      delete this.someipPeriods[key]
    },
    setTraceLinkId(id: string) {
      this.traceLinkId = id
    },
    setTraceLinkIdBack(id: string) {
      this.traceLinkIdBack = id
    },
    setOsTraceJump(target: Omit<OsTraceJumpTarget, 'seq'> | null) {
      if (!target) {
        this.osTraceJump = null
      } else {
        this.osTraceJump = { ...target, seq: Date.now() + Math.random() }
      }
    },
    setOsTraceSelection(sel: OsTraceSelectionSummary | null) {
      this.osTraceSelection = sel
    }
  }
})

export function useGlobalStart() {
  const runtime = useRuntimeStore()
  return toRef(runtime, 'globalStart')
}

export function useMeasurementStarted() {
  const runtime = useRuntimeStore()
  return computed(
    () =>
      runtime.globalStart &&
      !!runtime.startedSession &&
      runtime.startedSession === runtime.signalSession
  )
}
