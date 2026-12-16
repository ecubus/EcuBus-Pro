import { describe, expect, it } from 'vitest'
import {
  J1939_EXAMPLE_FRAMES,
  J1939DiagnosticMonitor,
  activeLampLabels,
  canFrameFromLog,
  decodeDtc,
  decodeJ1939Id,
  decodeLamps,
  diffDmSnapshot,
  faultRowsFromSnapshots,
  faultRowsToCsv,
  parseCanFrameLines,
  parseSpnCsv,
  selectSpn,
  spnNamesFromDatabases
} from '../../src/main/share/j1939'

function monitorFrom(text: string, channel = 'Manual') {
  const monitor = new J1939DiagnosticMonitor()
  const parsed = parseCanFrameLines(text)
  const updates = []
  for (const frame of parsed.frames) {
    frame.channel = channel
    const update = monitor.push(frame)
    if (update) updates.push(update)
  }
  return { monitor, parsed, updates }
}

describe('J1939 identifier', () => {
  it('splits a 29-bit id into PGN and source address', () => {
    const decoded = decodeJ1939Id(0x18feca00)
    expect(decoded).toMatchObject({
      priority: 6,
      pf: 0xfe,
      ps: 0xca,
      sa: 0,
      pgn: 0xfeca,
      dp: 0,
      edp: 0
    })
    expect(decodeJ1939Id(0x1cecff0b)?.pgn).toBe(0xec00)
    expect(decodeJ1939Id(0x1cecff0b)?.da).toBe(0xff)
    expect(decodeJ1939Id(0x123)).toBeUndefined()
    expect(decodeJ1939Id(0x19feca00)?.pgn).toBe(0x1feca)
  })
})

describe('J1939 DTC bytes', () => {
  it('decodes version 4 SPN, FMI, occurrence and lamps', () => {
    const dtc = decodeDtc([0x40, 0xe2, 0x2b, 0x03])
    expect(dtc).toBeDefined()
    expect(selectSpn(dtc!, 3)).toEqual({ spn: 123456, version: 4 })
    expect(dtc).toMatchObject({ fmi: 11, oc: 3, cm: 0 })
    const lamps = decodeLamps(0xc3, 0xff)
    expect(lamps.malfunction.status).toBe(3)
    expect(lamps.redStop.status).toBe(0)
    expect(lamps.amberWarning.status).toBe(0)
    expect(lamps.protect.status).toBe(3)
    expect(activeLampLabels(decodeLamps(0xc7, 0xff))).toEqual(['Amber'])
  })

  it('keeps versions 1, 2 and 3 available when CM is 1', () => {
    const dtc = decodeDtc([0x06, 0x07, 0x25, 0x82])!
    expect(dtc.cm).toBe(1)
    expect(dtc.fmi).toBe(5)
    expect(dtc.oc).toBe(2)
    expect(dtc.spnByVersion).toEqual({ 1: 12345, 2: 14385, 3: 67334, 4: 67334 })
    expect(selectSpn(dtc, 1)).toEqual({ spn: 12345, version: 1 })
    expect(selectSpn(dtc, 2)).toEqual({ spn: 14385, version: 2 })
    expect(selectSpn(dtc, 3)).toEqual({ spn: 67334, version: 3 })
  })

  it('drops the empty and not-available DTC patterns', () => {
    const { monitor } = monitorFrom(
      '18FECA00 00 FF 00 00 00 00 FF FF\n18FECA01 00 FF FF FF FF FF FF FF'
    )
    expect(monitor.snapshots().every((item) => item.dtcs.length === 0)).toBe(true)
  })
})

