import {
  IsrStatus,
  OsEvent,
  OverflowStatus,
  ResourceStatus,
  RunableStatus,
  SpinlockStatus,
  TaskStatus,
  TaskType
} from 'nodeCan/osEvent'

export interface CoreConfigLite {
  id: number
  name: string
  buttons: Array<{ name: string; color: string; id: string; numberId: number }>
}

export type TraceFileFormat = 'btf' | 'systemview' | 'csv'

export function detectTraceFormat(filename: string, sampleText: string): TraceFileFormat {
  const lower = filename.toLowerCase()
  if (lower.endsWith('.btf')) return 'btf'
  const head = sampleText.slice(0, 1024)
  if (/^#version\b/m.test(head) || /^#timeScale\b/m.test(head)) {
    return 'btf'
  }
  if (/^\s*Time\s*,\s*Context\s*,\s*Event/im.test(head)) {
    return 'systemview'
  }
  return 'csv'
}

interface EntityLookup {
  resolve(name: string, type: TaskType, preferredCoreId?: number): { coreId: number; id: number }
}

function createEntityLookup(coreConfigs?: CoreConfigLite[]): EntityLookup {
  const byNameAndType = new Map<string, { coreId: number; id: number }>()
  const byName = new Map<string, { coreId: number; id: number; type: TaskType }>()
  let nextDynamicId = 1000

  if (coreConfigs) {
    for (const core of coreConfigs) {
      for (const btn of core.buttons) {
        const parts = btn.id.split('_')
        if (parts.length >= 3) {
          const coreId = Number(parts[0])
          const id = Number(parts[1])
          const type = Number(parts[2]) as TaskType
          byNameAndType.set(`${btn.name.toLowerCase()}|${type}`, { coreId, id })
          byName.set(btn.name.toLowerCase(), { coreId, id, type })
        }
      }
    }
  }

  return {
    resolve(name: string, type: TaskType, preferredCoreId = 0) {
      const key = `${name.toLowerCase()}|${type}`
      const exact = byNameAndType.get(key)
      if (exact) return exact
      const fallback = byName.get(name.toLowerCase())
      if (fallback && fallback.type === type) {
        return { coreId: fallback.coreId, id: fallback.id }
      }
      const created = { coreId: preferredCoreId, id: nextDynamicId++ }
      byNameAndType.set(key, created)
      return created
    }
  }
}

function parseCoreNumber(source: string): number {
  const m = source.match(/(\d+)/)
  return m ? parseInt(m[1], 10) : 0
}

/**
 * Parses AUTOSAR Best Trace Format (BTF 2.x) into normalized microsecond OsEvents
 * while preserving nanosecond precision in `tsNs`.
 */
