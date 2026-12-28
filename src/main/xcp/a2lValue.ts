import type { A2lContent, A2lSymbol } from '../share/a2l'
import { isA2lScalar } from '../share/a2lSignal'
import { ByteOrder } from '../share/xcp'

function rawNumber(bytes: Buffer, type: string, little: boolean, mask?: number) {
  if (mask != null) {
    if (!Number.isSafeInteger(mask) || mask <= 0 || type.startsWith('FLOAT'))
      throw new Error('Invalid BIT_MASK')
    let bits = BigInt(mask)
    let shift = 0n
    while (!(bits & 1n)) {
      bits >>= 1n
      shift++
    }
    const unsigned =
      bytes.length === 8
        ? little
          ? bytes.readBigUInt64LE()
          : bytes.readBigUInt64BE()
        : BigInt(little ? bytes.readUIntLE(0, bytes.length) : bytes.readUIntBE(0, bytes.length))
    const masked = (unsigned >> shift) & bits
    const signed = type.startsWith('S') || type === 'A_INT64'
    return Number(signed ? BigInt.asIntN(bits.toString(2).length, masked) : masked)
  }
  switch (type) {
    case 'UBYTE':
    case 'UWORD':
    case 'ULONG':
      return little ? bytes.readUIntLE(0, bytes.length) : bytes.readUIntBE(0, bytes.length)
    case 'SBYTE':
    case 'SWORD':
    case 'SLONG':
      return little ? bytes.readIntLE(0, bytes.length) : bytes.readIntBE(0, bytes.length)
    case 'A_UINT64':
      return Number(little ? bytes.readBigUInt64LE() : bytes.readBigUInt64BE())
    case 'A_INT64':
      return Number(little ? bytes.readBigInt64LE() : bytes.readBigInt64BE())
    case 'FLOAT16_IEEE': {
      const word = little ? bytes.readUInt16LE() : bytes.readUInt16BE()
      const exp = (word >> 10) & 31
      const fraction = word & 1023
      if (exp === 31) return NaN
      return (word & 0x8000 ? -1 : 1) * (exp ? 1024 + fraction : fraction) * 2 ** ((exp || 1) - 25)
    }
    case 'FLOAT32_IEEE':
      return little ? bytes.readFloatLE() : bytes.readFloatBE()
    case 'FLOAT64_IEEE':
      return little ? bytes.readDoubleLE() : bytes.readDoubleBE()
    default:
      throw new Error(`Unknown A2L data type ${type}`)
  }
}

function conversion(
  symbol: A2lSymbol,
  content: () => A2lContent
): (raw: number) => number | string {
  const method = symbol.compuMethod
  if (symbol.conversion === 'NO_COMPU_METHOD' || method?.conversionType === 'IDENTICAL')
    return (raw) => raw
  if (method?.conversionType === 'LINEAR' && method.coeffsLinear) {
    const { a, b } = method.coeffsLinear
    return (raw) => a * raw + b
  }
  if (method?.conversionType === 'RAT_FUNC' && method.coeffs) {
    // ASAP2 RAT_FUNC maps physical -> internal. Invert only unambiguous mappings.
    const { a, b, c, d, e, f } = method.coeffs
    if (a === 0 && d === 0) return (raw) => (raw * f - c) / (b - raw * e)
  }
  if (method?.conversionType === 'TAB_VERB') {
    const table = content().compuVtabs.find((t) => t.name === method.compuTabRef)
    if (table) {
      const labels = new Map(table.entries.map((row) => [row.inVal, row.outVal]))
      return (raw) => labels.get(raw) ?? table.defaultValue ?? raw
    }
    const ranges = content().compuVtabRanges.find((t) => t.name === method.compuTabRef)
    if (ranges)
      return (raw) =>
        ranges.entries.find((row) => raw >= row.min && raw <= row.max)?.outVal ??
        ranges.defaultValue ??
        raw
  }
  if (method?.conversionType === 'TAB_INTP' || method?.conversionType === 'TAB_NOINTP') {
    const table = content().compuTabs.find((t) => t.name === method.compuTabRef)
    if (table) {
      const rows = table.entries
      return (raw) => {
        const i = rows.findIndex((row) => row.inVal >= raw)
        if (rows[i]?.inVal === raw) return rows[i].outVal
        if (i > 0 && method.conversionType === 'TAB_INTP') {
          const lo = rows[i - 1],
            hi = rows[i]
          return lo.outVal + ((raw - lo.inVal) * (hi.outVal - lo.outVal)) / (hi.inVal - lo.inVal)
        }
        return table.defaultValueNumeric ?? table.defaultValue ?? NaN
      }
    }
  }
  throw new Error(`Unsupported conversion ${symbol.conversion}`)
}

export function a2lDecoder(symbol: A2lSymbol, content: () => A2lContent) {
  if (!isA2lScalar(symbol)) throw new Error('Expected an addressable A2L scalar')
  if (symbol.characteristic) {
    const layout = content().recordLayouts.find((l) => l.name === symbol.characteristic!.deposit)
    const field = layout?.fncValues
    if (field?.position !== 1 || field.addressType !== 'DIRECT')
      throw new Error('Unsupported record layout')
  }
  const convert = conversion(symbol, content)
  const mask = symbol.measurement?.bitMask ?? symbol.characteristic?.bitMask
  return (bytes: Buffer, byteOrder: ByteOrder) => {
    if (bytes.length !== symbol.size) throw new Error('Incomplete A2L scalar')
    const little = symbol.byteOrder
      ? ['MSB_LAST', 'LITTLE_ENDIAN'].includes(symbol.byteOrder)
      : byteOrder === ByteOrder.INTEL
    const rawValue = rawNumber(bytes, symbol.dataType!, little, mask)
    if (
      !Number.isFinite(rawValue) ||
      (!symbol.dataType!.startsWith('FLOAT') && !Number.isSafeInteger(rawValue))
    ) {
      throw new Error('Raw value outside supported numeric range')
    }
    const value = convert(rawValue)
    if (typeof value === 'number' && !Number.isFinite(value))
      throw new Error('Invalid physical value')
    return { rawValue, value }
  }
}
