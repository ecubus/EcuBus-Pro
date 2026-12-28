import { a2lSignalId, type A2lSignalRow } from 'nodeCan/a2lSignal'
import type { GraphBindSignalValue, GraphNode } from 'src/preload/data'

export function a2lSignalNode(
  connection: { id: string; name: string },
  moduleName: string,
  row: A2lSignalRow
): GraphNode<GraphBindSignalValue> | undefined {
  if (!row.bindable || row.kind === 'axis' || !row.size) return
  const a2l = { connectionId: connection.id, moduleName, kind: row.kind, name: row.name }
  return {
    id: a2lSignalId(a2l),
    type: 'signal',
    name: row.name,
    enable: true,
    color: '',
    bindValue: {
      dbKey: connection.id,
      dbName: `A2L.${connection.name}.${moduleName}`,
      signalName: row.name,
      bitLength: row.size * 8,
      a2l
    },
    yAxis: { min: row.lowerLimit, max: row.upperLimit, unit: row.unit }
  }
}
