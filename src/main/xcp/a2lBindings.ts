import { getCachedA2lDocument } from '../a2l'
import type { A2lContent } from '../share/a2l'
import { a2lSignalId, type A2lSignalRef, type A2lSignalSample } from '../share/a2lSignal'
import type { XcpConnectionConfig } from '../share/xcpConfig'
import { a2lDecoder } from './a2lValue'
import { XcpMemory, type XcpMemorySample } from './xcpMemory'

type Binding = {
  key: string
  address: number
  extension: number
  size: number
  decode: ReturnType<typeof a2lDecoder>
  failed?: boolean
}

/** Shared across views, scoped to one measurement. */
export class A2lBindings {
  private bindings = new Map<string, Binding[]>()
  private revision = 0

  constructor(
    private configs: Record<string, XcpConnectionConfig>,
    private projectPath: string,
    private publish: (key: string, sample: A2lSignalSample, ts: number) => void
  ) {}

  async update(refs: A2lSignalRef[]) {
    const revision = ++this.revision
    const grouped = new Map<string, Map<string, A2lSignalRef>>()
    for (const ref of refs) {
      if (!grouped.has(ref.connectionId)) grouped.set(ref.connectionId, new Map())
      grouped.get(ref.connectionId)!.set(a2lSignalId(ref), ref)
    }
    const next = new Map<string, Binding[]>()
    for (const [id, symbols] of grouped) {
      const config = this.configs[id]
      if (!config?.a2lFile) continue
      try {
        const { doc } = await getCachedA2lDocument(config.a2lFile, {
          projectPath: this.projectPath
        })
        if (this.revision !== revision) return
        const modules = new Map<string, A2lContent>()
        const bindings: Binding[] = []
        for (const [key, ref] of symbols) {
          try {
            const symbol = doc.getSymbol(ref.name, ref.moduleName)
            if (!symbol || symbol.kind !== ref.kind || symbol.address == null || !symbol.size)
              throw new Error('Missing A2L symbol or address')
            const decode = a2lDecoder(symbol, () => {
              if (!modules.has(ref.moduleName))
                modules.set(ref.moduleName, doc.getContent(ref.moduleName))
              return modules.get(ref.moduleName)!
            })
            bindings.push({
              key,
              address: symbol.address,
              extension: symbol.ecuAddressExtension & 0xff,
              size: symbol.size,
              decode
            })
          } catch (error) {
            sysLog.warn(`A2L ${config.name}.${ref.moduleName}.${ref.name}: ${error}`)
          }
        }
        next.set(id, bindings)
      } catch (error) {
        sysLog.warn(`A2L ${config.name}: ${error}`)
      }
    }
    if (this.revision === revision) this.bindings = next
  }

  clear() {
    this.revision++
    this.bindings.clear()
  }

  observe(connectionId: string) {
    return new XcpMemory((sample) => this.receive(connectionId, sample))
  }

  private receive(connectionId: string, sample: XcpMemorySample) {
    const bindings = this.bindings.get(connectionId)
    if (!bindings) return
    for (const binding of bindings) {
      if (binding.extension !== sample.extension) continue
      const offset = (binding.address - sample.address) * sample.granularity
      if (offset < 0 || offset + binding.size > sample.bytes.length) continue
      try {
        const value = binding.decode(
          sample.bytes.subarray(offset, offset + binding.size),
          sample.byteOrder
        )
        this.publish(binding.key, value, sample.ts)
        binding.failed = false
      } catch (error) {
        if (!binding.failed) sysLog.warn(`A2L ${binding.key}: ${error}`)
        binding.failed = true
      }
    }
  }
}

export let activeA2lBindings: A2lBindings | undefined

export function setA2lBindings(bindings?: A2lBindings) {
  activeA2lBindings?.clear()
  activeA2lBindings = bindings
}
