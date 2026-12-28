import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import i18next from 'i18next'
import translation from '../../resources/locales/en/translation.json'
import { ReplayLOG } from '../../src/main/log'
import { Replay, scanReplayLogChannels, type ReplayCanFrame } from '../../src/main/replay'
import * as can from '../../src/main/share/can'
import { formatLinError, formatLinEvent, formatLinMessage } from '../../src/main/share/asc'
import { LinChecksumType, LinDirection, type LinMsg } from '../../src/main/share/lin'
import { writeBlfCanFrames } from '../../src/main/transport/blf'
import type { CanBase } from '../../src/main/docan/base'
import type LinBase from '../../src/main/dolin/base'
import type { ReplayChannelMap, ReplayItem } from '../../src/preload/data'
import { mergeReplayChannelMap } from '../../src/renderer/src/views/uds/network/replayChannelMap'

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-channel-map-'))
const blfPath = path.join(tempDir, 'channels.blf')

const frames = [
  { id: 0x56b, data: Buffer.from([0x11]), channel: 4, tsUs: 0 },
  { id: 0x100, data: Buffer.from([0x22]), channel: 4, tsUs: 1000 },
  { id: 0x200, data: Buffer.from([0x33]), channel: 2, tsUs: 2000 }
]

let sysWarn: ReturnType<typeof vi.spyOn>
let replayWarn: ReturnType<typeof vi.spyOn>

function warnText(): string[] {
  return sysWarn.mock.calls.map((call) => String(call[0]))
}

async function waitUntilDone(replay: Replay): Promise<void> {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    const state = replay.getState()
    if (state === 'completed' || state === 'stopped') return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`replay did not finish (state=${replay.getState()})`)
}

async function replayFile(channelMap: ReplayChannelMap[], filePath = blfPath, repeatCount = 1) {
  const delivered: number[] = []
  const canBaseMap = new Map<string, CanBase>()
  canBaseMap.set('sim', {
    info: { id: 'sim' },
    log: {
      canBase(frame: { id: number }) {
        delivered.push(frame.id)
      }
    }
  } as unknown as CanBase)

  const config: ReplayItem = {
    id: 'replay-1',
    name: 'file-replay',
    filePath,
    format: filePath.endsWith('.asc') ? 'asc' : 'blf',
    channel: ['sim'],
    channelMap,
    mode: 'offline',
    speedFactor: 0,
    repeatCount,
    useOriginalTime: false
  }
  const state = await runReplay(config, canBaseMap)
  return { state, delivered }
}

function createReplay(
  config: ReplayItem,
  canBaseMap: Map<string, CanBase>,
  linBaseMap = new Map<string, LinBase>()
) {
  return new Replay(
    config,
    { path: tempDir, name: 'replay-test' },
    canBaseMap,
    linBaseMap,
    [],
    new Map(),
    new Map(),
    new Map()
  )
}

async function runReplay(
  config: ReplayItem,
  canBaseMap: Map<string, CanBase>,
  linBaseMap?: Map<string, LinBase>
) {
  const replay = createReplay(config, canBaseMap, linBaseMap)
  try {
    replay.start()
    await waitUntilDone(replay)
    return replay.getState()
  } finally {
    replay.close()
  }
}

beforeAll(async () => {
  await writeBlfCanFrames(blfPath, frames)
  if (!i18next.isInitialized) {
    await i18next.init({
      lng: 'en',
      fallbackLng: 'en',
      resources: { en: { translation } },
      interpolation: { escapeValue: false }
    })
  } else {
    i18next.addResourceBundle('en', 'translation', translation, true, true)
    await i18next.changeLanguage('en')
  }
})

beforeEach(() => {
  global.startTs = 0
  sysWarn = vi.spyOn(global.sysLog, 'warn').mockImplementation(() => global.sysLog)
  replayWarn = vi.spyOn(ReplayLOG.prototype, 'warn')
})

afterEach(() => {
  sysWarn.mockRestore()
  replayWarn.mockRestore()
})

afterAll(() => {
  fs.rmSync(tempDir, { recursive: true, force: true })
})