describe('J1939 DM reassembly', () => {
  it('decodes the documented single-frame and BAM example', () => {
    const { parsed, monitor } = monitorFrom(J1939_EXAMPLE_FRAMES)
    expect(parsed.errors).toEqual([])
    const rows = faultRowsFromSnapshots(monitor.snapshots(), { legacy: 3, faultsOnly: true })
    expect(rows.map((row) => [row.sa, row.spn, row.fmi, row.oc])).toEqual([
      [0, 110, 0, 1],
      [11, 110, 11, 2],
      [11, 190, 3, 5],
      [11, 2791, 4, 1]
    ])
    expect(rows[0].lampText).toContain('MIL')
    expect(rows[0].saText).toContain('Engine #1')
    expect(rows[1].lampText).toBe('Amber')
    expect(rows[1].fmiText).toContain('not identifiable')
    const all = faultRowsFromSnapshots(monitor.snapshots(), { legacy: 3 })
    expect(all.some((row) => row.sa === 3 && !row.hasFault)).toBe(true)
  })

  it('accepts candump text, out-of-order packets and RTS', () => {
    const text = [
      '(1.25) can0 18FECA00#43FF6E000001FFFF',
      '1CECFF0B 10 0E 00 02 FF CA FE 00',
      '1CEBFF0B 02 00 03 05 6E 00 0B 02',
      '1CEBFF0B 01 04 FF E7 0A 04 01 BE'
    ].join('\n')
    const { parsed, monitor } = monitorFrom(text)
    expect(parsed.errors).toEqual([])
    const spns = monitor
      .snapshots()
      .flatMap((item) => item.dtcs)
      .map((dtc) => selectSpn(dtc, 3).spn)
      .sort((a, b) => a - b)
    expect(spns).toEqual([110, 110, 190, 2791])
  })

  it('ignores a transport session that is aborted or carries another PGN', () => {
    const aborted = monitorFrom(
      [
        '1CECFF0B 20 0E 00 02 FF CA FE 00',
        '1CECFF0B FF 01 FF FF FF CA FE 00',
        '1CEBFF0B 01 04 FF E7 0A 04 01 BE'
      ].join('\n')
    )
    expect(aborted.monitor.snapshots()).toHaveLength(0)
    const other = monitorFrom(
      [
        '1CECFF00 20 08 00 02 FF 04 F0 00',
        '1CEBFF00 01 01 02 03 04 05 06 07',
        '1CEBFF00 02 08 FF FF FF FF FF FF'
      ].join('\n')
    )
    expect(other.monitor.snapshots()).toHaveLength(0)
  })

  it('reads DM2 and reports occurrence changes without repeating an unchanged DTC', () => {
    const monitor = new J1939DiagnosticMonitor()
    const first = monitor.push({
      id: 0x18fecb11,
      channel: 'CAN1',
      data: Uint8Array.from([0x04, 0xff, 0x6e, 0x00, 0x04, 0x03, 0xff, 0xff]),
      extended: true
    })
    expect(first?.next.kind).toBe('DM2')
    expect(diffDmSnapshot(first?.previous, first!.next, 3).map((item) => item.action)).toEqual([
      'active'
    ])
    const same = monitor.push({
      id: 0x18fecb11,
      channel: 'CAN1',
      data: Uint8Array.from([0x04, 0xff, 0x6e, 0x00, 0x04, 0x03, 0xff, 0xff]),
      extended: true
    })
    expect(diffDmSnapshot(same?.previous, same!.next, 3)).toEqual([])
    const updated = monitor.push({
      id: 0x18fecb11,
      channel: 'CAN1',
      data: Uint8Array.from([0x04, 0xff, 0x6e, 0x00, 0x04, 0x04, 0xff, 0xff]),
      extended: true
    })
    expect(diffDmSnapshot(updated?.previous, updated!.next, 3)[0]).toMatchObject({
      action: 'updated',
      previousOc: 3,
      oc: 4,
      spn: 110
    })
    const cleared = monitor.push({
      id: 0x18fecb11,
      channel: 'CAN1',
      data: Uint8Array.from([0x00, 0xff, 0x00, 0x00, 0x00, 0x00, 0xff, 0xff]),
      extended: true
    })
    expect(diffDmSnapshot(cleared?.previous, cleared!.next, 3)[0].action).toBe('cleared')
  })

  it('does not apply a later unrelated transport onto an unfinished DM1', () => {
    const { monitor } = monitorFrom(
      [
        '1CECFF0B 20 0A 00 02 FF CA FE 00',
        '1CEBFF0B 01 43 FF 6E 00 00 01 FF',
        '1CECFF0B 20 0A 00 02 FF 04 F0 00',
        '1CEBFF0B 01 11 22 33 44 55 66 77',
        '1CEBFF0B 02 88 99 AA BB CC DD EE'
      ].join('\n')
    )
    expect(monitor.snapshots()).toHaveLength(0)
  })

  it('does not finish a directed RTS with broadcast data packets', () => {
    const { monitor } = monitorFrom(
      [
        '1CECF90B 10 0A 00 02 FF CA FE 00',
        '1CEBFF0B 01 43 FF 6E 00 00 01 FF',
        '1CEBFF0B 02 00 00 00 00 00 00 00'
      ].join('\n')
    )
    expect(monitor.snapshots()).toHaveLength(0)
  })

  it('drops an unfinished transfer after the J1939 silence timeout', () => {
    const monitor = new J1939DiagnosticMonitor()
    monitor.push({
      id: 0x1cecff0b,
      channel: 'CAN1',
      data: Uint8Array.from([0x20, 0x0a, 0x00, 0x02, 0xff, 0xca, 0xfe, 0x00]),
      extended: true,
      ts: 1_000_000
    })
    const late = monitor.push({
      id: 0x1cebff0b,
      channel: 'CAN1',
      data: Uint8Array.from([0x01, 0x43, 0xff, 0x6e, 0x00, 0x00, 0x01, 0xff]),
      extended: true,
      ts: 1_000_000 + 1_250_001
    })
    expect(late).toBeUndefined()
    expect(monitor.snapshots()).toHaveLength(0)
  })

  it('does not let a one-byte announcement cancel an open DM1 transfer', () => {
    const monitor = new J1939DiagnosticMonitor()
    monitor.push({
      id: 0x1cecff0b,
      channel: 'CAN1',
      data: Uint8Array.from([0x20, 0x0a, 0x00, 0x02, 0xff, 0xca, 0xfe, 0x00]),
      extended: true
    })
    monitor.push({
      id: 0x1cecff0b,
      channel: 'CAN1',
      data: Uint8Array.from([0x20]),
      extended: true
    })
    const done = monitor.push({
      id: 0x1cebff0b,
      channel: 'CAN1',
      data: Uint8Array.from([0x01, 0x43, 0xff, 0x6e, 0x00, 0x00, 0x01, 0xff]),
      extended: true
    })
    monitor.push({
      id: 0x1cebff0b,
      channel: 'CAN1',
      data: Uint8Array.from([0x02, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff]),
      extended: true
    })
    expect(done).toBeUndefined()
    const spns = monitor
      .snapshots()
      .flatMap((item) => item.dtcs)
      .map((dtc) => selectSpn(dtc, 3).spn)
    expect(spns).toContain(110)
  })

  it('does not let an 8-byte reassembled tail clear a second DTC', () => {
    const monitor = new J1939DiagnosticMonitor()
    monitor.push({
      id: 0x18feca00,
      channel: 'CAN1',
      data: Uint8Array.from([0x00, 0xff, 0x6e, 0x00, 0x00, 0x01, 0xbe, 0x00, 0x03, 0x05]),
      extended: true
    })
    monitor.push({
      id: 0x1cecff00,
      channel: 'CAN1',
      data: Uint8Array.from([0x20, 0x08, 0x00, 0x02, 0xff, 0xca, 0xfe, 0x00]),
      extended: true
    })
    monitor.push({
      id: 0x1cebff00,
      channel: 'CAN1',
      data: Uint8Array.from([0x01, 0x43, 0xff, 0x6e, 0x00, 0x00, 0x01, 0xff]),
      extended: true
    })
    const mixed = monitor.push({
      id: 0x1cebff00,
      channel: 'CAN1',
      data: Uint8Array.from([0x02, 0xaa, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]),
      extended: true
    })
    expect(mixed).toBeUndefined()
    const spns = monitor
      .snapshots()
      .flatMap((item) => item.dtcs)
      .map((dtc) => selectSpn(dtc, 3).spn)
    expect(spns).toEqual([110, 190])
  })

  it('keeps a broadcast and a directed transfer from the same source apart', () => {
    const monitor = new J1939DiagnosticMonitor()
    const directed = [
      monitor.push({
        id: 0x1cecf90b,
        channel: 'CAN1',
        data: Uint8Array.from([0x10, 0x06, 0x00, 0x01, 0xff, 0xca, 0xfe, 0x00]),
        extended: true
      }),
      monitor.push({
        id: 0x1cebf90b,
        channel: 'CAN1',
        data: Uint8Array.from([0x01, 0x43, 0xff, 0x6e, 0x00, 0x00, 0x01]),
        extended: true
      })
    ]
    expect(selectSpn(directed[1]!.next.dtcs[0], 3).spn).toBe(110)
    monitor.push({
      id: 0x1cecff0b,
      channel: 'CAN1',
      data: Uint8Array.from([0x20, 0x06, 0x00, 0x01, 0xff, 0xca, 0xfe, 0x00]),
      extended: true
    })
    const broadcast = monitor.push({
      id: 0x1cebff0b,
      channel: 'CAN1',
      data: Uint8Array.from([0x01, 0x43, 0xff, 0xbe, 0x00, 0x03, 0x05]),
      extended: true
    })
    expect(selectSpn(broadcast!.next.dtcs[0], 3).spn).toBe(190)
    expect(broadcast!.next.dtcs).toHaveLength(1)
  })

  it('does not turn a short transport packet into another DTC', () => {
    const { monitor } = monitorFrom(
      [
        '1CECFF0B 20 0A 00 02 FF CA FE 00',
        '1CEBFF0B 01 43 FF 6E 00 00 01',
        '1CEBFF0B 02 00 00 03 05 FF FF FF'
      ].join('\n')
    )
    expect(monitor.snapshots()).toHaveLength(0)
  })

  it('drops a directed transfer when the receiver sends the abort', () => {
    const monitor = new J1939DiagnosticMonitor()
    monitor.push({
      id: 0x1cecf90b,
      channel: 'CAN1',
      data: Uint8Array.from([0x10, 0x06, 0x00, 0x01, 0xff, 0xca, 0xfe, 0x00]),
      extended: true
    })
    monitor.push({
      id: 0x1cec0bf9,
      channel: 'CAN1',
      data: Uint8Array.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xca, 0xfe, 0x00]),
      extended: true
    })
    const late = monitor.push({
      id: 0x1cebf90b,
      channel: 'CAN1',
      data: Uint8Array.from([0x01, 0x43, 0xff, 0x6e, 0x00, 0x00, 0x01]),
      extended: true
    })
    expect(late).toBeUndefined()
    expect(monitor.snapshots()).toHaveLength(0)
  })

  it('uses candump timestamps and does not mix clocks from another channel', () => {
    const stale = monitorFrom(
      [
        '(0.000) can0 1CECFF0B 20 06 00 01 FF CA FE 00',
        '(5.000) can0 1CEBFF0B 01 43 FF 6E 00 00 01'
      ].join('\n')
    )
    expect(stale.parsed.frames[0].ts).toBe(0)
    expect(stale.parsed.frames[1].ts).toBe(5_000_000)
    expect(stale.monitor.snapshots()).toHaveLength(0)

    const monitor = new J1939DiagnosticMonitor()
    monitor.push({
      id: 0x1cecff0b,
      channel: 'CAN1',
      ts: 10_000,
      data: Uint8Array.from([0x20, 0x06, 0x00, 0x01, 0xff, 0xca, 0xfe, 0x00]),
      extended: true
    })
    monitor.push({
      id: 0x1cecff11,
      channel: 'CAN2',
      ts: 5_000_000,
      data: Uint8Array.from([0x20, 0x06, 0x00, 0x01, 0xff, 0xca, 0xfe, 0x00]),
      extended: true
    })
    const completed = monitor.push({
      id: 0x1cebff0b,
      channel: 'CAN1',
      ts: 20_000,
      data: Uint8Array.from([0x01, 0x43, 0xff, 0x6e, 0x00, 0x00, 0x01]),
      extended: true
    })
    expect(selectSpn(completed!.next.dtcs[0], 3).spn).toBe(110)
  })

  it('does not let a truncated DM1 clear an earlier fault', () => {
    const monitor = new J1939DiagnosticMonitor()
    const first = monitor.push({
      id: 0x18feca00,
      channel: 'CAN1',
      data: Uint8Array.from([0x43, 0xff, 0x6e, 0x00, 0x00, 0x01, 0xff, 0xff]),
      extended: true
    })
    expect(selectSpn(first!.next.dtcs[0], 3).spn).toBe(110)
    const truncated = monitor.push({
      id: 0x18feca00,
      channel: 'CAN1',
      data: Uint8Array.from([0x43, 0xff]),
      extended: true
    })
    expect(truncated).toBeUndefined()
    expect(selectSpn(monitor.snapshots()[0].dtcs[0], 3).spn).toBe(110)
  })

  it('keeps DTC order changes from looking like new faults', () => {
    const monitor = new J1939DiagnosticMonitor()
    const first = monitor.push({
      id: 0x18feca00,
      data: Uint8Array.from([0, 0xff, 0x6e, 0, 0, 1, 0xbe, 0, 3, 5]),
      extended: true
    })!
    const second = monitor.push({
      id: 0x18feca00,
      data: Uint8Array.from([0, 0xff, 0xbe, 0, 3, 5, 0x6e, 0, 0, 1]),
      extended: true
    })!
    expect(diffDmSnapshot(second.previous, second.next, 3)).toEqual([])
    expect(first.next.dtcs).toHaveLength(2)
  })
})

