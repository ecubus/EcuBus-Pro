import * as PIXI from 'pixi.js-legacy'
import {
  TimeGraphComponent,
  TimeGraphElementPosition,
  TimeGraphParentComponent,
  TimeGraphStyledRect
} from './time-graph-component'
import { TimelineChart } from '../time-graph-model'
import { TimeGraphStateComponent, TimeGraphStateStyle } from './time-graph-state'
import { TimeGraphAnnotationComponent } from './time-graph-annotation'

export interface TimeGraphRowStyle {
  backgroundColor?: number
  backgroundOpacity?: number
  lineThickness?: number
  lineColor?: number
  lineOpacity?: number
}

export interface BatchedStateEntry {
  model: TimelineChart.TimeGraphState
  xStart: number
  xEnd: number
  style: TimeGraphStateStyle
}

export interface BatchedCpuLoadPoint {
  x: number
  loadPct: number
}

const MAX_BATCHED_LABELS_PER_ROW = 120
const MIN_WIDTH_FOR_BATCHED_LABEL = 24

export class TimeGraphRow
  extends TimeGraphComponent<TimelineChart.TimeGraphRowModel>
  implements TimeGraphParentComponent
{
  protected _providedModel:
    | {
        range: TimelineChart.TimeGraphRange
        resolution: number
        filterExpressionsMap?: { [key: number]: string[] }
      }
    | undefined
  protected _rowStateComponents: Map<string, TimeGraphStateComponent> = new Map()
  protected _rowAnnotationComponents: Map<string, TimeGraphAnnotationComponent> = new Map()

  private _batchedGraphics?: PIXI.Graphics
  private _selectionGraphics?: PIXI.Graphics
  private _batchedEntries: BatchedStateEntry[] = []
  private _batchedById: Map<string, BatchedStateEntry> = new Map()
  private _batchedLabels: Array<{ textObj: PIXI.BitmapText; x: number; width: number }> = []
  private _cpuLoadPoints: BatchedCpuLoadPoint[] = []
  private _selectedStateId?: string

  constructor(
    id: string,
    protected _options: TimeGraphStyledRect,
    protected _rowIndex: number,
    model?: TimelineChart.TimeGraphRowModel,
    protected _style: TimeGraphRowStyle = {
      lineOpacity: 0.5,
      lineThickness: 1,
      backgroundOpacity: 0
    }
  ) {
    super(id, undefined, model)
  }

  get rowIndex(): number {
    return this._rowIndex
  }

  render() {
    this.rect({
      color: this._style.backgroundColor,
      opacity: this._style.backgroundOpacity,
      height: this._options.height,
      width: this._options.width,
      position: this._options.position
    })
    this.hline({
      color: this._style.lineColor || 0xeeeeee,
      opacity: this._style.lineOpacity || 0.5,
      thickness: this._style.lineThickness || 1,
      width: this._options.width,
      position: {
        x: this._options.position.x,
        y: this._options.position.y + this._options.height / 2
      }
    })
  }

  private ensureBatchedLayers() {
    if (!this._batchedGraphics) {
      this._batchedGraphics = new PIXI.Graphics()
      this._displayObject.addChild(this._batchedGraphics)
    }
    if (!this._selectionGraphics) {
      this._selectionGraphics = new PIXI.Graphics()
      this._displayObject.addChild(this._selectionGraphics)
    }
  }

  private clearBatchedLabels() {
    for (const item of this._batchedLabels) {
      if (item.textObj.parent) {
        item.textObj.parent.removeChild(item.textObj)
      }
      item.textObj.destroy()
    }
    this._batchedLabels = []
  }

  /**
   * High-performance batched renderer: draws all states of this row into ONE shared
   * PIXI.Graphics object instead of creating hundreds/thousands of PIXI nodes.
   */
  setBatchedStates(
    entries: BatchedStateEntry[],
    scaleFactor: number,
    cpuLoadPoints?: BatchedCpuLoadPoint[]
  ) {
    this.ensureBatchedLayers()
    this.clearBatchedLabels()

    this._batchedEntries = entries
    this._batchedById.clear()
    this._cpuLoadPoints = cpuLoadPoints || []

    const g = this._batchedGraphics!
    g.clear()

    const rowY = this._options.position.y
    const rowH = this._options.height

    // Special CPU Load Curve rendering
    if (this._cpuLoadPoints.length >= 2) {
      const padTop = 3
      const padBottom = 2
      const plotH = Math.max(4, rowH - padTop - padBottom)
      const baseY = rowY + rowH - padBottom

      // 70% warning threshold reference line
      const warnY = baseY - plotH * 0.7
      g.lineStyle(1, 0xe6a23c, 0.35)
      g.moveTo(this._cpuLoadPoints[0].x, warnY)
      g.lineTo(this._cpuLoadPoints[this._cpuLoadPoints.length - 1].x, warnY)

      // Filled area under curve
      g.lineStyle(0)
      g.beginFill(0x409eff, 0.25)
      g.moveTo(this._cpuLoadPoints[0].x, baseY)
      for (let i = 0; i < this._cpuLoadPoints.length; i++) {
        const pt = this._cpuLoadPoints[i]
        const y = baseY - (Math.max(0, Math.min(100, pt.loadPct)) / 100) * plotH
        g.lineTo(pt.x, y)
      }
      g.lineTo(this._cpuLoadPoints[this._cpuLoadPoints.length - 1].x, baseY)
      g.closePath()
      g.endFill()

      // Top stroke curve (color shifts red when peaking > 85%)
      g.lineStyle(1.5, 0x409eff, 0.95)
      for (let i = 0; i < this._cpuLoadPoints.length; i++) {
        const pt = this._cpuLoadPoints[i]
        const y = baseY - (Math.max(0, Math.min(100, pt.loadPct)) / 100) * plotH
        if (i === 0) g.moveTo(pt.x, y)
        else g.lineTo(pt.x, y)
      }
      this.startPixiRender()
      return
    }

    let labelCount = 0

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]
      this._batchedById.set(entry.model.id, entry)

      const width = Math.max(1, entry.xEnd - entry.xStart)
      const isOverflow = !!entry.model.data?.isOverflow

      if (isOverflow) {
        const h = Math.max(4, rowH - 2)
        const y = rowY + 1
        g.lineStyle(1, 0xe53935, 0.9)
        g.beginFill(0xe53935, 0.28)
        g.drawRect(entry.xStart, y, Math.max(3, width), h)
        g.endFill()
        // Diagonal hazard stripes when wide enough
        if (width >= 6) {
          g.lineStyle(1, 0xe53935, 0.65)
          for (let sx = entry.xStart; sx < entry.xStart + width; sx += 8) {
            const x2 = Math.min(entry.xStart + width, sx + 6)
            g.moveTo(sx, y + h)
            g.lineTo(x2, y)
          }
        }
        continue
      }

      const style = entry.style
      const height = rowH === 0 ? 0 : Math.min(style.height || 14, rowH - 1)
      const y = rowY + (rowH - height) / 2
      const opacity =
        style.opacity !== undefined ? (style.opacity === 0 ? 0.001 : style.opacity) : 1

      g.lineStyle(style.borderWidth || 0, style.borderColor || 0x000000)
      g.beginFill(style.color || 0x000000, opacity)
      g.drawRect(entry.xStart, y, width, height)
      g.endFill()

      // Only create BitmapText labels for wide states to keep node count low
      if (
        entry.model.label &&
        width >= MIN_WIDTH_FOR_BATCHED_LABEL &&
        labelCount < MAX_BATCHED_LABELS_PER_ROW
      ) {
        const { fontName, fontStyle } =
          TimeGraphStateComponent.fontController.getFont(style.color || 0, height - 8) ||
          TimeGraphStateComponent.fontController.getDefaultFont()
        if (fontStyle) {
          const textHeight = Number(fontStyle.fontSize) - 4
          const estCharW = 6
          const maxChars = Math.max(1, Math.floor((width - 4) / estCharW))
          let txt = entry.model.label
          if (txt.length > maxChars) {
            txt = maxChars > 2 ? txt.slice(0, maxChars - 1) + '…' : ''
          }
          if (txt.length > 0) {
            const bm = new PIXI.BitmapText(txt, { fontName })
            bm.alpha = opacity
            bm.x = entry.xStart + 2
            bm.y = y + Math.max(0, (height - textHeight) / 2)
            bm.scale.x = 1 / scaleFactor
            this._displayObject.addChild(bm)
            this._batchedLabels.push({ textObj: bm, x: entry.xStart, width })
            labelCount++
          }
        }
      }
    }

    this.redrawSelectedOverlay()
    this.startPixiRender()
  }

  scaleBatchedLabels(scaleFactor: number) {
    for (let i = 0; i < this._batchedLabels.length; i++) {
      const item = this._batchedLabels[i]
      if (item.textObj && item.textObj.scale) {
        item.textObj.scale.x = 1 / scaleFactor
      }
    }
  }

  /**
   * O(log N) binary-search hit test on batched states at world X coordinate.
   * Prefers top-most overlapping children (e.g. RUNABLE / OVERFLOW) when multiple hit.
   */
  findStateAtWorldX(worldX: number): BatchedStateEntry | undefined {
    const arr = this._batchedEntries
    if (arr.length === 0) return undefined

    let lo = 0
    let hi = arr.length - 1
    let idx = -1
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1
      if (arr[mid].xStart <= worldX) {
        idx = mid
        lo = mid + 1
      } else {
        hi = mid - 1
      }
    }

    // Check local neighborhood around idx (handles overlapping RUNABLE / OVERFLOW entries)
    let best: BatchedStateEntry | undefined
    const scanStart = Math.max(0, idx - 6)
    const scanEnd = Math.min(arr.length - 1, idx + 4)
    for (let i = scanStart; i <= scanEnd; i++) {
      const e = arr[i]
      const hitEnd = Math.max(e.xStart + 2, e.xEnd)
      if (worldX >= e.xStart - 1 && worldX <= hitEnd) {
        // Later entries are drawn on top (RUNABLE / OVERFLOW), so prefer later match
        best = e
      }
    }
    return best
  }

  getBatchedEntries(): BatchedStateEntry[] {
    return this._batchedEntries
  }

  setSelectedStateId(id?: string) {
    this._selectedStateId = id
    this.redrawSelectedOverlay()
    this.startPixiRender()
  }

  private redrawSelectedOverlay() {
    if (!this._selectionGraphics) return
    this._selectionGraphics.clear()
    if (!this._selectedStateId) return
    const entry = this._batchedById.get(this._selectedStateId)
    if (!entry) return

    const rowY = this._options.position.y
    const rowH = this._options.height
    const width = Math.max(2, entry.xEnd - entry.xStart)
    const height = rowH === 0 ? 0 : Math.min(entry.style.height || 14, rowH - 1)
    const y = rowY + (rowH - height) / 2

    this._selectionGraphics.lineStyle(1.5, 0x000000, 0.95)
    this._selectionGraphics.drawRect(entry.xStart, y, width, height)
  }

  getBatchedStateHandle(
    id: string
  ): { id: string; model: TimelineChart.TimeGraphState; row: TimeGraphRow } | undefined {
    const entry = this._batchedById.get(id)
    if (!entry) return undefined
    return { id: entry.model.id, model: entry.model, row: this }
  }

  get position(): TimeGraphElementPosition {
    return this._options.position
  }

  get height(): number {
    return this._options.height
  }

  addChild(child: TimeGraphComponent<any>): void {
    this._displayObject.addChild(child.displayObject)
    child.update()
  }

  removeChild(child: TimeGraphComponent<any>): void {
    this._displayObject.removeChild(child.displayObject)
    child.destroy()
  }

  addState(stateComponent: TimeGraphStateComponent) {
    this._rowStateComponents.set(stateComponent.id, stateComponent)
    this.addChild(stateComponent)
  }

  removeState(stateComponent: TimeGraphStateComponent) {
    this._rowStateComponents.delete(stateComponent.id)
    this.removeChild(stateComponent)
  }

  getStateById(id: string) {
    return this._rowStateComponents.get(id)
  }

  addAnnotation(annotationComponent: TimeGraphAnnotationComponent) {
    this._rowAnnotationComponents.set(annotationComponent.id, annotationComponent)
    this.addChild(annotationComponent)
  }

  removeAnnotation(annotationComponent: TimeGraphAnnotationComponent) {
    this._rowAnnotationComponents.delete(annotationComponent.id)
    this.removeChild(annotationComponent)
  }

  getAnnotationById(id: string) {
    return this._rowAnnotationComponents.get(id)
  }

  get style() {
    return this._style
  }

  set style(style: TimeGraphRowStyle) {
    if (style.backgroundColor !== undefined) {
      this._options.color = style.backgroundColor
      this._style.backgroundColor = style.backgroundColor
    }
    if (style.backgroundOpacity !== undefined) {
      this._options.opacity = style.backgroundOpacity
      this._style.backgroundOpacity = style.backgroundOpacity
    }
    if (style.lineColor) {
      this._style.lineColor = style.lineColor
    }
    if (style.lineOpacity) {
      this._style.lineOpacity = style.lineOpacity
    }
    if (style.lineThickness) {
      this._style.lineThickness = style.lineThickness
    }
    this.update()
  }

  get providedModel() {
    return this._providedModel
  }

  set providedModel(
    providedModel:
      | {
          range: TimelineChart.TimeGraphRange
          resolution: number
          filterExpressionsMap?: { [key: number]: string[] }
        }
      | undefined
  ) {
    this._providedModel = providedModel
  }

  destroy() {
    this.clearBatchedLabels()
    this._batchedEntries = []
    this._batchedById.clear()
    super.destroy()
  }
}
