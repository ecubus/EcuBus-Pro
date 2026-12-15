/**
 * CANopen API for worker scripts: the `canopen` npm package (node-canopen), version 8.
 *
 * @remarks
 * Scripts that were written for an older version of node-canopen must use the version 8 API.
 * See {@link https://github.com/Daxbot/node-canopen/blob/main/MIGRATION.md | MIGRATION.md}.
 *
 * @example
 * ```typescript
 * import { canopen } from 'ECB'
 *
 * const device = new canopen.Device({ nodeId: 0xb })
 * ```
 *
 * @module canopen
 * @category canopen
 */

// A list of names, because webpack drops `export *` from a CommonJS package in this namespace.
export {
  Device,
  DataObject,
  ObjectDictionary,
  EdsError,
  SdoError,
  SdoCode,
  EmcyMessage,
  EmcyCode,
  EmcyType,
  AccessType,
  DataType,
  LssError,
  LssMode,
  NmtCommand,
  NmtState,
  ObjectType,
  calculateCrc,
  typeToRaw,
  rawToType,
  dateToTime,
  timeToDate
} from 'canopen'