describe('J1939 names and log frames', () => {
  it('reads SPN names from CSV and DBC attributes', () => {
    const csv = parseSpnCsv(
      '# comment\nspn,name\n110,Engine coolant temperature\n"190";"Engine speed"\n'
    )
    expect(csv.get(110)).toBe('Engine coolant temperature')
    expect(csv.get(190)).toBe('Engine speed')
    const fromDbc = spnNamesFromDatabases([
      {
        messages: [
          {
            signals: [
              { name: 'EngSpeed', attributes: { SPN: '190' }, comment: null },
              { name: 'Unused', attributes: { SPN: '' } },
              {
                name: 'Coolant',
                attributes: { SPN: 110 },
                comment: 'Engine coolant temperature'
              }
            ]
          }
        ]
      }
    ])
    expect(fromDbc.get(190)).toBe('EngSpeed')
    expect(fromDbc.get(110)).toBe('Engine coolant temperature')
    expect(fromDbc.has(0)).toBe(false)
    const rows = faultRowsFromSnapshots(monitorFrom(J1939_EXAMPLE_FRAMES).monitor.snapshots(), {
      legacy: 3,
      faultsOnly: true,
      spnNames: csv
    })
    expect(rows.find((row) => row.spn === 110 && row.sa === 0)?.spnText).toBe(
      'Engine coolant temperature'
    )
    expect(faultRowsToCsv(rows.slice(0, 1))).toContain('Engine coolant temperature')
  })

  it('converts a trace log entry into a frame', () => {
    const frame = canFrameFromLog({
      label: 'Can-simulate',
      instance: 'Simulate-0',
      message: {
        data: {
          id: 0x18feca00,
          dir: 'IN',
          ts: 1500000,
          msgType: { idType: 'EXTENDED', remote: false },
          data: { type: 'Buffer', data: [0x43, 0xff, 0x6e, 0x00, 0x00, 0x01, 0xff, 0xff] }
        }
      }
    })
    expect(frame).toMatchObject({
      id: 0x18feca00,
      channel: 'Simulate-0',
      device: 'Can-simulate',
      dir: 'IN',
      ts: 1500000
    })
    expect(
      canFrameFromLog({ message: { data: { id: 0x123, data: [1, 2, 3, 4] } } })
    ).toBeUndefined()
  })

  it('reports lines that are not J1939 frames', () => {
    const parsed = parseCanFrameLines('hello\n18FECA00 43 FF 6E 00 00 01 FF FF')
    expect(parsed.errors).toEqual(['Line 1: hello'])
    expect(parsed.frames).toHaveLength(1)
  })
})

