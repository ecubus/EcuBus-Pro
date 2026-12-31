import {
  createCard,
  cardAttrs,
  playbackIcon,
  type CardAction,
  type CardButtons
} from './shapes/networkCard'
import type { CardInfo } from './shapes/cardInfo'
import { ReplayProgress } from './shapes/replayProgress'
import * as joint from '@joint/core'
import { EventEmitter } from 'events'
import { ElMessage, ElMessageBox } from 'element-plus'
import { ignoreDialogDismissal } from './dialog'
import { UdsDevice } from 'nodeCan/uds'
import { Layout } from '../layout'
import { useDataStore } from '@r/stores/data'
import { ipcErrorMessage } from '@r/util/ipcError'
import nodeConfig from './nodeConfig.vue'
import { h, ref } from 'vue'
import { useProjectStore } from '@r/stores/project'
import { cloneDeep, isEqual } from 'lodash'
import { Inter, LogItem, NodeItem, ReplayItem } from 'src/preload/data'
import {
  freePosition,
  groupByDevice,
  positionsForCards,
  validPosition,
  type NetworkLayout,
  type Point
} from './canvas/layout'
import { connection, createRoutingScheduler, highlightPaths, routeBuses } from './canvas/routing'
import logConfig from './logConfig.vue'
import replayConfig from './replayConfig.vue'
import i18next from 'i18next'
import { useGlobalStart } from '@r/stores/runtime'

// Global map to store all ceil instances for cross-component access
export const ceilInstanceMap = new Map<string, udsCeil>()

// Get ceil instance by ID
export function getCeilInstance(id: string): udsCeil | undefined {
  return ceilInstanceMap.get(id)
}

// Get ceil instance by ID with type casting
export function getCeilInstanceAs<T extends udsCeil>(id: string): T | undefined {
  return ceilInstanceMap.get(id) as T | undefined
}

export interface udsBase {
  name: string
  type: string
  id: string
}

export class udsCeil {
  graph: joint.dia.Graph
  rect: joint.dia.Element
  events: EventEmitter = new EventEmitter()

  data: udsBase
  private info?: CardInfo
  private active = ''

  constructor(
    paper: joint.dia.Paper,
    graph: joint.dia.Graph,
    e: udsBase,
    x: number,
    y: number,
    button: CardButtons
  ) {
    this.graph = graph

    this.data = e
    this.rect = createCard(e.id, e.name, x, y, button, {
      edit: i18next.t('uds.network.contextMenu.edit'),
      panel: i18next.t('uds.network.card.panel'),
      remove: i18next.t('uds.network.contextMenu.delete')
    })
    this.graph.addCell(this.rect)
    const view = this.rect.findView(paper)
    for (const action of ['edit', 'panel', 'play'] as CardAction[]) {
      view?.on('network:' + action, (event: joint.dia.Event) => {
        event.stopPropagation()
        if (event.button !== undefined && event.button !== 0) return
        this.events.emit(action, this)
      })
    }
    // Register this instance in the global map
    ceilInstanceMap.set(e.id, this)
  }

  setInfo(info: CardInfo) {
    if (isEqual(this.info, info)) return
    this.info = info
    this.renderCard()
  }

  setActive(value: string) {
    if (this.active === value) return
    this.active = value
    this.renderCard()
  }

  private renderCard() {
    if (this.info) this.rect.attr(cardAttrs(this.info, this.active, this.data.name))
  }

  getId() {
    return this.data.id
  }
  on(
    event: 'edit' | 'add' | 'remove' | 'panel' | 'play' | 'dblclick' | 'contextmenu',
    cb: (ceil: udsCeil) => void
  ) {
    this.events.on(event, cb)
  }
  changeName(name: string) {
    if (this.data.name === name) return
    this.data.name = name
    this.rect.attr('label/text', name)
    this.renderCard()
  }
  destroy() {
    // Remove from global map
    ceilInstanceMap.delete(this.data.id)
    this.rect.remove()
    this.events.removeAllListeners()
  }
}

