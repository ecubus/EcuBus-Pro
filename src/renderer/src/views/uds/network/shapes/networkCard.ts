import i18next from 'i18next'
import * as joint from '@joint/core'
import type { CardInfo } from './cardInfo'

const symbols: Record<CardInfo['kind'], string> = {
  device: 'M5 5h14v14H5z M9 9h6v6H9z M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3M19 9h3m-3 6h3',
  interactive: 'M3 7h18l-4-4m4 14H3l4 4',
  node: 'm7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
  test: 'M9 3h6m-5 0v7l-6 9q-1 2 2 2h12q3 0 2-2l-6-9V3M8 14h8',
  log: 'M5 3h9l5 5v13H5z M14 3v6h5M9 13h6m-6 4h4',
  replay: 'M3 10a9 9 0 1 1 2 8M3 4v6h6m2-2 5 4-5 4z',
  xcp: 'M2 12h5l3-9 4 18 3-9h5'
}

const actions = {
  edit: 'M13 6l5 5M4 20l5-1L21 7l-5-5L4 14z',
  panel: 'M3 4h18v16H3zM3 10h18M10 10v10',
  remove: 'M3 6h18m-13 0V3h8v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  play: 'M6 3v18l15-9z'
}

export function playbackIcon(playing: boolean) {
  return playing ? 'M5 5h14v14H5z' : actions.play
}

export type CardAction = keyof typeof actions
export type CardButtons = Record<Exclude<CardAction, 'play'>, boolean> & { play?: boolean }

const stroke = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  pointerEvents: 'none'
}

function row(y: number, fontSize: number, width = 130) {
  return {
    x: 10,
    y,
    fontSize,
    textAnchor: 'start',
    textVerticalAnchor: 'middle',
    fill: 'var(--el-text-color-regular)',
    pointerEvents: 'none',
    textWrap: { width, maxLineCount: 1, ellipsis: true }
  }
}

export function createCard(
  id: string,
  name: string,
  x: number,
  y: number,
  buttons: CardButtons,
  titles: Record<Exclude<CardAction, 'play'>, string>
) {
  const controls = (Object.keys(actions) as (keyof typeof actions)[]).filter((key) => buttons[key])
  return new joint.dia.Element<joint.dia.Element.Attributes>({
    type: 'link.region',
    id,
    position: { x, y },
    size: { width: 150, height: 100 },
    markup: [
      { tagName: 'rect', selector: 'body' },
      { tagName: 'path', selector: 'icon' },
      { tagName: 'text', selector: 'heading' },
      { tagName: 'line', selector: 'divider' },
      { tagName: 'text', selector: 'label' },
      { tagName: 'text', selector: 'detail' },
      { tagName: 'text', selector: 'summary' },
      { tagName: 'text', selector: 'status' },
      { tagName: 'rect', selector: 'track' },
      { tagName: 'rect', selector: 'progress' },
      {
        tagName: 'g',
        selector: 'toggle',
        attributes: { event: 'network:toggle', role: 'switch', transform: 'translate(106 2)' },
        children: [
          { tagName: 'rect', attributes: { width: 38, height: 24, fill: 'transparent' } },
          {
            tagName: 'rect',
            selector: 'toggleTrack',
            attributes: { x: 4, y: 4, width: 30, height: 16, rx: 8, 'pointer-events': 'none' }
          },
          {
            tagName: 'circle',
            selector: 'toggleThumb',
            attributes: { cy: 12, r: 6, fill: 'white', 'pointer-events': 'none' }
          }
        ]
      },
      ...controls.map((key, index) => ({
        tagName: 'g',
        className: 'network-action',
        attributes: {
          event: 'network:' + key,
          transform: 'translate(' + (6 + index * 24) + ',70)'
        },
        children: [
          { tagName: 'rect', selector: key, attributes: { width: 24, height: 24, rx: 4 } },
          {
            tagName: 'path',
            selector: key + 'Icon',
            attributes: {
              d: actions[key],
              transform: 'translate(5 5) scale(.583)',
              fill: 'none',
              stroke: 'currentColor',
              'stroke-width': 2,
              'stroke-linejoin': 'round',
              'stroke-linecap': 'round',
              'pointer-events': 'none'
            }
          }
        ]
      }))
    ],
    attrs: {
      root: { 'data-card': 'network' },
      body: {
        width: 'calc(w)',
        height: 'calc(h)',
        rx: 8,
        fill: 'var(--el-bg-color)',
        stroke: 'var(--el-border-color-darker)'
      },
      icon: { ...stroke, transform: 'translate(10 6) scale(.667)' },
      heading: { ...row(14, 12, 82), x: 32, fill: 'var(--el-text-color-primary)', fontWeight: 600 },
      divider: { x1: 10, x2: 140, y1: 28, y2: 28, stroke: 'var(--el-border-color-lighter)' },
      label: { ...row(44, 14), text: name, fontWeight: 600, fill: 'var(--el-text-color-primary)' },
      detail: row(64, 12),
      summary: {
        ...row(82, 12, 130 - controls.length * 24),
        x: 140,
        textAnchor: 'end',
        fontFamily: 'Consolas, monospace'
      },
      status: { ...row(14, 10, 48), x: 141, textAnchor: 'end', fontWeight: 600 },
      toggle: { display: 'none' },
      track: {
        x: 10,
        y: 94,
        width: 130,
        height: 3,
        rx: 1.5,
        fill: 'var(--el-fill-color-darker)',
        display: 'none'
      },
      progress: { x: 10, y: 94, width: 0, height: 3, rx: 1.5, fill: 'var(--el-color-primary)' },
      ...Object.fromEntries(
        controls.map((key) => [
          key,
          { title: key === 'play' ? i18next.t('uds.network.card.play') : titles[key] }
        ])
      )
    }
  })
}

export function cardAttrs(info: CardInfo, active: string, name: string) {
  const canToggle = info.kind === 'node' || info.kind === 'log' || info.kind === 'replay'
  const toggleLabel = i18next.t(
    info.locked
      ? 'uds.network.card.locked'
      : info.disabled
        ? 'uds.network.card.enable'
        : 'uds.network.card.disable'
  )
  const replay = info.kind === 'replay'
  const status = info.disabled ? 'OFF' : active || (info.issue ? '!' : '')
  const tone = info.disabled ? 'disabled' : active ? 'active' : info.issue ? 'issue' : 'idle'
  return {
    root: {
      'data-kind': info.kind,
      'data-state': tone,
      title: [name, info.detail, info.summary, active && !info.disabled ? active : '', info.issue]
        .filter(Boolean)
        .join('\n')
    },
    icon: { d: symbols[info.kind] },
    heading: { text: info.heading },
    detail: {
      text:
        info.kind === 'node' ? [info.detail, info.summary].filter(Boolean).join(' · ') : info.detail
    },
    summary: { text: info.kind === 'node' ? '' : info.summary },
    toggle: {
      display: canToggle ? 'inline' : 'none',
      tabindex: canToggle && !info.locked ? 0 : -1,
      'aria-label': name + ' · ' + toggleLabel,
      'aria-checked': String(!info.disabled),
      'aria-disabled': String(!!info.locked),
      title: toggleLabel
    },
    toggleTrack: {
      fill: info.disabled ? 'var(--el-text-color-secondary)' : 'var(--el-color-primary)'
    },
    toggleThumb: { cx: info.disabled ? 12 : 26 },
    status: {
      text: replay && active && !info.disabled ? '\u25cf' : status,
      x: canToggle ? 102 : 140
    },
    track: { display: replay ? 'inline' : 'none' }
  }
}
