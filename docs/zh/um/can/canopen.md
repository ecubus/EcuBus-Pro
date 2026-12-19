# CANopen

CANopen 是 CAN 上的高层协议，定义于 CiA 301 中。 EcuBus-Pro [节点脚本](../script/script.md) 从 [canopen](https://www.npmjs.com/package/canopen) npm 包（node-canopen）获取 CANopen 协议栈。 Worker API 将其导出为 `canopen` 命名空间。

一个 `canopen.Device` 就是一个 CANopen 节点。脚本可以模拟一个节点，也可以作为主站控制真实节点。

## 功能

| 功能   | 详情                                       |
| ---- | ---------------------------------------- |
| 包    | canopen 版本 8                             |
| 服务   | NMT、心跳、节点保护、SDO、PDO、SYNC、TIME、EMCY、LSS   |
| 设备文件 | EDS（CiA 306）、XDD（CiA 311）、DCF            |
| 帧    | 经典 CAN，11 位标识符                           |
| 使用方式 | 节点脚本（`import { canopen } from 'ECB'`）和插件 |

## 版本 8

版本 8 比早期版本更严格地遵循 CiA 301，且其部分 API 有所不同。早期版本的 EcuBus-Pro 为旧脚本提供了兼容层。版本 8 没有此兼容层。

如果你为旧版本编写了脚本，请使用 [node-canopen 迁移指南](https://github.com/DaxBot/node-canopen/blob/main/MIGRATION.md) 进行更新。

## 在 EcuBus 中使用

1. 添加一个 CAN 设备。[模拟 CAN](./simulate.md) 设备无需硬件。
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
