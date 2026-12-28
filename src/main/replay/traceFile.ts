import path from 'node:path'
import type { ReplayReader } from '.'
import type { ReplayFrame } from '../share/replay'
import {
  ASC_END,
  ASC_EOL,
  formatAscHeader,
  formatCanError,
  formatCanMessage,
  formatLinMessage
} from '../share/asc'
import { AscReader } from './ascReader'
import { BlfReader } from './blfReader'

/** Keep CAN and LIN channel numbers separate for the Trace DBC mapping dialog. */
export async function readTraceFile(filePath: string) {
  const ext = path.extname(filePath).toLowerCase()
  let reader: ReplayReader
  if (ext === '.blf') reader = new BlfReader(filePath, 0)
  else if (ext === '.asc') reader = new AscReader(filePath, 0)
  else throw new Error(`Unsupported file format: ${ext}`)

  const frames: ReplayFrame[] = []
  const can = new Set<number>()
  const lin = new Set<number>()
  try {
    reader.init()
    let frame
    while ((frame = await reader.readFrame())) {
      const channels = frame.bus === 'lin' ? lin : can
      channels.add(frame.channel)
      frames.push(frame)
    }
    return {
      frames,
      channels: [...can].sort((a, b) => a - b),
      linChannels: [...lin].sort((a, b) => a - b),
      measurementStartTimeMs: reader.measurementStartTimeMs ?? 0,
      skippedSymbolicFrames: reader.skippedSymbolicFrames ?? 0
    }
  } finally {
    reader.close()
  }
}

export type TraceFile = Awaited<ReturnType<typeof readTraceFile>>

/** Export the complete file, regardless of the currently visible page. */
export function exportTraceAsc(file: TraceFile): string {
  const start = file.measurementStartTimeMs > 0 ? file.measurementStartTimeMs : Date.now()
  const lines = [formatAscHeader(new Date(start))]
  for (const frame of file.frames) {
    const seconds = frame.ts / 1_000_000
    if (frame.bus === 'lin') {
      lines.push(
        frame.method === 'linBase'
          ? formatLinMessage(frame.message, frame.channel, seconds)
          : `${seconds.toFixed(6)} ${frame.body}`
      )
    } else if (frame.isError) {
      lines.push(formatCanError(frame.channel, seconds))
    } else {
      lines.push(formatCanMessage(frame, frame.channel, seconds))
    }
  }
  lines.push(ASC_END, '')
  return lines.join(ASC_EOL)
}