describe('replay channel map', () => {
  it.each(['online', undefined] as const)(
    'delivers frames locally without bus writes for legacy mode %s',
    async (mode) => {
      const canBase = vi.fn()
      const writeBase = vi.fn()
      const device = { info: { id: 'sim' }, log: { canBase }, writeBase } as unknown as CanBase
      const config: ReplayItem = {
        id: 'legacy',
        name: 'legacy',
        filePath: blfPath,
        format: 'blf',
        channel: ['sim'],
        channelMap: [4, 2].map((logChannel) => ({ logChannel, deviceIds: ['sim'] })),
        mode,
        speedFactor: 0
      }
      const state = await runReplay(config, new Map([['sim', device]]))
      expect(state).toBe('completed')
      expect(writeBase).not.toHaveBeenCalled()
      expect(canBase.mock.calls.map(([frame]) => frame.id)).toEqual([0x56b, 0x100, 0x200])
    }
  )

  it('reports missing numeric IDs on a full scan and warns only once across repeats', async () => {
    const ascPath = path.join(tempDir, 'symbolic.asc')
    const symbols = '0.001 1 Speed Rx d 1 02\n0.002 1 Status Tx r 2\n'
    fs.writeFileSync(ascPath, symbols)
    expect(await scanReplayLogChannels(ascPath, 'asc')).toEqual({
      channels: [],
      truncated: false,
      scanned: 0,
      skippedSymbolicFrames: 2
    })

    fs.appendFileSync(ascPath, '0.003 1 Engine Rx d 0 ID = 272\n0.004 1 123 Tx d 0\n')
    expect(await scanReplayLogChannels(ascPath, 'asc', 1)).toEqual({
      channels: [1],
      truncated: true,
      scanned: 2
    })
    const { delivered } = await replayFile([{ logChannel: 1, deviceIds: ['sim'] }], ascPath, 2)
    expect(delivered).toEqual([272, 0x123, 272, 0x123])
    expect(warnText()).toEqual([expect.stringMatching(/file-replay.*2 .*numeric CAN ID/)])
    expect(replayWarn).toHaveBeenCalledOnce()
  })

  it('drops every frame and warns once per missing channel when the map does not match', async () => {
    const { state, delivered } = await replayFile([{ logChannel: 1, deviceIds: ['sim'] }])

    expect(state).toBe('completed')
    expect(delivered).toEqual([])

    const messages = warnText()
    expect(messages.filter((msg) => msg.includes('log channel 4'))).toHaveLength(1)
    expect(messages.filter((msg) => msg.includes('log channel 2'))).toHaveLength(1)
    expect(messages.some((msg) => msg.includes('mapped: 1'))).toBe(true)
    expect(messages.some((msg) => msg.includes('dropped 3') && msg.includes('2, 4'))).toBe(true)
    expect(replayWarn.mock.calls.map((call) => call[0])).toEqual(messages)
  })

  it('delivers frames on the mapped channel and warns about the other channel', async () => {
    const { state, delivered } = await replayFile([{ logChannel: 4, deviceIds: ['sim'] }])

    expect(state).toBe('completed')
    expect(delivered).toEqual([0x56b, 0x100])

    const messages = warnText()
    expect(messages.some((msg) => msg.includes('log channel 4'))).toBe(false)
    expect(messages.filter((msg) => msg.includes('log channel 2'))).toHaveLength(1)
    expect(messages.some((msg) => msg.includes('dropped 1') && msg.includes('2'))).toBe(true)
    expect(replayWarn.mock.calls.map((call) => call[0])).toEqual(messages)
  })

  it('delivers every frame when each log channel is mapped', async () => {
    const { state, delivered } = await replayFile([
      { logChannel: 4, deviceIds: ['sim'] },
      { logChannel: 2, deviceIds: ['sim'] }
    ])

    expect(state).toBe('completed')
    expect(delivered).toEqual([0x56b, 0x100, 0x200])
    expect(warnText()).toEqual([])
    expect(replayWarn).not.toHaveBeenCalled()
  })

  it('scans distinct log channels without reading a capped file to the end', async () => {
    const full = await scanReplayLogChannels(blfPath, 'blf')
    expect(full).toEqual({ channels: [2, 4], truncated: false, scanned: 3 })

    const capped = await scanReplayLogChannels(blfPath, 'blf', 1)
    expect(capped.truncated).toBe(true)
    expect(capped.channels).toEqual([4])
    expect(capped.scanned).toBe(2)
  })
})

