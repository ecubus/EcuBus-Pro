import { describe, expect, it } from 'vitest'
import { createCard } from '../../src/renderer/src/views/uds/network/shapes/networkCard'
import { ReplayProgress } from '../../src/renderer/src/views/uds/network/shapes/replayProgress'

describe('Network replay card', () => {
  it('clears progress on stop and ignores queued progress until playback restarts', () => {
    const card = createCard(
      'trip',
      'Trip',
      0,
      0,
      { edit: true, panel: false, remove: true, play: true },
      { edit: 'Edit', panel: 'Panel', remove: 'Delete' }
    )
    const replay = new ReplayProgress(card)
    const width = () => card.attr('progress/width')
    replay.setPlaying(true)
    replay.setProgress(50)
    expect(width()).toBe(65)
    replay.setPlaying(false)
    expect(replay.isPlaying).toBe(false)
    expect(width()).toBe(0)
    replay.setProgress(75)
    expect(width()).toBe(0)
    replay.setPlaying(false)
    replay.setPlaying(true)
    expect(replay.isPlaying).toBe(true)
    expect(width()).toBe(0)
    replay.setProgress(10)
    expect(width()).toBe(13)
  })
})