export function parseBtfTrace(text: string, coreConfigs?: CoreConfigLite[]): OsEvent[] {
  const events: OsEvent[] = []
  const lookup = createEntityLookup(coreConfigs)
  // Scale factor to nanoseconds
  let scaleToNs = 1 // default ns
  const lines = text.split(/\r?\n/)

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) continue
    if (line.startsWith('#')) {
      const m = line.match(/^#timeScale\s+(\w+)/i)
      if (m) {
        const unit = m[1].toLowerCase()
        if (unit === 'ps') scaleToNs = 0.001
        else if (unit === 'ns') scaleToNs = 1
        else if (unit === 'us') scaleToNs = 1000
        else if (unit === 'ms') scaleToNs = 1_000_000
        else if (unit === 's') scaleToNs = 1_000_000_000
      }
      continue
    }

    const cols = line.split(',')
    if (cols.length < 7) continue

    const rawTime = Number(cols[0].trim())
    if (!Number.isFinite(rawTime)) continue
    const tsNs = Math.round(rawTime * scaleToNs)
    const tsUs = Math.floor(tsNs / 1000)

    const source = cols[1].trim()
    const targetType = cols[3].trim().toUpperCase()
    const targetName = cols[4].trim()
    const evtName = cols[6].trim().toLowerCase()
    const note = cols.slice(7).join(',').trim()
    const coreIdHint = parseCoreNumber(source)

    let type: TaskType | null = null
    let status: number | null = null

    if (targetType === 'T') {
      type = TaskType.TASK
      if (evtName === 'activate') status = TaskStatus.ACTIVE
      else if (evtName === 'start' || evtName === 'resume') status = TaskStatus.START
      else if (evtName === 'preempt') status = TaskStatus.PREEMPT
      else if (evtName === 'wait') status = TaskStatus.WAIT
      else if (evtName === 'release') status = TaskStatus.RELEASE
      else if (evtName === 'terminate') status = TaskStatus.TERMINATE
    } else if (targetType === 'I') {
      type = TaskType.ISR
      if (evtName === 'start' || evtName === 'resume') status = IsrStatus.START
      else if (evtName === 'terminate' || evtName === 'stop' || evtName === 'preempt') {
        status = IsrStatus.STOP
      }
    } else if (targetType === 'R') {
      type = TaskType.RUNABLE
      if (evtName === 'start' || evtName === 'resume') status = RunableStatus.INVOCATION
      else if (evtName === 'terminate' || evtName === 'suspend') status = RunableStatus.TERMINATION
    } else if (targetType === 'SPL' || targetType === 'SPINLOCK') {
      type = TaskType.SPINLOCK
      if (evtName === 'lock' || evtName === 'acquire' || evtName === 'lock_used') {
        status = SpinlockStatus.LOCKED
      } else if (evtName === 'unlock' || evtName === 'release') {
        status = SpinlockStatus.UNLOCKED
      }
    } else if (targetType === 'SEM' || targetType === 'RES' || targetType === 'RESOURCE') {
      type = TaskType.RESOURCE
      if (evtName === 'lock' || evtName === 'acquire' || evtName === 'start') {
        status = ResourceStatus.START
      } else if (evtName === 'unlock' || evtName === 'release' || evtName === 'stop') {
        status = ResourceStatus.STOP
      }
    }

    if (type === null || status === null) continue
    const resolved = lookup.resolve(targetName, type, coreIdHint)
    events.push({
      type,
      id: resolved.id,
      status,
      coreId: resolved.coreId,
      ts: tsUs,
      tsNs,
      comment: note || targetName
    })
  }

  events.sort((a, b) => (a.tsNs ?? a.ts * 1000) - (b.tsNs ?? b.ts * 1000))
  return events
}

/**
 * Parses SEGGER SystemView exported CSV (`Time,Context,Event,Details`).
 */