describe('offline replay with multiple targets', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('isolates BLF payloads and refreshes DBC names when playback starts again', async () => {
    const msg = { id: 0x56b, is_extended_frame: false, name: 'OldName' }
    vi.stubGlobal('dataSet', { database: { can: { db: { messages: [msg] } } } })
    const seen: ReplayCanFrame[] = []
    const bases = new Map<string, CanBase>()
    for (const id of ['A', 'B']) {
      bases.set(id, {
        info: { id, database: 'db' },
        log: {
          canBase(frame: ReplayCanFrame) {
            if (id === 'A') {
              frame.data[0] = 0xff
              frame.msgType.idType = can.CAN_ID_TYPE.EXTENDED
            } else if (frame.id === msg.id) {
              seen.push(frame)
            }
          }
        }
      } as unknown as CanBase)
    }
    const replay = createReplay(
      {
        id: 'restart',
        name: 'restart',
        filePath: blfPath,
        format: 'blf',
        channel: ['A', 'B'],
        channelMap: [4, 2].map((logChannel) => ({ logChannel, deviceIds: ['A', 'B'] })),
        mode: 'offline',
        speedFactor: 0
      },
      bases
    )
    try {
      for (const name of ['OldName', 'NewName']) {
        msg.name = name
        replay.start()
        await waitUntilDone(replay)
        expect(replay.getState()).toBe('completed')
      }
      expect(seen.map((frame) => frame.name)).toEqual(['OldName', 'NewName'])
      for (const frame of seen) {
        expect(frame.data).toEqual(Buffer.from([0x11]))
        expect(frame.msgType.idType).toBe(can.CAN_ID_TYPE.STANDARD)
      }
    } finally {
      replay.close()
    }
  })

  it.each([
    { devices: ['A', 'B'], header: true, original: true },
    { devices: ['B', 'A'], header: true, original: undefined },
    { devices: ['A', 'B'], header: true, original: false },
    { devices: ['A', 'B'], header: false, original: true }
  ])('isolates time and DBC metadata for %o', async ({ devices, header, original }) => {
    vi.spyOn(can, 'getTsUs').mockReturnValue(50_000)
    const db = (name: string, id = 0x123) => ({
      messages: [{ id, is_extended_frame: false, name }]
    })
    vi.stubGlobal('dataSet', {
      database: { can: { A: db('Speed'), B: db('RPM'), miss: db('Other', 0x456) } }
    })
    const filePath = path.join(tempDir, 'multi.asc')
    fs.writeFileSync(
      filePath,
      (header ? 'date Wed Apr 16 09:21:13.159 2014\n' : '') +
        '0.100 1 123 Rx d 1 42\n0.120 1 ErrorFrame\n'
    )
    const targets = [...devices, 'miss', 'noDb']
    const bases = new Map<string, CanBase>()
    const snapshots: ReplayCanFrame[] = []
    const retained: ReplayCanFrame[] = []
    const errors: [string, number][] = []
    for (const id of targets) {
      bases.set(id, {
        info: { id, database: id === 'noDb' ? undefined : id },
        log: {
          canBase(frame: ReplayCanFrame) {
            snapshots.push({ ...frame })
            retained.push(frame)
          },
          error(ts: number) {
            errors.push([id, ts])
          }
        }
      } as unknown as CanBase)
    }
    const state = await runReplay(
      {
        id: 'multi',
        name: 'multiple targets',
        filePath,
        format: 'asc',
        channel: targets,
        channelMap: [{ logChannel: 1, deviceIds: targets }],
        mode: 'offline',
        speedFactor: 0,
        repeatCount: 2,
        useOriginalTime: original
      },
      bases
    )
    expect(state).toBe('completed')
    const order = [...targets, ...targets]
    const withTime = header && original !== false
    const utc = new Date(2014, 3, 16, 9, 21, 13, 259).toISOString().slice(0, 23).replace('T', ' ')
    expect(snapshots.map((f) => f.ts)).toEqual(order.map(() => 150_000))
    expect(snapshots.map((f) => [f.originalTs, f.absTimeStr])).toEqual(
      order.map(() => (withTime ? [100_000, utc] : [undefined, undefined]))
    )
    expect(snapshots.map((f) => [f.database, f.name])).toEqual(
      order.map((id) =>
        id === 'A' ? ['A', 'Speed'] : id === 'B' ? ['B', 'RPM'] : [undefined, undefined]
      )
    )
    expect(new Set(retained).size).toBe(order.length)
    expect(retained).toEqual(snapshots)
    expect(errors).toEqual(order.map((id) => [id, 170_000]))
  })
})

