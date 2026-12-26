import type { dia, g } from '@joint/core'
import { ref } from 'vue'

export const MIN_ZOOM = 0.2
export const MAX_ZOOM = 5

export function stepZoom(current: number, factor: number) {
  // Fit can go below the manual minimum. Allow a gradual return from large diagrams.
  const min = Math.min(current, MIN_ZOOM)
  return Math.min(MAX_ZOOM, Math.max(min, current * factor))
}

export function createViewport(paper: dia.Paper, dismissMenu: () => void, onPanStart: () => void) {
  const zoom = ref(paper.scale().sx)
  const el = paper.el
  const controller = new AbortController()
  const { signal } = controller
  let space = false
  let inside = false
  let drag: { id: number; x: number; y: number; tx: number; ty: number } | undefined

  function onScale(scale: number) {
    zoom.value = scale
  }
  paper.on('scale', onScale)

  function zoomCenter(factor: number) {
    const { width, height } = paper.getComputedSize()
    const anchor = paper.paperToLocalPoint(width / 2, height / 2)
    paper.scaleUniformAtPoint(factor === 1 ? 1 : stepZoom(zoom.value, factor), anchor)
  }

  function reveal(bounds: g.Rect, toolbar?: HTMLElement) {
    const { width, height } = paper.getComputedSize()
    const box = paper.localToPaperRect(bounds)
    const right = box.x + box.width
    const bottom = box.y + box.height
    const origin = toolbar && el.getBoundingClientRect()
    const tools = toolbar?.getBoundingClientRect()
    const covered =
      tools &&
      origin &&
      right > tools.left - origin.left &&
      bottom > tools.top - origin.top &&
      box.x < tools.right - origin.left &&
      box.y < tools.bottom - origin.top
    if (!covered && box.x >= 0 && box.y >= 0 && right <= width && bottom <= height) return
    const { tx, ty } = paper.translate()
    const usableHeight = tools && origin ? Math.max(0, tools.top - origin.top) : height
    paper.translate(
      tx + (width - box.width) / 2 - box.x,
      ty + (usableHeight - box.height) / 2 - box.y
    )
  }

  function fit() {
    const { width, height } = paper.getComputedSize()
    if (width <= 32 || height <= 72) return
    if (!paper.model.getCells().length) {
      paper.scale(1)
      paper.translate(0, 0)
      return
    }
    paper.transformToFitContent({
      horizontalAlign: 'middle',
      verticalAlign: 'middle',
      padding: { top: 16, left: 16, right: 16, bottom: 56 },
      maxScale: 1
    })
  }

  el.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault()
      if (drag || !event.deltaY) return
      dismissMenu()
      const delta = event.deltaMode === 0 ? event.deltaY : Math.sign(event.deltaY) * 100
      const factor = Math.pow(1.1, -Math.max(-3, Math.min(3, delta / 100)))
      const anchor = paper.clientToLocalPoint(event.clientX, event.clientY)
      paper.scaleUniformAtPoint(stepZoom(zoom.value, factor), anchor)
    },
    { passive: false, signal }
  )

  function setSpace(value: boolean) {
    space = value
    el.classList.toggle('pan-ready', value)
  }

  el.addEventListener(
    'pointerenter',
    () => {
      inside = true
    },
    { signal }
  )
  el.addEventListener(
    'pointerleave',
    () => {
      inside = false
    },
    { signal }
  )
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.code !== 'Space' || event.ctrlKey || event.altKey || event.metaKey) return
      if (
        event.target instanceof HTMLElement &&
        (event.target.isContentEditable ||
          event.target.closest('input,textarea,select,button,[role="textbox"]'))
      )
        return
      if (!inside || event.defaultPrevented) return
      event.preventDefault()
      setSpace(true)
    },
    { signal }
  )
  window.addEventListener(
    'keyup',
    (event) => {
      if (event.code === 'Space') setSpace(false)
    },
    { signal }
  )

  function endDrag() {
    if (!drag) return
    const { id } = drag
    drag = undefined
    el.classList.remove('is-panning')
    if (el.hasPointerCapture(id)) el.releasePointerCapture(id)
  }

  // Capture before JointJS starts moving a cell. Leave ordinary node/tool clicks to JointJS.
  el.addEventListener(
    'pointerdown',
    (event) => {
      if (drag || !event.isPrimary || (event.button !== 0 && event.button !== 1)) return
      const target = event.target as Element
      if (event.button === 0 && !space && target.closest('[model-id],.joint-tools,.joint-tool'))
        return
      event.preventDefault()
      event.stopPropagation()
      dismissMenu()
      onPanStart()
      el.setPointerCapture(event.pointerId)
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, ...paper.translate() }
      el.classList.add('is-panning')
    },
    { capture: true, signal }
  )
  el.addEventListener(
    'pointermove',
    (event) => {
      if (drag?.id !== event.pointerId) return
      paper.translate(drag.tx + event.clientX - drag.x, drag.ty + event.clientY - drag.y)
    },
    { signal }
  )
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    el.addEventListener(
      name,
      (event) => {
        if (event.pointerId === drag?.id) endDrag()
      },
      { signal }
    )
  }

  function cancel() {
    endDrag()
    setSpace(false)
  }
  window.addEventListener('blur', cancel, { signal })

  function dispose() {
    cancel()
    controller.abort()
    paper.off('scale', onScale)
  }
  return { zoom, zoomCenter, fit, reveal, dispose }
}
