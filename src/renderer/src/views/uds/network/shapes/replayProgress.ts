import type { dia } from '@joint/core'

export class ReplayProgress {
  private playing = false

  constructor(private readonly card: dia.Element) {}

  get isPlaying() {
    return this.playing
  }

  setPlaying(playing: boolean) {
    this.playing = playing
    if (!playing) this.card.attr('progress/width', 0)
  }

  setProgress(percent: number) {
    // A queued progress event can arrive after the card has stopped.
    if (!this.playing) return
    const clamped = Math.max(0, Math.min(100, percent))
    this.card.attr('progress/width', ((this.card.size().width - 20) * clamped) / 100)
  }
}