describe('offline LIN replay', () => {
  const lin: LinMsg = {
    frameId: 0x12,
    data: Buffer.from([0x42, 0x7a]),
    direction: LinDirection.RECV,
    checksumType: LinChecksumType.ENHANCED
  }

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('includes LIN channel numbers in full and partial scans without duplicating CAN channels', async () => {
    const file = path.join(tempDir, 'scan-lin.asc')
    fs.writeFileSync(
      file,
      ['0.1 1 123 Rx d 0', formatLinMessage(lin, 1, 0.2), formatLinMessage(lin, 12, 0.3)].join('\n')
    )
    expect(await scanReplayLogChannels(file, 'asc')).toEqual({
      channels: [1, 12],
      linChannels: [1, 12],
      scanned: 3,
      truncated: false
    })
    expect(await scanReplayLogChannels(file, 'asc', 1)).toEqual({
      channels: [1],
      linChannels: [1],
      scanned: 2,
      truncated: true
    })
  })

  it.each([true, false])(
    'routes mixed channel 1 offline with original time %s',
    async (original) => {
      vi.spyOn(can, 'getTsUs').mockReturnValue(50_000)
      const ldf = (name: string) => ({ frames: { [name]: { id: lin.frameId, name } } })
      vi.stubGlobal('dataSet', { database: { lin: { a: ldf('Speed'), b: ldf('RPM') } } })
      const filePath = path.join(tempDir, 'mixed.asc')
      fs.writeFileSync(
        filePath,
        [
          'date Wed Apr 16 09:21:13.159 2014',
          '0.090 1 123 Rx d 1 FF',
          formatLinMessage(lin, 1, 0.1),
          formatLinError('checksum error', { ...lin, checksum: 0x55 }, 1, 0.2),
          formatLinEvent('busSleep', 1, 0.3)
        ].join('\n')
      )
      const canBase = vi.fn()
      const canDevice = { info: {}, log: { canBase } } as unknown as CanBase
      const write = vi.fn()
      const linDevices = new Map<string, LinBase>()
      for (const id of ['a', 'b']) {
        const linBase = vi.fn((msg: LinMsg) => {
          if (id === 'a') msg.data[0] = 0xff
        })
        linDevices.set(id, {
          info: { name: id, database: id },
          log: { linBase, error: vi.fn(), sendEvent: vi.fn() },
          write,
          _write: write
        } as unknown as LinBase)
      }
      const channel = ['can', 'a', 'b']
      const state = await runReplay(
        {
          id: 'mixed',
          name: 'mixed',
          filePath,
          format: 'asc',
          channel,
          channelMap: [{ logChannel: 1, deviceIds: channel }],
          mode: 'online',
          speedFactor: 0,
          useOriginalTime: original
        },
        new Map([['can', canDevice]]),
        linDevices
      )
      expect(state).toBe('completed')
      expect(write).not.toHaveBeenCalled()
      expect(canBase).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 0x123 }))
      expect(linDevices.get('a')!.log.linBase).toHaveBeenCalledWith(
        expect.objectContaining({ database: 'a', name: 'Speed' })
      )
      const { linBase, error, sendEvent } = linDevices.get('b')!.log
      expect(linBase).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ ...lin, ts: 150_000, device: 'b', database: 'b', name: 'RPM' })
      )
      const message = vi.mocked(linBase).mock.calls[0][0]
      const utc = new Date(2014, 3, 16, 9, 21, 13, 259).toISOString().slice(0, 23).replace('T', ' ')
      expect(message.originalTs).toBe(original ? 100_000 : undefined)
      expect(message.absTimeStr).toBe(original ? utc : undefined)
      expect(error).toHaveBeenCalledExactlyOnceWith(
        250_000,
        expect.stringMatching(/checksum/i),
        expect.objectContaining({ frameId: lin.frameId, checksum: 0x55 })
      )
      expect(sendEvent).toHaveBeenCalledExactlyOnceWith('busSleep', 350_000)
      expect(warnText()).toEqual([])
    }
  )

  it('warns once about a LIN channel mapped only to CAN across repeats', async () => {
    const filePath = path.join(tempDir, 'mismatched.asc')
    fs.writeFileSync(filePath, formatLinMessage(lin, 2, 0.1))
    const { delivered } = await replayFile([{ logChannel: 2, deviceIds: ['sim'] }], filePath, 2)
    expect(delivered).toEqual([])
    expect(warnText().filter((msg) => /channel 2.*LIN device/.test(msg))).toHaveLength(1)
    expect(warnText().some((msg) => msg.includes('dropped 2'))).toBe(true)
  })
})

describe('mergeReplayChannelMap', () => {
  it('replaces the empty default row with channels from the file', () => {
    expect(mergeReplayChannelMap([{ logChannel: 1, deviceIds: [] }], [4])).toEqual([
      { logChannel: 4, deviceIds: [] }
    ])
  })

  it('moves a device off the default channel when the file has one other channel', () => {
    expect(mergeReplayChannelMap([{ logChannel: 1, deviceIds: ['sim'] }], [4])).toEqual([
      { logChannel: 4, deviceIds: ['sim'] }
    ])
  })

  it('keeps an existing device assignment when the file has several channels', () => {
    expect(mergeReplayChannelMap([{ logChannel: 1, deviceIds: ['sim'] }], [2, 4])).toEqual([
      { logChannel: 1, deviceIds: ['sim'] },
      { logChannel: 2, deviceIds: [] },
      { logChannel: 4, deviceIds: [] }
    ])
  })

  it('leaves a matching map unchanged', () => {
    expect(mergeReplayChannelMap([{ logChannel: 4, deviceIds: ['sim'] }], [4])).toEqual([
      { logChannel: 4, deviceIds: ['sim'] }
    ])
  })

  it('does not move an assigned device when the scan did not read the whole file', () => {
    expect(
      mergeReplayChannelMap([{ logChannel: 1, deviceIds: ['sim'] }], [4], { allowRetarget: false })
    ).toEqual([
      { logChannel: 1, deviceIds: ['sim'] },
      { logChannel: 4, deviceIds: [] }
    ])
  })
})