export function parseSystemViewCsv(text: string, coreConfigs?: CoreConfigLite[]): OsEvent[] {
  const events: OsEvent[] = []
  const lookup = createEntityLookup(coreConfigs)
  const lines = text.split(/\r?\n/)

  let headerParsed = false
  let timeCol = 0
  let contextCol = 1
  let eventCol = 2
  let detailCol = 3
  let activeTaskOnCore0: { id: number; coreId: number } | null = null

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const cols = line.split(',').map((c) => c.trim().replace(/^"|"$/g, ''))
    if (!headerParsed && /time/i.test(cols[0])) {
      headerParsed = true
      cols.forEach((c, idx) => {
        const l = c.toLowerCase()
        if (l.includes('time')) timeCol = idx
        else if (l.includes('context') || l.includes('task')) contextCol = idx
        else if (l.includes('event') || l.includes('api')) eventCol = idx
        else if (l.includes('detail') || l.includes('desc')) detailCol = idx
      })
      continue
    }

    if (cols.length < 3) continue
    const timeStr = cols[timeCol]
    const timeMatch = timeStr.match(/^([+-]?\d+(?:\.\d+)?)\s*(s|ms|us|ns)?$/i)
    if (!timeMatch) continue
    const timeVal = parseFloat(timeMatch[1])
    const unit = (timeMatch[2] || 's').toLowerCase()
    let tsNs = 0
    if (unit === 's') tsNs = Math.round(timeVal * 1_000_000_000)
    else if (unit === 'ms') tsNs = Math.round(timeVal * 1_000_000)
    else if (unit === 'us') tsNs = Math.round(timeVal * 1000)
    else tsNs = Math.round(timeVal)
    const tsUs = Math.floor(tsNs / 1000)

    const context = cols[contextCol] || ''
    const evName = (cols[eventCol] || '').toLowerCase()
    const details = cols[detailCol] || ''

    if (evName.includes('overflow')) {
      events.push({
        type: TaskType.OVERFLOW,
        id: 0,
        status: OverflowStatus.GAP,
        coreId: 0,
        ts: tsUs,
        tsNs,
        lostCount: 1,
        comment: details || 'SystemView Overflow'
      })
      activeTaskOnCore0 = null
      continue
    }

    if (evName.includes('isr enter')) {
      const isrName = details || context || 'ISR'
      const resolved = lookup.resolve(isrName, TaskType.ISR, 0)
      events.push({
        type: TaskType.ISR,
        id: resolved.id,
        status: IsrStatus.START,
        coreId: resolved.coreId,
        ts: tsUs,
        tsNs,
        comment: isrName
      })
      continue
    }

    if (evName.includes('isr exit')) {
      const isrName = details || context || 'ISR'
      const resolved = lookup.resolve(isrName, TaskType.ISR, 0)
      events.push({
        type: TaskType.ISR,
        id: resolved.id,
        status: IsrStatus.STOP,
        coreId: resolved.coreId,
        ts: tsUs,
        tsNs,
        comment: isrName
      })
      continue
    }

    if (evName.includes('task start ready') || evName.includes('start ready')) {
      const taskName = details || context
      const resolved = lookup.resolve(taskName, TaskType.TASK, 0)
      events.push({
        type: TaskType.TASK,
        id: resolved.id,
        status: TaskStatus.ACTIVE,
        coreId: resolved.coreId,
        ts: tsUs,
        tsNs,
        comment: taskName
      })
      continue
    }

    if (evName.includes('task start exec') || evName.includes('start exec')) {
      const taskName = details || context
      const resolved = lookup.resolve(taskName, TaskType.TASK, 0)
      if (activeTaskOnCore0 && activeTaskOnCore0.id !== resolved.id) {
        events.push({
          type: TaskType.TASK,
          id: activeTaskOnCore0.id,
          status: TaskStatus.PREEMPT,
          coreId: activeTaskOnCore0.coreId,
          ts: tsUs,
          tsNs,
          comment: ''
        })
      }
      activeTaskOnCore0 = resolved
      events.push({
        type: TaskType.TASK,
        id: resolved.id,
        status: TaskStatus.START,
        coreId: resolved.coreId,
        ts: tsUs,
        tsNs,
        comment: taskName
      })
      continue
    }

    if (evName.includes('task stop exec') || evName.includes('stop exec')) {
      const taskName = details || context
      const resolved = lookup.resolve(taskName, TaskType.TASK, 0)
      events.push({
        type: TaskType.TASK,
        id: resolved.id,
        status: TaskStatus.TERMINATE,
        coreId: resolved.coreId,
        ts: tsUs,
        tsNs,
        comment: taskName
      })
      if (activeTaskOnCore0 && activeTaskOnCore0.id === resolved.id) {
        activeTaskOnCore0 = null
      }
      continue
    }

    if (evName.includes('task stop ready') || evName.includes('wait')) {
      const taskName = details || context
      const resolved = lookup.resolve(taskName, TaskType.TASK, 0)
      events.push({
        type: TaskType.TASK,
        id: resolved.id,
        status: TaskStatus.WAIT,
        coreId: resolved.coreId,
        ts: tsUs,
        tsNs,
        comment: taskName
      })
      if (activeTaskOnCore0 && activeTaskOnCore0.id === resolved.id) {
        activeTaskOnCore0 = null
      }
    }
  }

  events.sort((a, b) => (a.tsNs ?? a.ts * 1000) - (b.tsNs ?? b.ts * 1000))
  return events
}

export type NameLookupFn = (coreId: number, type: TaskType, id: number) => string

/**
 * Exports OsEvents to standard AUTOSAR Best Trace Format (BTF 2.2.0, ns timescale).
 */
