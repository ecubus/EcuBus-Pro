/**
 * Shared XCP-on-Ethernet framing and bounded queue helpers.
 *
 * @module xcpEth
 * @category XCP
 */

/** Maximum buffered bytes for an XCP-on-Ethernet TCP stream (1 MiB). */
export const MAX_ETH_RX_BUFFER = 1024 * 1024

/** Maximum queued asynchronous indications (DAQ, EV, SERV) before dropping oldest. */
export const MAX_INDICATION_QUEUE = 16384

export const EMPTY_BUFFER = Buffer.alloc(0)

/**
 * FIFO queue with a fixed upper bound. When full, the oldest entry is dropped.
 */
export class BoundedQueue<T> {
  private items: (T | undefined)[] = []
  private head = 0

  constructor(private readonly maxSize = MAX_INDICATION_QUEUE) {}

  get length(): number {
    return this.items.length - this.head
  }

  push(item: T): void {
    this.items.push(item)
    if (this.length > this.maxSize) {
      this.items[this.head] = undefined
      this.head++
    }
    this.maybeCompact()
  }

  shift(): T | undefined {
    if (this.head >= this.items.length) return undefined
    const item = this.items[this.head]
    this.items[this.head] = undefined
    this.head++
    this.maybeCompact()
    return item
  }

  clear(): void {
    this.items = []
    this.head = 0
  }

  private maybeCompact(): void {
    if (this.head >= this.items.length) {
      this.items = []
      this.head = 0
    } else if (this.head >= 1024 && this.head * 2 >= this.items.length) {
      this.items = this.items.slice(this.head)
      this.head = 0
    }
  }
}

function isAllZero(buf: Buffer, start: number, end: number): boolean {
  for (let p = start; p < end; p++) {
    if (buf[p] !== 0) return false
  }
  return true
}

/**
 * Build one XCP-on-Ethernet packet: 4-byte transport header (LE length, LE counter)
 * followed by the raw XCP payload.
 * @category XCP
 */
export function encodeEthPacket(counter: number, payload: Buffer): Buffer {
  if (payload.length > 0xffff) {
    throw new RangeError(
      `XCP Ethernet packet payload length ${payload.length} exceeds maximum 65535 bytes`
    )
  }
  const frame = Buffer.alloc(4 + payload.length)
  frame.writeUInt16LE(payload.length, 0)
  frame.writeUInt16LE(counter & 0xffff, 2)
  payload.copy(frame, 4)
  return frame
}

/**
 * Split one XCP-on-Ethernet UDP datagram into XCP packets.
 * Zero bytes up to the next 4-byte boundary are skipped as alignment padding;
 * an aligned zero length marks the end of the datagram.
 * @category XCP
 */
export function decodeEthDatagram(datagram: Buffer): Buffer[] {
  const packets: Buffer[] = []
  let i = 0
  while (i + 4 <= datagram.length) {
    const len = datagram.readUInt16LE(i)
    if (len === 0) {
      if ((i & 3) !== 0) {
        const aligned = (i + 3) & ~3
        if (isAllZero(datagram, i, aligned)) {
          i = aligned
          continue
        }
      }
      break
    }
    if (len > datagram.length - i - 4) break
    packets.push(Buffer.from(datagram.subarray(i + 4, i + 4 + len)))
    i += 4 + len
  }
  return packets
}

/**
 * Pull every complete XCP-on-Ethernet frame out of a TCP stream buffer.
 * `offset` is how far the caller may discard. A short tail stays buffered.
 * Zero padding up to the next 4-byte boundary is skipped; any other zero-length
 * header returns `error` so the caller can close/discard the stream without wedging.
 * @category XCP
 */
export function takeEthFrames(buffer: Buffer): {
  frames: Buffer[]
  offset: number
  error?: string
} {
  const frames: Buffer[] = []
  let i = 0
  while (i + 4 <= buffer.length) {
    const len = buffer.readUInt16LE(i)
    if (len === 0) {
      if ((i & 3) !== 0) {
        const aligned = (i + 3) & ~3
        if (isAllZero(buffer, i, aligned)) {
          i = aligned
          continue
        }
      }
      return {
        frames,
        offset: i,
        error: 'XCP Ethernet protocol error: zero-length frame'
      }
    }
    if (i + 4 + len > buffer.length) break
    frames.push(Buffer.from(buffer.subarray(i + 4, i + 4 + len)))
    i += 4 + len
  }
  return { frames, offset: i }
}

/**
 * Await a readiness promise with a bounded timeout.
 */
export async function awaitReadyWithTimeout(
  ready: Promise<void>,
  timeoutMs: number,
  onTimeout: () => Error
): Promise<void> {
  if (timeoutMs <= 0) {
    throw onTimeout()
  }
  let timer: NodeJS.Timeout | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => {
        reject(onTimeout())
      }, timeoutMs)
      ready.then(resolve, reject)
    })
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
