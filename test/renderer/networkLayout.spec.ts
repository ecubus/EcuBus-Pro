import * as joint from '@joint/core'
import { describe, expect, it, vi } from 'vitest'
import {
  freePosition,
  groupByDevice,
  positionsForCards,
  tapOffset,
  validPosition
} from '../../src/renderer/src/views/uds/network/canvas/layout'
import {
  connection,
  createRoutingScheduler,
  highlightPaths,
  routeBuses
} from '../../src/renderer/src/views/uds/network/canvas/routing'

describe('Network layout', () => {
  it('puts private branches in their device row and shared nodes in a single clear column', () => {
    const ids = ['a', 'b', 'node', 'replay', 'shared', 'logger', 'orphan']
    const links = [
      { device: 'a', peer: 'node' },
      { device: 'a', peer: 'node' },
      { device: 'b', peer: 'replay' },
      { device: 'a', peer: 'shared' },
      { device: 'b', peer: 'shared' },
      { device: 'a', peer: 'logger' }
    ]
    const positions = groupByDevice(ids, ['a', 'b'], links)
    expect(positions.size).toBe(ids.length)
    expect(new Set([...positions.values()].map((p) => JSON.stringify(p))).size).toBe(ids.length)
    expect(positions.get('replay')?.y).toBe(positions.get('b')?.y)
    expect(positions.get('shared')!.x).toBeGreaterThan(positions.get('logger')!.x)
    expect(positions.get('orphan')!.y).toBeGreaterThan(positions.get('b')!.y)
    expect(groupByDevice(ids, ['a', 'b'], links.reverse())).toEqual(positions)
  })

  it('handles empty and disconnected projects', () => {
    expect(groupByDevice([], [], []).size).toBe(0)
    expect(groupByDevice(['a', 'b', 'c'], [], []).get('c')).toEqual({ x: 0, y: 200 })
  })

  it('finds a free location for mixed replay, script and device cards', () => {
    const first = { x: -200, y: -200 }
    expect(freePosition(first, [first, { x: -440, y: -190 }], false)).toEqual({ x: -700, y: -200 })
    expect(freePosition({ x: 0, y: 0 }, [{ x: 0, y: 0 }], true)).toEqual({ x: 0, y: 200 })
    expect(validPosition(first)).toBe(true)
    expect(validPosition({ x: NaN, y: 0 })).toBe(false)
    expect(validPosition(undefined)).toBe(false)
    expect(tapOffset(0, 1)).toBe(0)
    expect(tapOffset(15, 16)).toBeLessThanOrEqual(60)
  })

  it('reserves later cards but releases deleted or invalid positions without modifying the project', () => {
    const start = { x: -200, y: -200 }
    const saved = {
      grouped: false,
      positions: {
        script: start,
        deletedReplay: { x: -700, y: -200 },
        laterCard: { x: -450, y: -200 },
        invalid: { x: NaN, y: -200 }
      }
    }
    const ids = ['script', 'newReplay', 'laterCard', 'invalid']
    const positions = positionsForCards(saved, ids)
    expect(Object.keys(positions)).toEqual(['script', 'laterCard'])
    const replay = freePosition(start, Object.values(positions), false)
    expect(replay).toEqual({ x: -700, y: -200 })
    expect(saved.positions.deletedReplay).toEqual(replay)
    expect(positionsForCards(saved, [])).toEqual({})
  })

  it('routes shared taps, preserves logger direction and highlights only connected paths', () => {
    const graph = new joint.dia.Graph()
    const add = (id: string, x: number, y: number) =>
      new joint.shapes.standard.Rectangle({
        id,
        position: { x, y },
        size: { width: 150, height: 100 }
      }).addTo(graph)
    add('a', 0, 0)
    add('b', 0, 200)
    add('node', 200, 0)
    add('log', 400, 0)
    const edge = (from: string, to: string, device: string) =>
      new joint.shapes.standard.Link({
        source: { id: from },
        target: { id: to },
        device
      }).addTo(graph)
    const a = edge('node', 'a', 'a')
    const b = edge('a', 'log', 'a')
    const c = edge('b', 'log', 'b')
    routeBuses(graph, true)
    expect(connection(a)).toEqual({ device: 'a', peer: 'node' })
    expect(b.source().id).toBe('a')
    expect(b.target().id).toBe('log')
    expect(b.vertices()[0]).toEqual(a.vertices()[1])
    expect(b.vertices()[1].x).not.toBe(c.vertices()[1].x)
    highlightPaths(graph, 'log')
    expect(b.get('z')).toBeGreaterThan(a.get('z')!)
    expect(c.get('z')).toBe(b.get('z'))
    highlightPaths(graph)
    expect(b.get('z')).toBe(a.get('z'))
    const obstacle = add('obstacle', 300, 125)
    routeBuses(graph, true)
    expect(b.router()?.name).toBe('manhattan')
    expect(b.vertices()).toEqual([])
    obstacle.remove()
    routeBuses(graph, true)
    expect(b.router()?.name).toBe('normal')
    routeBuses(graph, false)
    expect(b.vertices()).toEqual([])
    expect(b.attr('line/vertexMarker')).toBeUndefined()
  })

  it('keeps shared taps in device order when highlighting changes the link stacking order', () => {
    const graph = new joint.dia.Graph()
    for (const [id, x, y] of [
      ['z-device', 0, 0],
      ['a-device', 0, 200],
      ['script', 200, 0],
      ['log', 400, 0]
    ] as const) {
      new joint.shapes.standard.Rectangle({
        id,
        position: { x, y },
        size: { width: 150, height: 100 }
      }).addTo(graph)
    }
    const links = ['a-device', 'z-device'].map((device) => {
      const edge = (from: string, to: string) =>
        new joint.shapes.standard.Link({
          source: { id: from },
          target: { id: to },
          device,
          z: -2
        }).addTo(graph)
      return { script: edge('script', device), log: edge(device, 'log') }
    })
    const taps = () => links.map(({ script, log }) => [script.vertices()[0].x, log.vertices()[1].x])
    routeBuses(graph, true)
    const initial = taps()
    for (const selected of ['a-device', 'z-device', undefined]) {
      highlightPaths(graph, selected)
      routeBuses(graph, true)
      expect(taps()).toEqual(initial)
    }
    expect(initial).toEqual([
      [287, 487],
      [263, 463]
    ])
  })

  it.each([true, false])(
    'refreshes an existing Manhattan route once per obstacle change (grouped=%s)',
    async (grouped) => {
      const graph = new joint.dia.Graph()
      const add = (id: string, x: number, y: number) =>
        new joint.shapes.standard.Rectangle({
          id,
          position: { x, y },
          size: { width: 150, height: 100 }
        }).addTo(graph)
      const device = add('a', 40, 50)
      add('b', 620, 100)
      const link = new joint.shapes.standard.Link({
        source: { id: 'b' },
        target: { id: 'a' },
        device: 'a'
      }).addTo(graph)
      const requestConnectionUpdate = vi.fn()
      const paper = {
        findViewByModel: () => ({ requestConnectionUpdate })
      } as unknown as joint.dia.Paper
      const schedule = createRoutingScheduler(graph, (changed) =>
        routeBuses(graph, grouped, paper, changed)
      )
      schedule()
      await Promise.resolve()
      expect(link.router()?.name).toBe('manhattan')
      device.position(50, 50)
      await Promise.resolve()
      expect(requestConnectionUpdate).not.toHaveBeenCalled()

      const obstacle = add('c', 300, 300)
      await Promise.resolve()
      expect(requestConnectionUpdate).toHaveBeenCalledTimes(1)
      obstacle.startBatch('pointer')
      obstacle.position(300, 200)
      await Promise.resolve()
      obstacle.position(300, 85)
      await Promise.resolve()
      expect(requestConnectionUpdate).toHaveBeenCalledTimes(1)
      obstacle.stopBatch('pointer')
      await Promise.resolve()
      expect(requestConnectionUpdate).toHaveBeenCalledTimes(2)

      device.position(40, 50)
      obstacle.position(300, 300)
      await Promise.resolve()
      expect(requestConnectionUpdate).toHaveBeenCalledTimes(3)
      obstacle.remove()
      await Promise.resolve()
      expect(requestConnectionUpdate).toHaveBeenCalledTimes(4)
    }
  )
})