export function exportBtfTrace(events: OsEvent[], nameLookup: NameLookupFn): string {
  const lines: string[] = ['#version 2.2.0', '#creator EcuBus-Pro OS Trace', '#timeScale ns']

  const baseNs = events.length > 0 ? (events[0].tsNs ?? Math.round(events[0].ts * 1000)) : 0

  for (const ev of events) {
    const tNs = Math.max(0, (ev.tsNs ?? Math.round(ev.ts * 1000)) - baseNs)
    const src = `Core_${ev.coreId}`
    const name = nameLookup(ev.coreId, ev.type, ev.id).replace(/,/g, '_')

    let targetType = ''
    let eventVerb = ''
    if (ev.type === TaskType.TASK) {
      targetType = 'T'
      switch (ev.status as TaskStatus) {
        case TaskStatus.ACTIVE:
          eventVerb = 'activate'
          break
        case TaskStatus.START:
          eventVerb = 'start'
          break
        case TaskStatus.PREEMPT:
          eventVerb = 'preempt'
          break
        case TaskStatus.WAIT:
          eventVerb = 'wait'
          break
        case TaskStatus.RELEASE:
          eventVerb = 'release'
          break
        case TaskStatus.TERMINATE:
          eventVerb = 'terminate'
          break
      }
    } else if (ev.type === TaskType.ISR) {
      targetType = 'I'
      eventVerb = ev.status === IsrStatus.START ? 'start' : 'terminate'
    } else if (ev.type === TaskType.RUNABLE) {
      targetType = 'R'
      eventVerb = ev.status === RunableStatus.INVOCATION ? 'start' : 'terminate'
    } else if (ev.type === TaskType.SPINLOCK) {
      targetType = 'SPL'
      eventVerb = ev.status === SpinlockStatus.LOCKED ? 'lock' : 'unlock'
    } else if (ev.type === TaskType.RESOURCE) {
      targetType = 'SEM'
      eventVerb = ev.status === ResourceStatus.START ? 'lock' : 'unlock'
    }

    if (!targetType || !eventVerb) continue
    lines.push(`${tNs},${src},0,${targetType},${name},0,${eventVerb}`)
  }

  return lines.join('\n') + '\n'
}

/**
 * Exports OsEvents to Chrome Trace Event / Perfetto JSON format (`ui.perfetto.dev`).
 */
