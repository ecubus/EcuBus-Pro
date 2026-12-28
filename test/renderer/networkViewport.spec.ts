import { afterEach, describe, expect, it, vi } from 'vitest'
import type { dia, g } from '@joint/core'
import { createViewport, stepZoom } from '../../src/renderer/src/views/uds/network/canvas/viewport'

function setup() {
  vi.stubGlobal('window', new EventTarget())
  const el = Object.assign(new EventTarget(), {
    closest: vi.fn(),
    classList: { toggle: vi.fn(), add: vi.fn(), remove: vi.fn() },
    setPointerCapture: vi.fn(),
    hasPointerCapture: () => true,
    releasePointerCapture: vi.fn()
  })
  const paper = {
    el,
    scale: () => ({ sx: 2 }),
    translate: vi.fn(() => ({ tx: 30, ty: -20 })),
    getComputedSize: () => ({ width: 800, height: 600 }),
    localToPaperRect: ({ x, y, width, height }: DOMRect) => ({
      x: x * 2 + 30,
      y: y * 2 - 20,
      width: width * 2,
      height: height * 2
    }),
    paperToLocalPoint: vi.fn(() => ({ x: 185, y: 160 })),
    scaleUniformAtPoint: vi.fn(),
    on: vi.fn(),
    off: vi.fn()
  }
  const onPanStart = vi.fn()
  const viewport = createViewport(paper as unknown as dia.Paper, vi.fn(), onPanStart)
  function pointer(type: string, x: number, y: number, button = 1) {
    el.dispatchEvent(
      Object.assign(new Event(type), {
        pointerId: 7,
        isPrimary: true,
        button,
        clientX: x,
        clientY: y
      })
    )
  }
  return { paper, viewport, pointer, onPanStart }
}

afterEach(() => vi.unstubAllGlobals())

describe('Network viewport', () => {
  it('bounds manual zoom and lets a fitted large graph zoom in gradually', () => {
    expect(stepZoom(4.9, 1.2)).toBe(5)
    expect(stepZoom(0.21, 0.8)).toBe(0.2)
    expect(stepZoom(0.1, 0.8)).toBe(0.1)
    expect(stepZoom(0.1, 1.2)).toBeCloseTo(0.12)
  })

  it('uses the local center after panning for zoom and reset', () => {
    const { paper, viewport } = setup()
    viewport.zoomCenter(1.2)
    expect(paper.paperToLocalPoint).toHaveBeenCalledWith(400, 300)
    expect(paper.scaleUniformAtPoint).toHaveBeenCalledWith(2.4, { x: 185, y: 160 })
    viewport.zoomCenter(1)
    expect(paper.scaleUniformAtPoint).toHaveBeenLastCalledWith(1, { x: 185, y: 160 })
  })

  it('leaves visible cards in place including those at the edge', () => {
    const { paper, viewport } = setup()
    viewport.reveal({ x: 285, y: 260, width: 100, height: 50 } as g.Rect)
    expect(paper.translate).not.toHaveBeenCalled()
  })

  it('centers a clipped card using the current scale and translation', () => {
    const { paper, viewport } = setup()
    viewport.reveal({ x: -20, y: 20, width: 100, height: 50 } as g.Rect)
    expect(paper.translate).toHaveBeenLastCalledWith(340, 210)
    expect(paper.scaleUniformAtPoint).not.toHaveBeenCalled()
  })

  it('moves a card clear of the toolbar but leaves cards beside it alone', () => {
    const { paper, viewport } = setup()
    Object.assign(paper.el, { getBoundingClientRect: () => ({ left: 220, top: 10 }) })
    const tools = {
      getBoundingClientRect: () => ({ left: 810, top: 560, right: 1010, bottom: 600 })
    } as HTMLElement
    const rect = { x: 10, y: 260, width: 100, height: 50 } as g.Rect
    viewport.reveal(rect, tools)
    expect(paper.translate).not.toHaveBeenCalled()
    rect.x = 280
    viewport.reveal(rect, tools)
    expect(paper.translate).toHaveBeenLastCalledWith(-260, -295)
  })

  it('activates once per pan, leaving ordinary card and context clicks alone', () => {
    const { paper, pointer, onPanStart } = setup()
    paper.el.closest.mockReturnValueOnce(paper.el)
    pointer('pointerdown', 10, 30, 0)
    pointer('pointerdown', 10, 30, 2)
    expect(onPanStart).not.toHaveBeenCalled()
    pointer('pointerdown', 10, 30, 0)
    pointer('pointermove', 30, 50)
    pointer('pointerup', 30, 50, 0)
    expect(onPanStart).toHaveBeenCalledTimes(1)
    pointer('pointerdown', 10, 30, 1)
    expect(onPanStart).toHaveBeenCalledTimes(2)
  })

  it('pans in screen pixels and stops on focus loss', () => {
    const { paper, pointer } = setup()
    pointer('pointerdown', 10, 30)
    pointer('pointermove', 60, 20)
    pointer('pointermove', 80, 40)
    expect(paper.translate).toHaveBeenLastCalledWith(100, -10)
    window.dispatchEvent(new Event('blur'))
    expect(paper.el.releasePointerCapture).toHaveBeenCalledWith(7)
    pointer('pointermove', 100, 50)
    expect(paper.translate).toHaveBeenLastCalledWith(100, -10)
  })

  it('leaves right clicks alone and removes listeners on disposal', () => {
    const { paper, pointer, viewport } = setup()
    pointer('pointerdown', 10, 30, 2)
    viewport.dispose()
    pointer('pointerdown', 10, 30)
    expect(paper.el.setPointerCapture).not.toHaveBeenCalled()
    expect(paper.off).toHaveBeenCalledWith('scale', expect.any(Function))
  })
})
