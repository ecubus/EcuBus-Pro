import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import winston from 'winston'
import { exportTraceAsc, readTraceFile } from '../../src/main/replay/traceFile'
import { formatAscHeader, formatLinError, formatLinEvent } from '../../src/main/share/asc'
import { LinChecksumType, LinDirection } from '../../src/main/share/lin'
import ascTransport from '../../src/main/transport/asc'

let dir: string
beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lin-asc-'))
})
afterAll(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const lin = {
  frameId: 0x12,
  data: Buffer.from([0xaa, 0xbb]),
  direction: LinDirection.RECV,
  checksumType: LinChecksumType.ENHANCED
}

it('reads a LIN-only ASC recorded by Logger on the first and a numbered channel', async () => {
  const file = path.join(dir, 'logger.asc')
  const previous = global.deviceIndexMap
  global.deviceIndexMap = new Map([
    ['a', 1],
    ['b', 12]
  ])
  const transport = ascTransport(file, ['a', 'b'], ['linBase', 'linError', 'linEvent'])
  const logger = winston.createLogger({ transports: [transport] })
  const classic = {
    frameId: 0x3c,
    data: Buffer.from([0, 0xff]),
    direction: LinDirection.SEND,
    checksumType: LinChecksumType.CLASSIC
  }
  try {
    logger.debug({ method: 'linBase', deviceId: 'a', data: { ...lin, ts: 1234567 } })
    logger.debug({ method: 'linBase', deviceId: 'b', data: { ...classic, ts: 1234568 } })
    logger.error({
      method: 'linError',
      deviceId: 'b',
      data: { msg: 'Checksum error', ts: 1234569, data: { ...lin, checksum: 0x15 } }
    })
    logger.info({ method: 'linEvent', deviceId: 'a', data: { ts: 1234570, msg: 'busSleep' } })
    await vi.waitFor(async () =>
      expect(await fs.readFile(file, 'utf8')).toContain('SleepModeEvent')
    )
  } finally {
    transport.close()
    await transport.waitForClose()
    global.deviceIndexMap = previous
  }
  const text = await fs.readFile(file, 'utf8')
  expect(text).toContain('Li 12 Rx 2 aa bb')
  expect(text).toContain('L12 3c Tx 2 00 ff')
  const trace = await readTraceFile(file)
  expect(trace.channels).toEqual([])
  expect(trace.linChannels).toEqual([1, 12])
  expect(trace.frames).toMatchObject([
    { bus: 'lin', channel: 1, ts: 1234567, method: 'linBase', message: lin },
    {
      bus: 'lin',
      channel: 12,
      ts: 1234568,
      method: 'linBase',
      message: { ...classic, checksum: 0 }
    },
    {
      bus: 'lin',
      channel: 12,
      ts: 1234569,
      method: 'linError',
      message: { ...lin, checksum: 0x15 }
    },
    { bus: 'lin', channel: 1, ts: 1234570, method: 'linEvent', msg: 'busSleep' }
  ])
  expect(exportTraceAsc(trace)).toBe(text)
})

it('keeps CAN and LIN on the same channel distinct, including LIN errors and bus wake-up', async () => {
  const file = path.join(dir, 'mixed.asc')
  const lines = [
    formatAscHeader(new Date(2026, 2, 4, 5, 6, 7, 123)),
    '0.001 1 12 Tx d 1 AA',
    '0.002 L1 12 Rx 2 aa bb checksum = 00 CSM = enhanced',
    formatLinError('no response', lin, 1, 0.003),
    formatLinError('sync error', undefined, 1, 0.004),
    formatLinError('timeout', undefined, 1, 0.005),
    formatLinError('framing error', lin, 1, 0.006),
    formatLinEvent('busWakeUp', 1, 0.007),
    'End TriggerBlock'
  ]
  await fs.writeFile(file, lines.join('\n'))
  const trace = await readTraceFile(file)
  expect(trace.channels).toEqual([1])
  expect(trace.linChannels).toEqual([1])
  expect(trace.frames).toMatchObject([
    { id: 0x12, dir: 'OUT' },
    { method: 'linBase', message: { ...lin, checksum: 0 } },
    { method: 'linError', msg: 'No response', message: { frameId: 0x12 } },
    { method: 'linError', msg: 'Sync error' },
    { method: 'linError', msg: 'timeout' },
    { method: 'linError', msg: 'framing error', message: { frameId: 0x12 } },
    { method: 'linEvent', msg: 'busWakeUp' }
  ])
  await fs.writeFile(file, exportTraceAsc(trace))
  expect(await readTraceFile(file)).toEqual(trace)
})

it('normalizes relative timestamps across LIN and CAN when saving a dropped file', async () => {
  const file = path.join(dir, 'relative.asc')
  await fs.writeFile(
    file,
    [
      'base hex timestamps relative',
      '0.001 Li 3c Rx 0 checksum = ff CSM = classic',
      '0.002 1 123 Tx d 0',
      '0.003 L2 12 TransmErr'
    ].join('\n')
  )
  const trace = await readTraceFile(file)
  expect(trace.frames.map((frame) => frame.ts)).toEqual([1000, 3000, 6000])
  expect(exportTraceAsc(trace)).toContain('0.006000 L2 12 TransmErr')
})

it.each(['Li 12 Tx 9', 'L3 03 Rx 2 aa', 'Li 3c Rx 1 zz', 'Li 3d Rx 0 checksum = 100'])(
  'rejects malformed LIN data in %s',
  async (line) => {
    const file = path.join(dir, 'bad.asc')
    await fs.writeFile(file, '0.001 ' + line)
    await expect(readTraceFile(file)).rejects.toThrow('Invalid ASC line')
  }
)