export class udsHardware extends udsCeil {
  vendor = ''
  constructor(
    paper: joint.dia.Paper,
    graph: joint.dia.Graph,
    id: string,
    device: UdsDevice,
    x = 100,
    y = 100
  ) {
    let name = i18next.t('uds.network.udsView.defaultDeviceName')
    let type = 'device'
    if (device.type == 'can' && device.canDevice) {
      name = device.canDevice.name
    } else if (device.type == 'eth' && device.ethDevice) {
      name = device.ethDevice.name
    } else if (device.type == 'lin' && device.linDevice) {
      name = device.linDevice.name
    } else if (device.type == 'someip' && device.someipDevice) {
      name = device.someipDevice.name
      type = 'soa'
    } else if (device.type == 'pwm' && device.pwmDevice) {
      name = device.pwmDevice.name
    } else if (device.type == 'serial' && device.serialDevice) {
      name = device.serialDevice.name
    }

    super(
      paper,
      graph,
      {
        name: name,
        type: type,
        id: id
      },
      x,
      y,
      {
        panel: false,
        edit: true,
        remove: false
      }
    )
  }
}
export class IG extends udsCeil {
  vendor = ''
  constructor(
    paper: joint.dia.Paper,
    graph: joint.dia.Graph,
    id: string,
    ig: Inter,
    x: number,
    y: number
  ) {
    super(
      paper,
      graph,
      {
        name: ig.name,
        type: 'interactive',
        id: id
      },
      x,
      y,
      {
        panel: false,
        edit: true,
        remove: true
      }
    )
  }
}

export class Log extends udsCeil {
  constructor(
    paper: joint.dia.Paper,
    graph: joint.dia.Graph,
    id: string,
    data: LogItem,
    x: number,
    y: number
  ) {
    super(
      paper,
      graph,
      {
        name: data.name,
        type: 'log',
        id: id
      },
      x,
      y,
      {
        panel: false,
        edit: true,
        remove: true
      }
    )
  }
}

export class Replay extends udsCeil {
  private readonly progress = new ReplayProgress(this.rect)

  constructor(
    paper: joint.dia.Paper,
    graph: joint.dia.Graph,
    id: string,
    data: ReplayItem,
    x: number,
    y: number
  ) {
    super(
      paper,
      graph,
      {
        name: data.name,
        type: 'replay',
        id: id
      },
      x,
      y,
      {
        panel: false,
        edit: true,
        remove: true,
        play: true
      }
    )
    this.setPlaying(false)
  }

  setPlaying(playing: boolean) {
    this.progress.setPlaying(playing)
    this.setActive(playing ? i18next.t('uds.network.card.playing') : '')
    this.rect.attr({
      play: {
        title: i18next.t(playing ? 'uds.network.card.stop' : 'uds.network.card.play')
      },
      playIcon: { d: playbackIcon(playing) }
    })
  }

  getIsPlaying() {
    return this.progress.isPlaying
  }

  setProgress(percent: number) {
    this.progress.setProgress(percent)
  }
}

export class Node extends udsCeil {
  vendor = ''
  constructor(
    paper: joint.dia.Paper,
    graph: joint.dia.Graph,
    id: string,
    ig: NodeItem,
    x: number,
    y: number
  ) {
    super(
      paper,
      graph,
      {
        name: ig.name,
        type: 'node',
        id: id
      },
      x,
      y,
      {
        panel: ig.isTest ? false : true,
        edit: true,
        remove: ig.isTest ? false : true
      }
    )
  }
}

export class XcpNode extends udsCeil {
  constructor(
    paper: joint.dia.Paper,
    graph: joint.dia.Graph,
    id: string,
    name: string,
    x: number,
    y: number
  ) {
    super(
      paper,
      graph,
      {
        name,
        type: 'xcp',
        id
      },
      x,
      y,
      {
        panel: false,
        edit: true,
        remove: true
      }
    )
  }

  setOpen(open: boolean) {
    this.setActive(open ? i18next.t('uds.xcp.open') : '')
  }
}

export interface udsVEcu {
  name: string
  type: string
  joined: string[]
}

export interface udsLoger {
  name: string
  toConsole: boolean
  toFile: boolean
  filePath?: string
  joined: string[]
}
export class UDSView {
  graph: joint.dia.Graph
  paper?: joint.dia.Paper
  ceilMap: Map<string, udsCeil> = new Map()
  private readonly selectedId = ref<string>()

