import type { CanMessage } from './can'
import type { LinMsg } from './lin'

/** Log timestamps are in microseconds. CAN readers historically omit the bus field. */
export type ReplayCanFrame = CanMessage & {
  bus?: 'can'
  ts: number
  channel: number
  isError?: boolean
}

/** Preserve the text of LIN errors and events, including bus timing not available in LinMsg. */
export type ReplayLinFrame = { bus: 'lin'; ts: number; channel: number } & (
  | { method: 'linBase'; message: LinMsg }
  | { method: 'linError'; msg: string; message?: LinMsg; body: string }
  | { method: 'linEvent'; msg: 'busSleep' | 'busWakeUp'; body: string }
)

export type ReplayFrame = ReplayCanFrame | ReplayLinFrame