export function exportPerfettoJson(events: OsEvent[], nameLookup: NameLookupFn): string {
  const traceEvents: Array<Record<string, any>> = []
  const seenCores = new Set<number>()
  const seenThreads = new Set<string>()
  const openSlices = new Map<string, { startUs: number; name: string; cat: string }>()

  const baseUs = events.length > 0 ? events[0].ts : 0

  const ensureMetadata = (
    coreId: number,
    type: TaskType,
    id: number
  ): { pid: number; tid: number; name: string } => {
    const pid = coreId + 1
    const tid = type * 10000 + id
    const name = nameLookup(coreId, type, id)
    if (!seenCores.has(coreId)) {
      seenCores.add(coreId)
      traceEvents.push({
        name: 'process_name',
        ph: 'M',
        pid,
        tid: 0,
        args: { name: `Core ${coreId}` }
      })
    }
    const threadKey = `${pid}_${tid}`
    if (!seenThreads.has(threadKey)) {
      seenThreads.add(threadKey)
      traceEvents.push({
        name: 'thread_name',
        ph: 'M',
        pid,
        tid,
        args: { name }
      })
    }
    return { pid, tid, name }
  }

  for (const ev of events) {
    const tsUs = ev.tsNs !== undefined ? ev.tsNs / 1000 - baseUs : ev.ts - baseUs
    if (ev.type === TaskType.OVERFLOW) {
      const pid = ev.coreId + 1
      traceEvents.push({
        name: `Overflow (lost ${ev.lostCount ?? 1})`,
        cat: 'overflow',
        ph: 'i',
        s: 'p',
        ts: tsUs,
        pid,
        tid: 0,
        args: { lostCount: ev.lostCount ?? 1, comment: ev.comment }
      })
      // Close any open slices on this core
      for (const [k, slice] of Array.from(openSlices.entries())) {
        if (k.startsWith(`${ev.coreId}_`)) {
          traceEvents.push({
            name: slice.name,
            cat: slice.cat,
            ph: 'X',
            ts: slice.startUs,
            dur: Math.max(0, tsUs - slice.startUs),
            pid,
            tid: Number(k.split('_')[2]) * 10000 + Number(k.split('_')[1]),
            args: { truncatedByOverflow: true }
          })
          openSlices.delete(k)
        }
      }
      continue
    }

    const { pid, tid, name } = ensureMetadata(ev.coreId, ev.type, ev.id)
    const sliceKey = `${ev.coreId}_${ev.id}_${ev.type}`

    if (ev.type === TaskType.TASK) {
      if (ev.status === TaskStatus.START) {
        openSlices.set(sliceKey, { startUs: tsUs, name, cat: 'task' })
      } else if (
        ev.status === TaskStatus.PREEMPT ||
        ev.status === TaskStatus.WAIT ||
        ev.status === TaskStatus.TERMINATE
      ) {
        const open = openSlices.get(sliceKey)
        if (open) {
          traceEvents.push({
            name: open.name,
            cat: open.cat,
            ph: 'X',
            ts: open.startUs,
            dur: Math.max(0, tsUs - open.startUs),
            pid,
            tid,
            args: { endStatus: TaskStatus[ev.status] }
          })
          openSlices.delete(sliceKey)
        }
      } else {
        traceEvents.push({
          name: `${name}:${TaskStatus[ev.status]}`,
          cat: 'task_event',
          ph: 'i',
          s: 't',
          ts: tsUs,
          pid,
          tid
        })
      }
    } else if (ev.type === TaskType.ISR) {
      if (ev.status === IsrStatus.START) {
        openSlices.set(sliceKey, { startUs: tsUs, name, cat: 'isr' })
      } else if (ev.status === IsrStatus.STOP) {
        const open = openSlices.get(sliceKey)
        if (open) {
          traceEvents.push({
            name: open.name,
            cat: open.cat,
            ph: 'X',
            ts: open.startUs,
            dur: Math.max(0, tsUs - open.startUs),
            pid,
            tid
          })
          openSlices.delete(sliceKey)
        }
      }
    } else if (ev.type === TaskType.SPINLOCK || ev.type === TaskType.RESOURCE) {
      const isStart =
        (ev.type === TaskType.SPINLOCK && ev.status === SpinlockStatus.LOCKED) ||
        (ev.type === TaskType.RESOURCE && ev.status === ResourceStatus.START)
      if (isStart) {
        openSlices.set(sliceKey, {
          startUs: tsUs,
          name,
          cat: ev.type === TaskType.SPINLOCK ? 'spinlock' : 'resource'
        })
      } else {
        const open = openSlices.get(sliceKey)
        if (open) {
          traceEvents.push({
            name: open.name,
            cat: open.cat,
            ph: 'X',
            ts: open.startUs,
            dur: Math.max(0, tsUs - open.startUs),
            pid,
            tid
          })
          openSlices.delete(sliceKey)
        }
      }
    } else if (ev.type === TaskType.RUNABLE) {
      if (ev.status === RunableStatus.INVOCATION) {
        openSlices.set(sliceKey, { startUs: tsUs, name, cat: 'runable' })
      } else if (ev.status === RunableStatus.TERMINATION) {
        const open = openSlices.get(sliceKey)
        if (open) {
          traceEvents.push({
            name: open.name,
            cat: open.cat,
            ph: 'X',
            ts: open.startUs,
            dur: Math.max(0, tsUs - open.startUs),
            pid,
            tid
          })
          openSlices.delete(sliceKey)
        }
      }
    }
  }

  return JSON.stringify(
    {
      displayTimeUnit: 'us',
      traceEvents,
      otherData: {
        generator: 'EcuBus-Pro OS Trace'
      }
    },
    null,
    2
  )
}
