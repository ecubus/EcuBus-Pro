import { describe, expect, it } from 'vitest'
import {
  defaultXcpConnection,
  mergeDaqEvents,
  normalizeXcpProject,
  resolveXcpConnection,
  validateXcpConnection,
  xcpLinkedDeviceId,
  type XcpConnectionConfig
} from 'src/main/share/xcpConfig'
import { readSlaveDaqEvents } from 'src/main/xcp/openConfig'
import { XcpMaster, XcpTransport } from 'src/main/xcp/xcpMaster'

function saved(partial: Partial<XcpConnectionConfig> = {}): XcpConnectionConfig {
  return defaultXcpConnection({ id: '1', name: 'ecu', device: 'CAN1', ...partial })
}

describe('XCP project config', () => {
  it('validates CAN and Ethernet fields and survives a project-file round trip', () => {
    expect(validateXcpConnection(saved())).toEqual([])
    const udp = saved({ transport: 'udp', ip: '127.0.0.1', port: 5555, timeout: 1500 })
    expect(validateXcpConnection(udp)).toEqual([])
    const loaded = JSON.parse(JSON.stringify(udp)) as XcpConnectionConfig
    expect(validateXcpConnection(loaded)).toEqual([])
    expect(loaded.timeout).toBe(1500)

    expect(validateXcpConnection(saved({ name: '  ' })).join(' ')).toContain('name')
    expect(validateXcpConnection(saved({ device: '' })).join(' ')).toContain('device')
    expect(validateXcpConnection(saved({ canIdCmd: 0x7e1 })).join(' ')).toContain('differ')
    expect(validateXcpConnection(saved({ timeout: 0 })).join(' ')).toContain('timeout')
    expect(validateXcpConnection(saved({ brs: true, canfd: false })).join(' ')).toContain('brs')
    expect(validateXcpConnection(saved({ transport: 'tcp', ip: '', port: 0 })).join(' ')).toContain(
      'IP'
    )
  })

  it('validates classic CAN vs CAN-FD dlc, daqEvent range, invalid transport, and degenerate hosts', () => {
    // Classic CAN dlc: 1..8 only
    expect(validateXcpConnection(saved({ canfd: false, dlc: 8 }))).toEqual([])
    expect(validateXcpConnection(saved({ canfd: false, dlc: 12 })).join(' ')).toContain('dlc')

    // CAN-FD dlc: valid set only
    expect(validateXcpConnection(saved({ canfd: true, dlc: 12 }))).toEqual([])
    expect(validateXcpConnection(saved({ canfd: true, dlc: 64 }))).toEqual([])
    expect(validateXcpConnection(saved({ canfd: true, dlc: 10 })).join(' ')).toContain('dlc')
    expect(validateXcpConnection(saved({ canfd: true, dlc: 65 })).join(' ')).toContain('dlc')

    // daqEvent: 0..0xffff
    expect(validateXcpConnection(saved({ daqEvent: 0 }))).toEqual([])
    expect(validateXcpConnection(saved({ daqEvent: 0xffff }))).toEqual([])
    expect(validateXcpConnection(saved({ daqEvent: 0x10000 })).join(' ')).toContain('DAQ')

    // Invalid transport does not emit IP/port errors
    const badTransport = validateXcpConnection(
      saved({ transport: 'serial' as any, ip: '', port: 0 })
    )
    expect(badTransport).toHaveLength(1)
    expect(badTransport[0]).toContain('transport')

    // Degenerate hosts rejected, valid IPv6 and hostnames accepted
    expect(validateXcpConnection(saved({ transport: 'udp', ip: '...' })).join(' ')).toContain('IP')
    expect(validateXcpConnection(saved({ transport: 'udp', ip: ':::' })).join(' ')).toContain('IP')
    expect(validateXcpConnection(saved({ transport: 'udp', ip: '999.1.1.1' })).join(' ')).toContain(
      'IP'
    )
    expect(validateXcpConnection(saved({ transport: 'udp', ip: '::1' }))).toEqual([])
    expect(validateXcpConnection(saved({ transport: 'tcp', ip: 'ecu.local' }))).toEqual([])
  })

  it('opens a GUI connection by name and validates inline addresses', () => {
    const cfg = saved({ timeout: 2500, canfd: true })
    const byName = resolveXcpConnection('ecu', { [cfg.id]: cfg }, 'Other')
    expect(byName.timeout).toBe(2500)
    expect(byName.device).toBe('Other')
    expect(byName.canfd).toBe(true)

    const inlineUdp = resolveXcpConnection(
      { transport: 'udp', ip: '10.0.0.2', port: 18001, timeout: 800 },
      {}
    )
    expect(inlineUdp.transport).toBe('udp')
    expect(inlineUdp.port).toBe(18001)
    expect(validateXcpConnection(inlineUdp)).toEqual([])

    // Inline CAN allows empty device so caller picks the node's first CAN device
    const inlineCan = resolveXcpConnection({ canIdCmd: 0x7e0, canIdResp: 0x7e1 }, {})
    expect(inlineCan.transport).toBe('can')
    expect(inlineCan.device).toBe('')

    // Inline validation rejects invalid addresses, unknown transport, and null
    expect(() => resolveXcpConnection('missing', {})).toThrow(/not found/)
    expect(() => resolveXcpConnection(null as any, {})).toThrow(/required/)
    expect(() =>
      resolveXcpConnection({ transport: 'serial' as any, canIdCmd: 1, canIdResp: 2 }, {})
    ).toThrow(/Unknown XCP transport/)
    expect(() => resolveXcpConnection({ canIdCmd: 0x7e0, canIdResp: 0x7e0 }, {})).toThrow(/differ/)
    expect(() => resolveXcpConnection({ transport: 'udp', ip: '...', port: 5555 }, {})).toThrow(
      /IP/
    )
  })

  it('keeps the latest slave event name for a channel', () => {
    const merged = mergeDaqEvents(
      [{ channel: 0, name: 'tick', source: 'slave' }],
      [
        { channel: 0, name: 'tick-live', source: 'slave', priority: 1 },
        { channel: 1, name: 'loop', source: 'slave' }
      ]
    )
    expect(merged.map((item) => item.name)).toEqual(['tick-live', 'loop'])
    expect(merged[0].priority).toBe(1)
  })

  it('normalizes project objects and ignores null or array inputs', () => {
    expect(normalizeXcpProject(null)).toEqual({})
    expect(normalizeXcpProject([])).toEqual({})
    expect(normalizeXcpProject({ arr: [1, 2, 3], nil: null })).toEqual({})

    const loaded = normalizeXcpProject({
      old: {
        id: 'old',
        name: 'ecu',
        device: 'CAN1',
        a2lFile: '/tmp/ecu.a2l',
        a2lObjects: [{ name: 'counter', address: 1 }],
        seedKeyDll: 'key.dll',
        daqEvents: [
          { channel: 0, name: 'from-file', source: 'a2l' },
          { channel: 1, name: 'tick', source: 'slave' }
        ],
        daqEvent: 1
      }
    })
    const cfg = loaded.old
    expect(cfg.a2lFile).toBe('/tmp/ecu.a2l')
    expect(cfg).not.toHaveProperty('a2lObjects')
    expect(cfg).not.toHaveProperty('seedKeyDll')
    expect(cfg.daqEvents).toEqual([
      { channel: 0, name: 'from-file', source: 'a2l' },
      { channel: 1, name: 'tick', source: 'slave' }
    ])
    expect(cfg.daqEvent).toBe(1)
    expect(validateXcpConnection(cfg)).toEqual([])
    const roundTrip = JSON.parse(JSON.stringify(cfg)) as XcpConnectionConfig
    expect(Object.keys(roundTrip).sort()).toEqual(
      Object.keys(saved({ a2lFile: '/tmp/ecu.a2l' })).sort()
    )
  })

  it('links a CAN connection to its device and a UDP connection to Ethernet', () => {
    const devices = {
      can1: { type: 'can', canDevice: { name: 'SIMULATE_0' } },
      eth1: { type: 'eth', ethDevice: { name: 'ETH0' } }
    }
    expect(xcpLinkedDeviceId(saved({ device: 'SIMULATE_0' }), devices)).toBe('can1')
    expect(xcpLinkedDeviceId(saved({ transport: 'udp', device: 'ETH0' }), devices)).toBe('eth1')
    expect(xcpLinkedDeviceId(saved({ transport: 'udp', device: '' }), devices)).toBeUndefined()
    expect(xcpLinkedDeviceId(saved({ device: 'missing' }), devices)).toBeUndefined()
  })

  it('uses the configured timeout on every request', async () => {
    let seen = 0
    const transport: XcpTransport = {
      async request(_packet, timeout) {
        seen = timeout ?? 0
        return Buffer.from([0xff, 0x01, 0x80, 8, 8, 0, 0x14, 0x14])
      },
      async send() {
        return undefined
      },
      close() {
        return undefined
      }
    }
    const master = new XcpMaster(transport, 2500)
    await master.connect(0)
    expect(seen).toBe(2500)
  })

  it('readSlaveDaqEvents skips channels that return an error', async () => {
    const transport: XcpTransport = {
      async request(packet) {
        const pid = packet[0]
        if (pid === 0xda) {
          // GET_DAQ_PROCESSOR_INFO: maxEvent = 3
          return Buffer.from([0xff, 0x00, 0x00, 0x00, 0x03, 0x00, 0x00, 0x00])
        }
        if (pid === 0xd7) {
          // GET_DAQ_EVENT_INFO: channel at offset 2..3 (LE)
          const ch = packet.readUInt16LE(2)
          if (ch === 1) return Buffer.from([0xfe, 0x22]) // ERR_OUT_OF_RANGE
          return Buffer.from([0xff, 0x04, 0x01, 0x00, 10, 6, ch])
        }
        return Buffer.from([0xfe, 0x20])
      },
      async send() {
        return undefined
      },
      close() {
        return undefined
      }
    }
    const master = new XcpMaster(transport, 1000)
    const events = await readSlaveDaqEvents(master)
    expect(events.map((e) => e.channel)).toEqual([0, 2])
  })
})