  get selectedElement() {
    return this.selectedId.value
  }

  set selectedElement(id: string | undefined) {
    if (id === this.selectedId.value) return
    if (this.selectedId.value)
      this.ceilMap.get(this.selectedId.value)?.rect.attr('root/data-selected', 'false')
    this.selectedId.value = id
    highlightPaths(this.graph, id)
    if (id) this.ceilMap.get(id)?.rect.attr('root/data-selected', 'true')
  }

  private grouped = false
  private readonly scheduleRouting: () => void
  private saved?: NetworkLayout

  constructor(
    graph: joint.dia.Graph,
    private layout: Layout
  ) {
    this.graph = graph
    graph.on('add', (cell: joint.dia.Cell) => {
      if (cell.isElement()) {
        const saved = this.saved?.positions?.[String(cell.id)]
        if (validPosition(saved)) {
          cell.position(saved.x, saved.y)
        } else {
          const occupied: Point[] = graph
            .getElements()
            .filter((c) => c !== cell)
            .map((c) => c.position())
          // Reserve positions of cards not yet added when loading a saved layout.
          if (this.saved) occupied.push(...Object.values(this.saved.positions))
          const start = cell.position()
          const point = freePosition(start, occupied, start.x >= 0)
          cell.position(point.x, point.y)
        }
      }
    })
    graph.on('remove', (cell: joint.dia.Cell) => {
      if (cell.isElement()) {
        const id = String(cell.id)
        if (id === this.selectedId.value) this.selectedElement = undefined
        this.ceilMap.delete(id)
        ceilInstanceMap.delete(id)
      }
    })
    this.scheduleRouting = createRoutingScheduler(graph, (changed) => {
      if (!this.paper) return
      routeBuses(this.graph, this.grouped, this.paper, changed)
      highlightPaths(this.graph, this.selectedId.value)
    })
  }

  snapshot(): NetworkLayout {
    return {
      grouped: this.grouped,
      positions: Object.fromEntries(
        this.graph.getElements().map((card) => {
          const { x, y } = card.position()
          return [card.id, { x, y }]
        })
      )
    }
  }

  applyLayout(layout: NetworkLayout) {
    this.grouped = layout.grouped
    const positions = positionsForCards(layout, this.ceilMap.keys())
    const occupied = Object.values(positions)
    for (const card of this.graph.getElements()) {
      const saved = positions[String(card.id)]
      const pos = validPosition(saved) ? saved : freePosition(card.position(), occupied, false)
      card.position(pos.x, pos.y)
      if (!validPosition(saved)) occupied.push(pos)
    }
    this.scheduleRouting()
  }

  arrange() {
    const ids = [...this.ceilMap.keys()]
    const devices = ids.filter((id) => this.ceilMap.get(id) instanceof udsHardware)
    const positions = groupByDevice(ids, devices, this.graph.getLinks().map(connection))
    this.applyLayout({ grouped: true, positions: Object.fromEntries(positions) })
  }

  setPaper(paper: joint.dia.Paper, saved?: NetworkLayout) {
    this.paper = paper
    this.saved = saved
    this.grouped = saved?.grouped === true
  }

  finishLoad() {
    this.saved = undefined
  }

  clear() {
    this.paper = undefined
    this.selectedElement = undefined
    this.saved = undefined
    for (const id of this.ceilMap.keys()) ceilInstanceMap.delete(id)
    this.graph.clear()
    this.ceilMap.clear()
  }
  graphInit(obj: any) {
    if (obj) {
      this.graph.fromJSON(obj)
    } else {
      this.graph.clear()
    }
  }
  changeName(key: string, name: string) {
    const item = this.ceilMap.get(key)
    if (item) {
      item.changeName(name)
    }
  }
  saveGraph() {
    return this.graph.toJSON()
  }
  removeElement(id: string) {
    const item = this.ceilMap.get(id)
    if (item) {
      this.graph.removeCells([item.rect])
    }
  }

