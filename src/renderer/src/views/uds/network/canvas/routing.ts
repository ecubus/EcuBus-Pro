import type { dia } from '@joint/core'
import { tapOffset, type Connection } from './layout'

export function connection(link: dia.Link): Connection {
  // Logger edges point out of the device. The other edges point into it.
  const from = String(link.source().id)
  const to = String(link.target().id)
  return link.get('device') === from ? { device: from, peer: to } : { device: to, peer: from }
}

export function createRoutingScheduler(graph: dia.Graph, route: (changed: string[]) => void) {
  let pending = false
  const changed = new Set<string>()
  function schedule() {
    if (pending) return
    pending = true
    queueMicrotask(() => {
      pending = false
      // Keep updating bus taps during a drag, but reroute unrelated paths only on drop.
      const obstacles = graph.hasActiveBatch('pointer') ? [] : [...changed]
      if (obstacles.length) changed.clear()
      route(obstacles)
    })
  }
  graph.on('add remove change:position', (cell: dia.Cell) => {
    if (cell.isElement()) changed.add(String(cell.id))
    schedule()
  })
  graph.on('batch:stop', ({ batchName }) => {
    if (batchName === 'pointer' && changed.size) schedule()
  })
  return schedule
}

export function routeBuses(
  graph: dia.Graph,
  grouped: boolean,
  paper?: dia.Paper,
  changed: string[] = []
) {
  const links = graph.getLinks()
  const cards = graph.getElements()
  // Highlighting changes link z-order. Assign taps in the same device order as the bus rows.
  const order = new Map(cards.map((card, index) => [String(card.id), index]))
  const taps = new Map<string, string[]>()
  for (const link of links) {
    const { device, peer } = connection(link)
    if (!order.has(device) || !order.has(peer)) continue
    const group = taps.get(peer) ?? []
    group.push(device)
    taps.set(peer, group)
  }
  for (const group of taps.values()) group.sort((a, b) => order.get(a)! - order.get(b)!)
  const bounds = new Map(cards.map((card) => [String(card.id), card.getBBox()]))
  const obstacles = [...bounds.values()]
  for (const link of links) {
    const { device, peer } = connection(link)
    const bus = bounds.get(device)
    const card = bounds.get(peer)
    if (!bus || !card) continue
    const group = taps.get(peer)!
    const dx = tapOffset(group.indexOf(device), group.length)
    const x1 = bus.center().x
    const x2 = card.center().x + dx
    const y = bus.bottomLeft().y + 40
    // When manual edits block the shared trunk, route just that edge around the cards.
    const blocked =
      grouped &&
      (card.bottomLeft().y >= y ||
        obstacles.some(
          (box) =>
            (box.y < y &&
              box.y + box.height > y &&
              box.x < Math.max(x1, x2) &&
              box.x + box.width > Math.min(x1, x2)) ||
            (box.y < y &&
              box.y + box.height > card.y + card.height &&
              box.x < x2 &&
              box.x + box.width > x2) ||
            (box.y < y &&
              box.y + box.height > bus.y + bus.height &&
              box.x < x1 &&
              box.x + box.width > x1)
        ))
    if (!grouped || blocked) {
      if (link.get('router')?.name === 'manhattan') {
        // JointJS automatically refreshes links attached to a moved endpoint only.
        if (changed.some((id) => id !== device && id !== peer)) {
          paper?.findViewByModel<dia.LinkView>(link)?.requestConnectionUpdate()
        }
        continue
      }
      link.removeAttr('line/vertexMarker')
      link.set({
        source: { id: link.source().id },
        target: { id: link.target().id },
        vertices: [],
        router: { name: 'manhattan', args: { padding: 12 } }
      })
      continue
    }

    // Only true junctions carry dots. A crossing without a dot is a separate bus.
    link.attr('line/vertexMarker', { type: 'circle', r: 3 })
    const deviceEnd = {
      id: device,
      anchor: { name: 'bottom' },
      connectionPoint: { name: 'anchor' }
    }
    const peerEnd = {
      id: peer,
      anchor: { name: 'bottom', args: { dx } },
      connectionPoint: { name: 'anchor' }
    }
    const outgoing = link.source().id === device
    const vertices = [
      { x: x1, y },
      { x: x2, y }
    ]
    link.set({
      source: outgoing ? deviceEnd : peerEnd,
      target: outgoing ? peerEnd : deviceEnd,
      vertices: outgoing ? vertices : vertices.reverse(),
      router: { name: 'normal' }
    })
  }
}

export function highlightPaths(graph: dia.Graph, selected?: string) {
  for (const link of graph.getLinks()) {
    const active = selected && (link.source().id === selected || link.target().id === selected)
    const color = active ? 'var(--el-color-primary)' : 'var(--el-text-color-secondary)'
    if (link.attr('line/stroke') === color) continue
    link.set('z', active ? -1 : -2)
    link.attr({
      line: {
        stroke: color,
        strokeWidth: active ? 3 : 2,
        targetMarker: { type: 'path', d: 'M 8 -4 0 0 8 4 Z', fill: color }
      }
    })
  }
}
