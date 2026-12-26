import { dia } from '@joint/core'
import { describe, expect, it, vi } from 'vitest'
import { Replay } from '../../src/renderer/src/views/uds/network/udsView'

vi.mock('../../src/renderer/src/views/uds/network/nodeConfig.vue', () => ({}))
vi.mock('../../src/renderer/src/views/uds/network/logConfig.vue', () => ({}))
vi.mock('../../src/renderer/src/views/uds/network/replayConfig.vue', () => ({}))
vi.mock('@r/stores/data', () => ({}))
vi.mock('@r/stores/project', () => ({}))

describe('Network replay card', () => {
  it('clears progress on stop and ignores queued progress until playback restarts', () => {
    const paper = { findViewByModel: () => undefined } as unknown as dia.Paper
    const replay = new Replay(
      paper,
      new dia.Graph(),
      'trip',
      { id: 'trip', name: 'Trip', filePath: 'trip.asc', format: 'asc', channel: [] },
      0,
      0
    )
    const width = () => replay.rect.attr('progress/width')
    try {
      replay.setPlaying(true)
      replay.setProgress(50)
      expect(width()).toBe(65)
      replay.setPlaying(false)
      expect(width()).toBe(0)
      replay.setProgress(75)
      expect(width()).toBe(0)
      replay.setPlaying(false)
      replay.setPlaying(true)
      expect(width()).toBe(0)
      replay.setProgress(10)
      expect(width()).toBe(13)
    } finally {
      replay.destroy()
    }
  })
})
