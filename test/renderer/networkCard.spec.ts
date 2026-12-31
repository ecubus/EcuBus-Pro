import { describe, expect, it } from 'vitest'
import type { UdsDevice } from 'nodeCan/uds'
import {
  deviceInfo,
  nodeInfo,
  replayInfo,
  logInfo,
  xcpInfo
} from '../../src/renderer/src/views/uds/network/shapes/cardInfo'
import { cardAttrs, createCard } from '../../src/renderer/src/views/uds/network/shapes/networkCard'
import { defaultXcpConnection } from '../../src/main/share/xcpConfig'

describe('Network cards', () => {
  it('keeps the original position and size and only exposes allowed actions', () => {
    const card = createCard(
      'a',
      'CAN',
      -200,
      100,
      { edit: true, panel: false, remove: false },
      { edit: 'Edit', panel: 'Panel', remove: 'Delete' }
    )
    expect(card.position()).toEqual({ x: -200, y: 100 })
    expect(card.size()).toEqual({ width: 150, height: 100 })
    const markup = JSON.stringify(card.get('markup'))
    expect(markup).toContain('network:edit')
    expect(markup).not.toContain('network:remove')
    expect(markup).not.toContain('network:panel')
  })

  it('shows CortexCAN without changing a saved CortexCAN device identity', () => {
    const device = {
      type: 'can',
      canDevice: { vendor: 'cortexcan', name: 'CORTEXCAN_CH0', handle: 'path|0' }
    } as UdsDevice
    expect(deviceInfo(device).detail).toBe('CortexCAN')
    expect(device.canDevice).toMatchObject({
      vendor: 'cortexcan',
      name: 'CORTEXCAN_CH0',
      handle: 'path|0'
    })
  })

  it('keeps the data rate exclusive to CAN FD', () => {
    const device = {
      type: 'can',
      canDevice: {
        vendor: 'vector',
        canfd: true,
        bitrate: { freq: 500000 },
        bitratefd: { freq: 2000000 }
      }
    } as UdsDevice
    expect(deviceInfo(device)).toMatchObject({
      heading: 'CAN FD',
      detail: 'VECTOR',
      summary: '500k / 2M'
    })
    device.canDevice!.canfd = false
    expect(deviceInfo(device)).toMatchObject({ heading: 'CAN', summary: '500k' })
  })

  it('ignores the legacy disabled flag on tests and retains the full name', () => {
    const info = nodeInfo({
      id: 'n',
      name: 'n',
      channel: [],
      script: 'scripts\\test.ts',
      isTest: true,
      disabled: true
    })
    const name = 'Test node with a long name'
    const idle = cardAttrs(info, '', name)
    expect(idle.root).toMatchObject({
      'data-kind': 'test',
      'data-state': 'idle',
      title: name + '\ntest.ts'
    })
    expect(idle.status.text).toBe('')
    const running = cardAttrs(info, 'Running', name)
    expect(running.root['data-state']).toBe('active')
    expect(running.status.text).toBe('Running')
    expect(running.toggle.display).toBe('none')
  })

  it('preserves the disabled state of ordinary scripts', () => {
    const info = nodeInfo({ id: 'n', name: 'Script', channel: [], disabled: true })
    const attrs = cardAttrs(info, 'Running', 'Script')
    expect(attrs.root['data-state']).toBe('disabled')
    expect(attrs.status.text).toBe('OFF')
  })

  it('reflects configuration switches and locks them while measuring', () => {
    const node = nodeInfo({ id: 'n', name: 'Script', channel: [] })
    const enabled = cardAttrs(node, '', 'Script')
    expect(enabled.toggle.display).toBe('inline')
    expect(enabled.toggle['aria-checked']).toBe('true')
    const off = cardAttrs({ ...node, disabled: true, locked: true }, '', 'Script')
    expect(off.toggle['aria-checked']).toBe('false')
    expect(off.toggle['aria-disabled']).toBe('true')
    expect(off.toggle.tabindex).toBe(-1)
    expect(off.toggleThumb.cx).toBeLessThan(enabled.toggleThumb.cx)
    for (const kind of ['test', 'device', 'interactive', 'xcp'] as const) {
      expect(cardAttrs({ ...node, kind }, '', 'Other').toggle.display).toBe('none')
    }
    for (const kind of ['replay', 'log'] as const) {
      expect(cardAttrs({ ...node, kind }, '', 'Other').toggle.display).toBe('inline')
    }
  })

  it('shows replay progress only on replay and flags missing configuration', () => {
    const replay = replayInfo({
      id: 'r',
      name: 'R',
      channel: [],
      format: 'blf',
      filePath: 'recordings/trip.blf'
    })
    expect(cardAttrs(replay, 'Playing', 'R').track.display).toBe('inline')
    expect(replay.detail).toBe('trip.blf')
    const log = logInfo({
      id: 'l',
      name: 'L',
      type: 'file',
      path: '{LocalTime}.asc',
      format: 'asc',
      channel: [],
      method: []
    })
    const attrs = cardAttrs({ ...log, issue: 'No channel' }, '', 'L')
    expect(attrs.track.display).toBe('none')
    expect(attrs.root['data-state']).toBe('issue')
    expect(attrs.root.title).toContain('No channel')
  })

  it('shows a remote endpoint for TCP and the selected device for CAN', () => {
    expect(
      xcpInfo(
        defaultXcpConnection({ id: 'x', name: 'X', transport: 'tcp', ip: '192.0.2.1', port: 5555 })
      ).detail
    ).toBe('192.0.2.1:5555')
    expect(
      xcpInfo(defaultXcpConnection({ id: 'x', name: 'X', transport: 'can', device: 'CAN1' })).detail
    ).toBe('CAN1')
  })
})
