export type Point = { x: number; y: number }
export type NetworkLayout = { grouped: boolean; positions: Record<string, Point> }
export type Connection = { device: string; peer: string }

export function validPosition(point?: Point): point is Point {
  return !!point && Number.isFinite(point.x) && Number.isFinite(point.y)
}

// Only reserve space for cards that still exist, including those loaded later.
export function positionsForCards(layout: NetworkLayout, ids: Iterable<string>) {
  const active = new Set(ids)
  return Object.fromEntries(
    Object.entries(layout.positions ?? {}).filter(
      ([id, point]) => active.has(id) && validPosition(point)
    )
  )
}

// One horizontal bus per device. Shared peers get their own columns to the right
// of every private branch, so their vertical drops never cross another card.
export function groupByDevice(ids: string[], devices: string[], connections: Connection[]) {
  const rows = new Map(devices.map((id, index) => [id, index]))
  const owners = new Map<string, Set<string>>()
  for (const { device, peer } of connections) {
    if (!rows.has(device)) continue
    if (!owners.has(peer)) owners.set(peer, new Set())
    owners.get(peer)!.add(device)
  }

  const positions = new Map<string, Point>()
  const counts = devices.map(() => 0)
  const shared: string[] = []
  const isolated: string[] = []
  for (const [id, row] of rows) positions.set(id, { x: 0, y: row * 200 })
  for (const id of ids) {
    if (rows.has(id)) continue
    const group = owners.get(id)
    if (!group?.size) isolated.push(id)
    else if (group.size > 1) shared.push(id)
    else {
      const row = rows.get([...group][0])!
      positions.set(id, { x: ++counts[row] * 200, y: row * 200 })
    }
  }

  const maxCount = Math.max(0, ...counts)
  shared.forEach((id, index) => positions.set(id, { x: (maxCount + index + 1) * 200, y: 0 }))
  const columns = Math.max(maxCount + shared.length + 1, Math.ceil(Math.sqrt(isolated.length)))
  isolated.forEach((id, index) =>
    positions.set(id, {
      x: (index % columns) * 200,
      y: (devices.length + Math.floor(index / columns)) * 200
    })
  )
  return positions
}

export function freePosition(start: Point, occupied: Point[], vertical: boolean): Point {
  const point = { ...start }
  while (occupied.some((p) => Math.abs(p.x - point.x) < 170 && Math.abs(p.y - point.y) < 120)) {
    if (vertical) point.y += 200
    else point.x -= 250
  }
  return point
}

// Separate taps on shared cards. The card is 150px wide, with 15px margins.
export function tapOffset(index: number, count: number) {
  return (index - (count - 1) / 2) * Math.min(24, 120 / Math.max(1, count - 1))
}