  addDevice(id: string, data: UdsDevice) {
    const e = this.ceilMap.get(id)
    if (!e) {
      const element = new udsHardware(this.paper!, this.graph, id, data, 0, 0)
      this.ceilMap.set(id, element)
      element.on('edit', (ceil) => {
        if (data.type == 'someip') {
          this.layout.addWin('soa', 'soa', {
            params: {
              deviceId: ceil.getId()
            }
          })
        } else {
          this.layout.addWin('hardware', 'hardware', {
            params: {
              deviceId: ceil.getId()
            }
          })
        }
      })
      return element
    } else {
      return e
    }
  }
  addIg(id: string, data: Inter) {
    /* check name exist*/
    const e = this.ceilMap.get(id)
    if (e) {
      return e
    }
    const element = new IG(this.paper!, this.graph, id, data, -200, -200)
    element.on('remove', async (ceil) => {
      const dataBase = useDataStore()
      const panel = dataBase.ia[id]
      if (panel?.type === 'can') {
        try {
          await window.electron.ipcRenderer.invoke('ipc-stop-panel-can-periods', id)
        } catch (err) {
          ElMessage.error(ipcErrorMessage(err))
          return
        }
        if (this.ceilMap.get(id) !== ceil || dataBase.ia[id] !== panel) return
      }

      ceil.events.removeAllListeners()
      this.graph.removeCells([ceil.rect])
      this.layout.removeWin(`${id}_ia`)
      delete dataBase.ia[id]
    })
    element.on('edit', (ceil) => {
      const dataBase = useDataStore()
      const id = ceil.getId()
      const item = dataBase.ia[id]
      if (item.type == 'can') {
        this.layout.addWin('cani', `${id}_ia`, {
          name: item.name,
          params: {
            'edit-index': id
          }
        })
      } else if (item.type == 'lin') {
        this.layout.addWin('lini', `${id}_ia`, {
          name: item.name,
          params: {
            'edit-index': id
          }
        })
      } else if (item.type == 'pwm') {
        this.layout.addWin('pwmi', `${id}_ia`, {
          name: item.name,
          params: {
            'edit-index': id
          }
        })
      } else if (item.type == 'someip') {
        this.layout.addWin('someipi', `${id}_ia`, {
          name: item.name,
          params: {
            'edit-index': id
          }
        })
      }
    })
    this.ceilMap.set(id, element)

    return element
  }
  addXcp(id: string, data: { name: string }) {
    const e = this.ceilMap.get(id)
    if (e) return e
    const element = new XcpNode(this.paper!, this.graph, id, data.name, -200, -200)
    element.on('remove', (ceil) => {
      const dataBase = useDataStore()
      delete dataBase.xcp?.[ceil.getId()]
      ceil.destroy()
      this.ceilMap.delete(ceil.getId())
    })
    element.on('edit', (ceil) => {
      this.layout.addWin('xcp', 'xcp', {
        params: {
          'edit-index': ceil.getId()
        }
      })
    })
    this.ceilMap.set(id, element)
    return element
  }
  addNode(id: string, data: NodeItem) {
    /* check name exist*/
    const e = this.ceilMap.get(id)
    if (e) {
      return e
    }
    const element = new Node(this.paper!, this.graph, id, data, -200, -200)
    element.on('remove', (ceil) => {
      const dataBase = useDataStore()
      const project = useProjectStore()
      window.electron.ipcRenderer.invoke(
        'ipc-delete-node',
        project.projectInfo.path,
        project.projectInfo.name,
        cloneDeep(dataBase.nodes[ceil.getId()])
      )
      delete dataBase.nodes[ceil.getId()]
      ceil.events.removeAllListeners()
      this.graph.removeCells([ceil.rect])
      this.layout.removeWin(ceil.getId())
    })
    element.on('edit', (ceil) => {
      const dataBase = useDataStore()
      const id = ceil.getId()
      const item = dataBase.nodes[id]

      ElMessageBox({
        buttonSize: 'small',
        showConfirmButton: false,
        title: i18next.t('uds.network.udsView.dialogs.editNode', { name: item.name }),
        showClose: false,
        customStyle: {
          width: '600px',
          maxWidth: 'none'
        },
        message: () =>
          h(nodeConfig, {
            editIndex: id
          })
      }).catch(ignoreDialogDismissal)
    })
    element.on('panel', (ceil) => {
      const dataBase = useDataStore()
      const item = dataBase.nodes[id]
      const workNode = item.workNode
      if (workNode) {
        const dbName = workNode.split(':')[0]

        for (const ld of Object.values(dataBase.database.lin)) {
          if (ld.name == dbName) {
            this.layout.addWin('linPanel', id, {
              name: item.name,
              params: {
                editIndex: id
              }
            })
            return
          }
        }
      } else {
        ElMessageBox.alert(i18next.t('uds.network.udsView.dialogs.selectWorkNode')).catch(
          ignoreDialogDismissal
        )
      }
    })
    this.ceilMap.set(id, element)

    return element
  }
  addLog(id: string, data: LogItem) {
    const e = this.ceilMap.get(id)
    if (!e) {
      const element = new Log(this.paper!, this.graph, id, data, 200, 150)

      this.ceilMap.set(id, element)
      element.on('remove', (ceil) => {
        const dataBase = useDataStore()
        delete dataBase.logs[ceil.getId()]
        ceil.events.removeAllListeners()
        this.graph.removeCells([ceil.rect])
        this.layout.removeWin(ceil.getId())
      })
      element.on('edit', (ceil) => {
        const dataBase = useDataStore()
        const id = ceil.getId()
        const item = dataBase.logs[id]
        ElMessageBox({
          buttonSize: 'small',
          showConfirmButton: false,
          title: i18next.t('uds.network.udsView.dialogs.editLog', { name: item.name }),
          showClose: false,
          customStyle: {
            width: '600px',
            maxWidth: 'none'
          },
          message: () =>
            h(logConfig, {
              editIndex: id
            })
        }).catch(ignoreDialogDismissal)
      })
      return element
    } else {
      return e
    }
  }
  addReplay(id: string, data: ReplayItem) {
    const e = this.ceilMap.get(id)
    if (!e) {
      const element = new Replay(this.paper!, this.graph, id, data, -200, -200)

      this.ceilMap.set(id, element)
      element.on('remove', (ceil) => {
        const dataBase = useDataStore()
        const replayElement = ceil as Replay
        delete dataBase.replays[ceil.getId()]
        replayElement.destroy()
        this.graph.removeCells([ceil.rect])
        this.layout.removeWin(ceil.getId())
      })
      element.on('edit', (ceil) => {
        const dataBase = useDataStore()
        const id = ceil.getId()
        const item = dataBase.replays[id]
        ElMessageBox({
          buttonSize: 'small',
          showConfirmButton: false,
          title: i18next.t('uds.network.udsView.dialogs.editReplay', { name: item.name }),
          showClose: false,
          customStyle: {
            width: '600px',
            maxWidth: 'none'
          },
          message: () =>
            h(replayConfig, {
              editIndex: id
            })
        }).catch(ignoreDialogDismissal)
      })
      element.on('play', (ceil) => {
        const dataBase = useDataStore()
        const globalStart = useGlobalStart()
        const replayElement = ceil as Replay
        const id = ceil.getId()
        const item = dataBase.replays[id]

        if (replayElement.getIsPlaying()) {
          // Stop replay
          window.electron.ipcRenderer.invoke('ipc-replay-stop', id)
          replayElement.setPlaying(false)
        } else {
          // Start replay
          if (globalStart.value && item && !item.disabled) {
            window.electron.ipcRenderer.invoke('ipc-replay-start', id).then(() => {
              replayElement.setPlaying(true)
            })
          }
        }
      })
      return element
    } else {
      return e
    }
  }
  addLink(from: string, to: string) {
    if (this.getLink(from, to)) {
      return
    }
    const device = this.ceilMap.get(from) instanceof udsHardware ? from : to
    const link = new joint.shapes.standard.Link({
      source: { id: from },
      target: { id: to },
      device,
      z: -2
    })
    this.graph.addCell(link)
  }
  getLink(from: string, to: string) {
    const links = this.graph.getLinks()
    for (const link of links) {
      if (link.source().id == from && link.target().id == to) {
        return link
      }
    }
    return undefined
  }
  removeLink(from: string, to: string) {
    const link = this.getLink(from, to)
    if (link) {
      this.graph.removeCells([link])
    }
  }
}
