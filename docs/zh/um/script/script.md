# 脚本

基于node.js环境中TypeScript/JavaScript的脚本。我们使用`ts`进行语法检查，使用esbuild构建脚本，构建脚本位于`.ScriptBuild`文件夹中。

## 编辑器

推荐使用Vscode编辑脚本，您可以安装`TypeScript`扩展以获得语法检查和智能提示功能。
![alt text](../../../media/um/script/script1.gif)

> [!TIP]
> 我们还计划提供一个vscode扩展，让您可以直接在vscode中构建脚本。

## 构建脚本

![alt text](../../../media/um/script/image.png)
如果脚本中有任何错误，您可以在`Message`窗口中获取构建错误信息。
![alt text](../../../media/um/script/image-1.png)

## 脚本API

您可以打开`API`窗口获取API信息。
![alt text](../../../media/um/script/image-2.png)

或查看此在线文档[API](https://app.whyengineer.com/scriptApi/index.html)

## 脚本使用

### Node.js功能

#### 初始化

Init函数是脚本的入口点，在脚本加载时会被调用。

```typescript
Util.Init(() => {
  console.log('Init')
})
```

#### 定时器

定时器是node.js的内置功能，您可以使用它来执行一些周期性工作。有关定时器的更多详细信息，请参阅[Timer](https://nodejs.org/api/timers.html)

```typescript
const timer = setInterval(() => console.log('One second elapsed'), 1000)
Util.End(() => clearInterval(timer))
```

#### 周期性 CAN 帧

在脚本或测试节点中使用 `startPeriodicCan` 来安排一次帧的发送。随后通道会在每个周期发送最新的有效载荷。此示例每 100 ms 安排一次网络管理帧。按 **u** 可更改第二个字节而无需重启周期。

```typescript
import { startPeriodicCan, type PeriodicCanTask, Util } from 'ECB'

let nm: PeriodicCanTask | undefined
Util.Init(async () => {
  nm = await startPeriodicCan({
    id: 0x510,
    periodUs: 100_000,
    data: [1, 0, 0, 0, 0, 0, 0, 0]
  })
})
Util.OnKey('u', async () => {
  await nm?.update([1, 1, 0, 0, 0, 0, 0, 0])
})
Util.End(async () => {
  await nm?.stop()
})
```

- `periodUs` 以整微秒为单位，最小值为 1,000。当节点具有多个 CAN 通道时，将 `device` 设置为通道名称。
- 默认为标准经典 CAN 数据帧。对于 CAN FD，请在兼容的通道上设置 `msgType: { canfd: true, brs: true }`。要复用传给 `output` 的帧，请使用 `await startPeriodicCan({ ...frame, periodUs: 100_000 })`。
- 所有周期性帧共享同一个 [通道调度器](../can/can.md)。它会检查最近的周期性截止时间，并估算已在传输中的帧在提交更多下载数据之前会占用总线多长时间。无需设置优先级。
- 在受支持的 Kvaser 通道上，当有可用缓冲区时，任何周期性任务都可以在设备上运行。对于主机调度，受支持的适配器直接从原生线程发送。其他适配器使用原生定时器唤醒主进程。如果注册了 `setTxPending`，每个帧都会等待该脚本回调，这可能会增加抖动。
- `update` 接受 `Buffer`、`Uint8Array` 或字节数组。 `stop` 会阻止后续调度。已提交给驱动程序的帧仍可能会被发送。节点在退出时会释放所有剩余任务。

#### 按键事件

监听按键事件，您可以在按键被按下时执行一些操作。

```typescript
// 监听按键事件
Util.OnKey('s', () => {
  output(canMsg)
})
```

#### CAN消息监听

监听CAN消息，您可以在接收到CAN消息时执行一些操作。

```typescript
// listen to the can message
Util.OnCan(0x1, (msg) => {
  console.log(msg)
})
// listen all can message
Util.OnCan(true, (msg) => {
  console.log(msg)
})
```

#### 事件监听

监听UDS消息。
`${tester name}.${service item name}.recv`用于监听接收到的UDS消息。
`${tester name}.${service item name}.send`用于监听发送的UDS消息。

```typescript
// listen to the uds message
Util.On('Can.DiagRequest.recv', (msg) => {
  //receive diag response
})
Util.On('Can.DiagRequest.send', (msg) => {
  //receive diag request
})
```

#### runUdsSeq 进度

`runUdsSeq` 运行一个已配置的序列（`TesterName.SequenceName`）。不带回调的调用保持不变。传入 `onProgress` 可获知当前正在运行的是哪个已启用项以及整体百分比。该回调在项开始时（`phase: 'start'`）运行，并在项完成时（`phase: 'finish'`）再次运行。

`index` 是已启用项中从 0 开始的位置，`total` 是将要运行的这些项的总数，`pct` 从第一个开始时的 `0` 变化到最后一次完成后的 `100`。禁用的项会被跳过。如果某项失败并导致序列停止，该项只有 `start` 事件，并且 promise 会被拒绝。抛出异常或返回被拒绝 promise 的回调会被记录，且不会停止序列。不会等待回调完成。

```typescript
import { runUdsSeq } from 'ECB'

await runUdsSeq('Tester.Seq0', {
  onProgress(info) {
    console.log(`${info.phase} ${info.index + 1}/${info.total} ${info.name} ${info.pct}%`)
  }
})

// 设备名称与进度一起
await runUdsSeq('Tester.Seq0', 'Device1', {
  onProgress(info) {
    console.log(info.serviceId, info.pct)
  }
})
```

## 示例

:::details 在脚本初始化时发送10条CAN消息，然后在30秒延时后发送另一条消息{open}

```typescript
async function sendCanMessage(msgId: number, targetId: number, dataPattern: string) {
    console.log(`sendCanMessage called with msgId: ${msgId}, targetId: ${targetId}`);

    const dataBytes = Buffer.from(dataPattern.repeat(8), 'hex');
    console.log("Total Length:", dataBytes.length);

    const fdMsg: CanMessage = {
        id: targetId,
        dir: 'OUT',
        data: dataBytes,
        msgType: {
            idType: CAN_ID_TYPE.STANDARD,
            brs: true,
            canfd: true,
            remote: false,
        }
    };

    try {
        await output(fdMsg);
    } catch (error) {
        console.error(`CAN FD 发送失败 (ID: ${msgId}):`, error);
    }

}

Util.Init(async () => {
    console.log("Init");
    // 循环 10 次，定义不同的消息 ID 和数据内容
    for (let i = 0; i < 10; i++) {
        const msgId = 0x510 + i;
        const targetId = 0x520 + i;
        const dataPattern = i % 2 === 0 ? '1234567890ABCDEF' : 'FFAABBCCDDEE5599';
        await sendCanMessage(msgId, targetId, dataPattern);
    }

    setTimeout(() => {
        console.log("Timeout triggered, preparing to send CAN message...");
        const msgId = 0x510 + 10;
        const targetId = 0x520 + 10;
        const dataPattern = 'DEADBEEFCAFEBABE';
    
        sendCanMessage(msgId, targetId, dataPattern);
    }, 30000); // 延时 30 秒
})
```

:::
