import type { A2lSymbol, A2lSymbolBrief } from './a2l'
import type {
  DataSet,
  GraphBindSignalValue,
  GraphBindVariableValue,
  GraphNode
} from 'src/preload/data'

/** Project bindings identify the symbol, never a possibly stale ECU address. */
export interface A2lSignalRef {
  connectionId: string
  moduleName: string
  kind: 'measurement' | 'characteristic'
  name: string
}

export type A2lSignalRow = A2lSymbolBrief & { bindable: boolean }

export function boundA2lSignals(data: Pick<DataSet, 'datas' | 'graphs' | 'guages' | 'panels'>) {
  const refs = new Map<string, A2lSignalRef>()
  function collect(node: GraphNode<GraphBindSignalValue | GraphBindVariableValue>) {
    if (node.enable && node.bindValue && 'a2l' in node.bindValue && node.bindValue.a2l) {
      refs.set(node.id, node.bindValue.a2l)
    }
  }
  for (const group of [data.datas, data.graphs, data.guages])
    Object.values(group ?? {}).forEach(collect)
  for (const panel of Object.values(data.panels ?? {})) {
    for (const control of panel.document?.controls ?? []) {
      if (control.binding?.kind === 'signal') collect(control.binding.node)
    }
  }
  return [...refs.values()]
}

export interface A2lSignalSample {
  rawValue: number
  value: number | string
}

export function a2lSignalId(ref: A2lSignalRef) {
  const part = (s: string) => encodeURIComponent(s).replaceAll('.', '%2E')
  return `a2l.${part(ref.connectionId)}.${part(ref.moduleName)}.${ref.kind}.signals.${part(ref.name)}`
}

/** A graph point must correspond to one directly addressable numeric value. */
export function isA2lScalar(symbol: A2lSymbol | null) {
  if (!symbol || symbol.address == null || !symbol.size || !symbol.dataType) return false
  const item = symbol.measurement ?? symbol.characteristic
  if (!item || item.matrixDim?.some((n) => n > 1)) return false
  const method = symbol.compuMethod
  if (symbol.conversion !== 'NO_COMPU_METHOD') {
    if (!method || method.conversionType === 'FORM') return false
    if (method.conversionType === 'RAT_FUNC' && (method.coeffs?.a !== 0 || method.coeffs?.d !== 0))
      return false
    if (method.conversionType === 'LINEAR' && !method.coeffsLinear) return false
  }
  if (
    symbol.byteOrder &&
    !['MSB_LAST', 'LITTLE_ENDIAN', 'MSB_FIRST', 'BIG_ENDIAN'].includes(symbol.byteOrder)
  )
    return false
  if (symbol.kind === 'measurement') return (symbol.measurement?.arraySize ?? 1) === 1
  return (
    symbol.characteristic?.characteristicType === 'VALUE' &&
    (symbol.characteristic.number ?? 1) === 1
  )
}
