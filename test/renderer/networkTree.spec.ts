import { describe, expect, it } from 'vitest'
import {
  findPath,
  visibleRows,
  type Tree
} from '../../src/renderer/src/views/uds/network/canvas/tree'

const tree: Tree[] = ['CAN', 'LIN'].map((protocol) => {
  const icon = { body: '' }
  return {
    key: protocol,
    label: protocol,
    type: protocol,
    icon,
    children: [
      {
        key: protocol + ':device',
        label: 'Devices',
        type: 'device',
        icon,
        children: [
          {
            key: 'item:' + protocol,
            id: protocol,
            label: 'Powertrain',
            type: 'device',
            icon,
            children: []
          }
        ]
      }
    ]
  }
})
describe('Network tree', () => {
  it('matches names without case or surrounding whitespace and preserves both paths', () => {
    const rows = visibleRows(tree, ' POWER ', new Set())
    expect(rows.map((row) => row.depth)).toEqual([0, 1, 2, 0, 1, 2])
    expect(rows.filter((row) => row.item.id).map((row) => row.item.id)).toEqual(['CAN', 'LIN'])
    expect(findPath(tree, 'LIN')?.map((item) => item.key)).toEqual([
      'LIN',
      'LIN:device',
      'item:LIN'
    ])
    expect(findPath(tree, 'missing')).toBeUndefined()
  })
  it('keeps matching subtrees and folds protocol groups independently', () => {
    expect(visibleRows(tree, 'can', new Set()).map((row) => row.item.key)).toEqual([
      'CAN',
      'CAN:device',
      'item:CAN'
    ])
    expect(visibleRows(tree, 'Power', new Set(['CAN:device'])).map((row) => row.item.key)).toEqual([
      'CAN',
      'CAN:device',
      'LIN',
      'LIN:device',
      'item:LIN'
    ])
    expect(visibleRows(tree, 'missing', new Set())).toEqual([])
  })
})
