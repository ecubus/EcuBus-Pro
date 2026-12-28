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
2. 在网络中，添加一个节点并将其连接到该设备。
3. 在节点的配置中，选择你的脚本文件。
4. 在脚本中，为设备提供一个 `send` 函数，该函数调用 [output](https://app.whyengineer.com/scriptApi/functions/output.html)。
5. 将来自 [Util.OnCan](https://app.whyengineer.com/scriptApi/classes/UtilClass.html#oncan) 的每一帧传递给 `device.receive()`。
6. 在 `Util.Init` 中调用 `device.start()`。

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

设备还会为它发送的每一帧发射一个 `message` 事件。 [CANopen PDO 示例](../../../examples/canopen_pdo/readme.md) 使用此事件代替 `send`。

> [!IMPORTANT]
> 只使用两者之一。如果两者都使用，设备会将每一帧发送两次。

## 对象字典

`device.od` 保存设备的条目。新设备具有 CiA 301 的必需条目。在调用 `device.start()` 之前添加你自己的条目。

```typescript
const speed = device.od.addEntry(0x2001, {
  parameterName: 'Motor speed',
  dataType: canopen.DataType.UNSIGNED8
})

device.od.setValue(0x2001, 0, 50)
console.log(device.od.getValue(0x2001, 0))
```

在版本 8 中，`getValue()` 和 `setValue()` 是 `device.od` 的方法，而不是 `device` 的方法。

要加载 EDS、XDD 或 DCF 文件，请使用 `ObjectDictionary.fromFile()`。 `process.env.PROJECT_ROOT` 是项目所在的文件夹。如果 DCF 文件包含节点 ID，你可以省略 `nodeId`。

```typescript
import path from 'path'
import { canopen } from 'ECB'

const od = canopen.ObjectDictionary.fromFile(path.join(process.env.PROJECT_ROOT!, 'device.eds'))
const device = new canopen.Device({ od, nodeId: 0x0b })
```

## PDO

- `device.od.addTransmitPdo()` 添加一个 TPDO，`device.od.addReceivePdo()` 添加一个 RPDO。
- PDO 仅在 NMT 状态为 operational 时工作。在其他状态下，设备不发送 TPDO 并忽略 RPDO。
- 当 RPDO 更改映射值时，`device.pdo` 发射一个 `pdo` 事件。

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

[CANopen PDO 示例](../../../examples/canopen_pdo/readme.md) 是一个完整项目。它在一个仿真通道上有一个生产者 producer 和一个消费者 consumer。

## SDO

- SDO 客户端需要为每个远程节点配置一个 SDO 客户端参数。提供远程节点的 COB-ID，因为默认 COB-ID 是 0x600 和 0x580，不带节点 ID。
- 新设备不响应 SDO 请求。要为任何客户端提供服务，请在 `device.start()` 之前调用 `device.od.addSdoServerParameter(0)`。 EDS 文件通常已经包含此参数（0x1200）。
- 传输的默认超时为 30 ms。如果适配器增加了延迟，请设置更长的 `timeout`。
- 如果远程节点中止传输，promise 会以 `canopen.SdoError` 拒绝。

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

## 其他服务

| 服务   | 对象                                   | 用途                               |
| ---- | ------------------------------------ | -------------------------------- |
| NMT  | `device.nmt`                         | 它更改此节点或远程节点的 NMT 状态。它还执行心跳和节点保护。 |
| SYNC | `device.sync`                        | 它发送和接收 SYNC 对象。                  |
| TIME | `device.time`                        | 它发送和接收时间戳对象。                     |
| EMCY | `device.emcy`                        | 它发送和接收紧急对象。                      |
| LSS  | `device.lssMaster`、`device.lssSlave` | 它为没有 DIP 开关的节点设置节点 ID 和波特率。      |

大多数服务需要对象字典中的条目，例如 COB-ID SYNC (0x1005) 或生产者心跳时间 (0x1017)。在调用 `device.start()` 之前设置这些条目。

## 它不是什么

- CANopen 不是 GUI 功能。它在节点脚本和插件中运行，EcuBus-Pro 没有 CANopen 面板、跟踪解码器或 EDS 编辑器。
- 协议栈不使用 CAN-FD。它使用经典 CAN 帧并忽略扩展帧。
- [在 EcuBus 中使用](#use-in-ecubus) 中的 `send` 函数不发送远程帧。节点保护主机和仅 RTR 的 TPDO 请求需要它们。对于这些服务，根据 `frame.rtr` 和 `frame.data.length` 设置 `remote` 和 `dlc`。

## 参考

- [Script API 中的 canopen 模块](https://app.whyengineer.com/scriptApi/modules/canopen.html)
- [node-canopen 文档](https://daxbot.github.io/node-canopen/)
- [node-canopen 示例](https://github.com/DaxBot/node-canopen/tree/main/examples)，涵盖 NMT、SDO、SYNC、TIME、LSS 和 EMCY
- [node-canopen 迁移指南](https://github.com/DaxBot/node-canopen/blob/main/MIGRATION.md)