function spnsOf(monitor: J1939DiagnosticMonitor): number[] {
  return monitor
    .snapshots()
    .flatMap((item) => item.dtcs)
    .map((dtc) => selectSpn(dtc, 3).spn)
}

function pushFrame(
  monitor: J1939DiagnosticMonitor,
  id: number,
  data: number[],
  extra: { channel?: string; ts?: number } = {}
) {
  return monitor.push({
    id,
    channel: extra.channel ?? 'CAN1',
    ts: extra.ts,
    data: Uint8Array.from(data),
    extended: true
  })
}

describe('J1939 live and manual input isolation', () => {
  it('keeps live faults when a pasted report clears the same ECU on the same channel', () => {
    const monitor = new J1939DiagnosticMonitor()
    const live = pushFrame(monitor, 0x18feca00, [0x43, 0xff, 110, 0, 0, 1, 0xff, 0xff])
    const [clear] = parseCanFrameLines('CAN1 18FECA00#00FF00000000FFFF').frames
    const manual = monitor.push(clear)
    expect(manual?.previous).toBeUndefined()
    expect(manual?.next.key).not.toBe(live?.next.key)
    expect(monitor.snapshots()).toHaveLength(2)
    expect(spnsOf(monitor)).toEqual([110])
    monitor.clear()
    expect(monitor.snapshots()).toEqual([])
  })

  it('does not let pasted data, aborts or timestamps affect live transport', () => {
    const monitor = new J1939DiagnosticMonitor()
    pushFrame(monitor, 0x1cecf90b, [0x10, 10, 0, 2, 2, 0xca, 0xfe, 0], { ts: 1000 })
    pushFrame(monitor, 0x1cebf90b, [1, 0x43, 0xff, 110, 0, 0, 1, 190], { ts: 2000 })
    const { frames } = parseCanFrameLines(
      'CAN1 1CEBF90B#02000305FFFFFFFF\nCAN1 1CEC0BF9#FF01FFFFFFCAFE00\n(9.0) CAN1 18F00400#0000'
    )
    expect(frames).toHaveLength(3)
    for (const frame of frames) expect(monitor.push(frame)).toBeUndefined()
    pushFrame(monitor, 0x1cebf90b, [2, 0, 3, 5, 255, 255, 255, 255], { ts: 3000 })
    expect(spnsOf(monitor)).toEqual([110, 190])
  })
})

