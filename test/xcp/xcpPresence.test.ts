import { afterEach, describe, expect, it } from 'vitest'
import {
  listXcpWorkerPresence,
  noteXcpWorkerClose,
  noteXcpWorkerOpen,
  onXcpWorkerPresence,
  resetXcpWorkerPresence
} from 'src/main/xcp/presence'

describe('XCP worker presence', () => {
  const unsubs: Array<() => void> = []

  afterEach(() => {
    while (unsubs.length) unsubs.pop()?.()
    resetXcpWorkerPresence()
  })

  it('tracks saved connections a worker opens and closes', () => {
    const seen: string[][] = []
    unsubs.push(
      onXcpWorkerPresence((rows) => {
        seen.push(rows.filter((row) => row.open).map((row) => row.id))
      })
    )
    noteXcpWorkerOpen('inline', 'temp')
    noteXcpWorkerOpen('can-sim', 'can-sim')
    noteXcpWorkerOpen('can-sim', 'can-sim')
    expect(listXcpWorkerPresence()).toEqual([{ id: 'can-sim', name: 'can-sim', open: true }])
    noteXcpWorkerClose('can-sim')
    expect(listXcpWorkerPresence()[0].open).toBe(true)
    noteXcpWorkerClose('can-sim')
    expect(listXcpWorkerPresence()).toEqual([])
    expect(seen).toEqual([['can-sim'], ['can-sim'], ['can-sim'], []])
  })

  it('supports multiple listeners and unsubscribing individually', () => {
    const seenA: number[] = []
    const seenB: number[] = []
    const unsubA = onXcpWorkerPresence((rows) => seenA.push(rows.length))
    const unsubB = onXcpWorkerPresence((rows) => seenB.push(rows.length))
    unsubs.push(unsubA, unsubB)

    noteXcpWorkerOpen('ecu', 'ecu')
    unsubA()
    noteXcpWorkerClose('ecu')

    expect(seenA).toEqual([1])
    expect(seenB).toEqual([1, 0])
  })

  it('clears every handle when the project stops', () => {
    noteXcpWorkerOpen('ecu', 'ecu')
    resetXcpWorkerPresence()
    expect(listXcpWorkerPresence()).toEqual([])
  })
})
