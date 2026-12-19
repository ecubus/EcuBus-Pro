# CANopen

CANopen is a higher-layer protocol on CAN, defined in CiA 301. EcuBus-Pro [node scripts](../script/script.md) get a CANopen stack from the [canopen](https://www.npmjs.com/package/canopen) npm package (node-canopen). The worker API exports it as the `canopen` namespace.

A `canopen.Device` is one CANopen node. A script can simulate a node, or it can be a master that controls real nodes.

## Capabilities

| Capability   | Detail                                                         |
| ------------ | -------------------------------------------------------------- |
| Package      | canopen version 8                                              |
| Services     | NMT, heartbeat, node guarding, SDO, PDO, SYNC, TIME, EMCY, LSS |
| Device files | EDS (CiA 306), XDD (CiA 311), DCF                              |
| Frames       | Classical CAN, 11-bit identifiers                              |
| Use          | Node scripts (`import { canopen } from 'ECB'`) and plugins     |

## Version 8

Version 8 follows CiA 301 more closely than earlier versions, and some of its API is different. Earlier releases of EcuBus-Pro had a compatibility layer for older scripts. Version 8 does not have this layer.

If you wrote your script for an older version, update it with the [node-canopen migration guide](https://github.com/DaxBot/node-canopen/blob/main/MIGRATION.md).

## Use in EcuBus

1. Add a CAN device. A [Simulate CAN](./simulate.md) device needs no hardware.
2. In Network, add a node and connect it to that device.
3. In the configuration of the node, select your script file.
4. In the script, give the device a `send` function that calls [output](https://app.whyengineer.com/scriptApi/functions/output.html).
5. Pass each frame from [Util.OnCan](https://app.whyengineer.com/scriptApi/classes/UtilClass.html#oncan) to `device.receive()`.
6. Call `device.start()` in `Util.Init`.

```typescript
import { canopen, output, CAN_ID_TYPE } from 'ECB'

const device = new canopen.Device({
  nodeId: 0x0b,
  send: (frame) => {
    output({
      id: frame.id,
      data: frame.data,
      dir: 'OUT',
      msgType: {
        idType: CAN_ID_TYPE.STANDARD,
        canfd: false,
        brs: false,
        remote: false
      }
    }).catch((e) => console.error('CAN send failed', e))
  }
})

Util.OnCan(true, (msg) => {
  device.receive({
    id: msg.id,
    data: msg.data,
    rtr: msg.msgType.remote,
    ext: msg.msgType.idType === CAN_ID_TYPE.EXTENDED
  })
})

Util.Init(() => {
  // Send the boot-up message and enter NMT state pre-operational.
  device.start()
  // Enter NMT state operational.
  device.nmt.sendInternalCommand(canopen.NmtCommand.ENTER_OPERATIONAL)
})
```

The device also emits a `message` event for each frame that it sends. The [CANopen PDO example](../../../examples/canopen_pdo/readme.md) uses this event in place of `send`.

> [!IMPORTANT]
> Use only one of the two. If you use both, the device sends each frame two times.

## Object dictionary

`device.od` holds the entries of the device. A new device has the mandatory entries of CiA 301. Add your own entries before you call `device.start()`.

```typescript
const speed = device.od.addEntry(0x2001, {
  parameterName: 'Motor speed',
  dataType: canopen.DataType.UNSIGNED8
})

device.od.setValue(0x2001, 0, 50)
console.log(device.od.getValue(0x2001, 0))
```

In version 8, `getValue()` and `setValue()` are methods of `device.od`, not of `device`.

To load an EDS, XDD or DCF file, use `ObjectDictionary.fromFile()`. `process.env.PROJECT_ROOT` is the folder of the project. If a DCF file has a node-ID, you can leave out `nodeId`.

```typescript
import path from 'path'
import { canopen } from 'ECB'

const od = canopen.ObjectDictionary.fromFile(path.join(process.env.PROJECT_ROOT!, 'device.eds'))
const device = new canopen.Device({ od, nodeId: 0x0b })
```

## PDO

- `device.od.addTransmitPdo()` adds a TPDO, and `device.od.addReceivePdo()` adds an RPDO.
- PDOs work only in NMT state operational. In the other states, the device does not send a TPDO and ignores an RPDO.
- `device.pdo` emits a `pdo` event when an RPDO changes a mapped value.

```typescript
device.od.addTransmitPdo({
  cobId: 0x180 + 0x0b,
  transmissionType: 254, // Send when a mapped value changes.
  dataObjects: [speed]
})

device.pdo.on('pdo', ({ cobId, dataObjects }) => {
  for (const obj of dataObjects) {
    console.log(`RPDO 0x${cobId.toString(16)}: ${obj.index.toString(16)} = ${obj.value}`)
  }
})
```

The [CANopen PDO example](../../../examples/canopen_pdo/readme.md) is a complete project. It has a producer and a consumer on one simulated channel.

## SDO

- An SDO client needs an SDO client parameter for each remote node. Give the COB-IDs of the remote node, because the default COB-IDs are 0x600 and 0x580 with no node-ID.
- A new device does not answer SDO requests. To serve any client, call `device.od.addSdoServerParameter(0)` before `device.start()`. An EDS file usually has this parameter (0x1200) already.
- The default timeout of a transfer is 30 ms. If the adapter adds delay, give a longer `timeout`.
- If the remote node aborts a transfer, the promise rejects with a `canopen.SdoError`.

```typescript
// sendFrame is a send function, as in "Use in EcuBus".
const master = new canopen.Device({ nodeId: 0x01, send: sendFrame })

// SDO client parameter for the SDO server with node-ID 0x0B.
master.od.addSdoClientParameter(0x0b, 0x600 + 0x0b, 0x580 + 0x0b)

Util.Init(async () => {
  master.start()

  const deviceType = await master.sdoClient.upload({
    nodeId: 0x0b,
    index: 0x1000,
    dataType: canopen.DataType.UNSIGNED32,
    timeout: 1000
  })
  console.log('Device type', deviceType)

  // Set the producer heartbeat time of node 0x0B to 1000 ms.
  await master.sdoClient.download({
    nodeId: 0x0b,
    index: 0x1017,
    data: 1000,
    dataType: canopen.DataType.UNSIGNED16,
    timeout: 1000
  })
})
```

## Other services

| Service | Object                                | Use                                                                                                 |
| ------- | ------------------------------------- | --------------------------------------------------------------------------------------------------- |
| NMT     | `device.nmt`                          | It changes the NMT state of this node or of remote nodes. It also does heartbeat and node guarding. |
| SYNC    | `device.sync`                         | It sends and receives the SYNC object.                                                              |
| TIME    | `device.time`                         | It sends and receives the time stamp object.                                                        |
| EMCY    | `device.emcy`                         | It sends and receives emergency objects.                                                            |
| LSS     | `device.lssMaster`, `device.lssSlave` | It sets the node-ID and the bit rate of a node that has no DIP switches.                            |

Most services need entries in the object dictionary, for example COB-ID SYNC (0x1005) or the producer heartbeat time (0x1017). Set these entries before you call `device.start()`.

## What it is not

- CANopen is not a GUI feature. It runs in node scripts and plugins, and EcuBus-Pro has no CANopen panel, trace decoder or EDS editor.
- The stack does not use CAN-FD. It uses classical CAN frames and ignores extended frames.
- The `send` function in [Use in EcuBus](#use-in-ecubus) does not send remote frames. A node guarding master and an RTR-only TPDO request need them. For these services, set `remote` and `dlc` from `frame.rtr` and `frame.data.length`.

## Reference

- [canopen module in the Script API](https://app.whyengineer.com/scriptApi/modules/canopen.html)
- [node-canopen documentation](https://daxbot.github.io/node-canopen/)
- [node-canopen examples](https://github.com/DaxBot/node-canopen/tree/main/examples), for NMT, SDO, SYNC, TIME, LSS and EMCY
- [node-canopen migration guide](https://github.com/DaxBot/node-canopen/blob/main/MIGRATION.md)