describe('J1939 transport edges a later review would try', () => {
  it('does not let a receiver abort drop a broadcast from the same ECU', () => {
    const monitor = new J1939DiagnosticMonitor()
    pushFrame(monitor, 0x1cecff0b, [0x20, 0x06, 0x00, 0x01, 0xff, 0xca, 0xfe, 0x00])
    pushFrame(monitor, 0x1cecf90b, [0x10, 0x06, 0x00, 0x01, 0xff, 0xca, 0xfe, 0x00])
    pushFrame(monitor, 0x1cec0bf9, [0xff, 0xff, 0xff, 0xff, 0xff, 0xca, 0xfe, 0x00])
    const broadcast = pushFrame(monitor, 0x1cebff0b, [0x01, 0x43, 0xff, 0x6e, 0x00, 0x00, 0x01])
    const directed = pushFrame(monitor, 0x1cebf90b, [0x01, 0x43, 0xff, 0xbe, 0x00, 0x03, 0x05])
    expect(selectSpn(broadcast!.next.dtcs[0], 3).spn).toBe(110)
    expect(directed).toBeUndefined()
    expect(spnsOf(monitor)).toEqual([110])
  })

  it('does not let a one-byte abort or a clear-to-send cancel an open transfer', () => {
    const monitor = new J1939DiagnosticMonitor()
    pushFrame(monitor, 0x1cecff0b, [0x20, 0x06, 0x00, 0x01, 0xff, 0xca, 0xfe, 0x00])
    pushFrame(monitor, 0x1cecff0b, [0xff])
    pushFrame(monitor, 0x1cecff0b, [0x11, 0x0a, 0x00, 0x02, 0xff, 0xca, 0xfe, 0x00])
    const done = pushFrame(monitor, 0x1cebff0b, [0x01, 0x43, 0xff, 0x6e, 0x00, 0x00, 0x01])
    expect(selectSpn(done!.next.dtcs[0], 3).spn).toBe(110)
  })

  it('does not let an abort for another PGN or another channel cancel the transfer', () => {
    const monitor = new J1939DiagnosticMonitor()
    pushFrame(monitor, 0x1cecff0b, [0x20, 0x06, 0x00, 0x01, 0xff, 0xca, 0xfe, 0x00])
    pushFrame(monitor, 0x1cecff0b, [0xff, 0xff, 0xff, 0xff, 0xff, 0xcb, 0xfe, 0x00])
    pushFrame(monitor, 0x1cecff0b, [0xff, 0xff, 0xff, 0xff, 0xff, 0xca, 0xfe, 0x00], {
      channel: 'CAN2'
    })
    const done = pushFrame(monitor, 0x1cebff0b, [0x01, 0x43, 0xff, 0x6e, 0x00, 0x00, 0x01])
    expect(selectSpn(done!.next.dtcs[0], 3).spn).toBe(110)
  })

  it('drops a transfer that has been silent for exactly 1.25 s and restarts that timer', () => {
    const late = parseCanFrameLines(
      [
        '(0.000000) can0 1CECFF0B 20 06 00 01 FF CA FE 00',
        '(1.250000) can0 1CEBFF0B 01 43 FF 6E 00 00 01'
      ].join('\n')
    )
    expect(late.frames[1].ts).toBe(1_250_000)
    const lateMonitor = new J1939DiagnosticMonitor()
    late.frames.forEach((frame) => lateMonitor.push(frame))
    expect(lateMonitor.snapshots()).toHaveLength(0)

    const payload = Uint8Array.from([
      0x00, 0xff, 0x6e, 0x00, 0x00, 0x01, 0xbe, 0x00, 0x03, 0x05, 0xe7, 0x0a, 0x04, 0x01, 0x6e,
      0x00, 0x0b, 0x02
    ])
    const run = (lastGap: number) => {
      const monitor = new J1939DiagnosticMonitor()
      pushFrame(monitor, 0x1cecff0b, [0x20, payload.length, 0x00, 0x03, 0xff, 0xca, 0xfe, 0x00], {
        ts: 0
      })
      const stamps = [1_000_000, 2_249_999, 2_249_999 + lastGap]
      stamps.forEach((ts, index) => {
        const offset = index * 7
        const part = Array.from(payload.subarray(offset, Math.min(payload.length, offset + 7)))
        pushFrame(monitor, 0x1cebff0b, [index + 1, ...part], { ts })
      })
      return monitor
    }
    expect(spnsOf(run(1_249_999))).toEqual([110, 190, 2791, 110])
    expect(run(1_250_000).snapshots()).toHaveLength(0)
  })

  it('does not assemble a transport when a packet is the wrong length', () => {
    const monitor = new J1939DiagnosticMonitor()
    pushFrame(monitor, 0x18feca00, [0x43, 0xff, 0xbe, 0x00, 0x03, 0x05, 0xff, 0xff])
    pushFrame(monitor, 0x1cecff0b, [0x20, 0x0a, 0x00, 0x02, 0xff, 0xca, 0xfe, 0x00])
    pushFrame(monitor, 0x1cebff0b, [0x03, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77])
    pushFrame(monitor, 0x1cebff0b, [0x01, 0x43, 0xff, 0x6e, 0x00, 0x00, 0x01, 0xff, 0xff])
    pushFrame(monitor, 0x1cebff0b, [0x02, 0x00, 0x00])
    expect(spnsOf(monitor)).toEqual([190])

    pushFrame(monitor, 0x1cecff0b, [0x20, 0x0a, 0x00, 0x02, 0xff, 0xca, 0xfe, 0x00])
    pushFrame(monitor, 0x1cebff0b, [0x02, 0x00, 0x03, 0x05, 0xff, 0xff, 0xff, 0xff])
    pushFrame(monitor, 0x1cebff0b, [0x01, 0x43, 0xff, 0x6e, 0x00, 0x00, 0x01])
    const finished = pushFrame(
      monitor,
      0x1cebff0b,
      [0x02, 0xbe, 0x00, 0x03, 0x05, 0xff, 0xff, 0xff]
    )
    expect(finished).toBeUndefined()
    expect(spnsOf(monitor)).toEqual([190])
  })

  it('reads every complete DTC in a padded CAN FD frame and ignores odd lengths', () => {
    const monitor = new J1939DiagnosticMonitor()
    const first = pushFrame(monitor, 0x18feca00, [0x43, 0xff, 0x6e, 0x00, 0x00, 0x01, 0xff, 0xff])
    expect(selectSpn(first!.next.dtcs[0], 3).spn).toBe(110)
    pushFrame(monitor, 0x18feca00, [0x43, 0xff, 0x6e, 0x00, 0x00, 0x01, 0xff])
    pushFrame(monitor, 0x18feca00, [0x43, 0xff, 0x6e, 0x00, 0x00, 0x01, 0xff, 0xff, 0x00])
    expect(spnsOf(monitor)).toEqual([110])
    const fd = pushFrame(
      monitor,
      0x18feca00,
      [0x43, 0xff, 0x6e, 0x00, 0x00, 0x01, 0xbe, 0x00, 0x03, 0x05, 0xff, 0xff]
    )
    expect(fd!.next.dtcs.map((dtc) => selectSpn(dtc, 3).spn)).toEqual([110, 190])
    const three = pushFrame(
      monitor,
      0x18feca11,
      [0x00, 0xff, 0x6e, 0x00, 0x00, 0x01, 0xbe, 0x00, 0x03, 0x05, 0xe7, 0x0a, 0x04, 0x01]
    )
    expect(three!.next.dtcs).toHaveLength(3)
    const chopped = pushFrame(
      monitor,
      0x18feca11,
      [0x00, 0xff, 0x6e, 0x00, 0x00, 0x01, 0xbe, 0x00, 0x03, 0x05, 0x11, 0x22]
    )
    const partial = pushFrame(monitor, 0x18feca00, [0x43, 0xff, 0x6e, 0x00, 0x00, 0x01, 0xbe, 0x00])
    expect(chopped).toBeUndefined()
    expect(partial).toBeUndefined()
    expect(spnsOf(monitor)).toEqual([110, 190, 110, 190, 2791])
    const zeroPad = pushFrame(monitor, 0x18feca00, [0x43, 0xff, 0xbe, 0x00, 0x03, 0x05, 0x00, 0x00])
    expect(selectSpn(zeroPad!.next.dtcs[0], 3).spn).toBe(190)
  })

  it('keeps the first copy when the same transport packet is repeated', () => {
    const monitor = new J1939DiagnosticMonitor()
    pushFrame(monitor, 0x1cecff0b, [0x20, 0x0a, 0x00, 0x02, 0xff, 0xca, 0xfe, 0x00])
    pushFrame(monitor, 0x1cebff0b, [0x01, 0x43, 0xff, 0x6e, 0x00, 0x00, 0x01, 0xff])
    const repeat = pushFrame(monitor, 0x1cebff0b, [0x01, 0x43, 0xff, 0xbe, 0x00, 0x03, 0x05, 0xff])
    expect(repeat).toBeUndefined()
    const done = pushFrame(monitor, 0x1cebff0b, [0x02, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])
    expect(done!.next.dtcs.map((dtc) => selectSpn(dtc, 3).spn)).toEqual([110])
  })

  it('keeps candump interface names on separate channels', () => {
    const parsed = parseCanFrameLines(
      [
        '(0.010) can0 1CECFF0B 20 06 00 01 FF CA FE 00',
        '(0.020) can1 Rx 1CEBFF0B 01 43 FF BE 00 03 05',
        '(0.030) can0 1CEBFF0B 01 43 FF 6E 00 00 01',
        '(0.040) can0 18FECA03#00FF00000000FFFF'
      ].join('\n')
    )
    expect(parsed.errors).toEqual([])
    expect(parsed.frames.map((frame) => frame.channel)).toEqual(['can0', 'can1', 'can0', 'can0'])
    const monitor = new J1939DiagnosticMonitor()
    parsed.frames.forEach((frame) => monitor.push(frame))
    expect(spnsOf(monitor)).toEqual([110])
  })

  it('ignores a data packet that arrives before its announcement', () => {
    const monitor = new J1939DiagnosticMonitor()
    pushFrame(monitor, 0x1cebff0b, [0x01, 0x00, 0xff, 0xbe, 0x00, 0x03, 0x05])
    pushFrame(monitor, 0x1cecff0b, [0x20, 0x06, 0x00, 0x01, 0xff, 0xca, 0xfe, 0x00])
    const done = pushFrame(monitor, 0x1cebff0b, [0x01, 0x43, 0xff, 0x6e, 0x00, 0x00, 0x01])
    expect(selectSpn(done!.next.dtcs[0], 3).spn).toBe(110)
    expect(done!.next.dtcs).toHaveLength(1)
  })
})
