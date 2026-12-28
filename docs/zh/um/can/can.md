# CAN

CAN/CAN-FD 是一种行业标准的车辆总线协议，专为汽车应用中可靠的ECU通信而设计。

> [!IMPORTANT]
> 本节描述的某些功能可能需要CAN DBC文件。有关DBC文件的更多信息，请参阅我们的[数据库文档](../dbc)。

支持的硬件：

| 制造商     | 协议                                                                                           |
| ------- | -------------------------------------------------------------------------------------------- |
| 模拟      | CAN、CAN-FD — [软件虚拟总线](./simulate.md)                                                         |
| PEAK    | CAN, CAN-FD                                                                                  |
| KVASER  | CAN, CAN-FD                                                                                  |
| ZLG     | CAN, CAN-FD                                                                                  |
| Toomoss | CAN, CAN-FD                                                                                  |
| VECTOR  | CAN, CAN-FD                                                                                  |
| SLCAN   | CAN, CAN-FD                                                                                  |
| Renode  | CAN、CAN-FD — 用于 Renode CANHub 的外部控制客户端                                                       |
| CANsub  | CAN、CAN-FD — CSS Electronics CANsub.2 / CANsub.4，通过 USB 或以太网 |

## Renode

Renode 设备是 Renode 1.17 或更高版本的 TCP 客户端。它通过 `CANExternalControlBus` 加入 `CANHub`。

默认值为主机 `127.0.0.1`、端口 `1234`、机器 `machine-0` 和总线 `sysbus.can_external`。比特率会被忽略；时序由模拟控制器负责。一个通道可看到该 hub 上的所有控制器，因此同一 hub 上的 `can0` 和 `can1` 共享该通道。大于 `0x7FF` 的 id 表示扩展帧。有效载荷长度超过 8 字节的帧为 CAN FD。经典 CAN 控制器会丢弃长度超过 8 字节的帧。该 API 没有远程帧位，因此仅发送数据帧。

板级脚本必须在 EcuBus 连接前发布该 hub：

```
can_external: CAN.CANExternalControlBus @ sysbus
emulation CreateExternalControlServer "server" 1234
connector Connect sysbus.can_external canHub
```

## CANsub

CANsub 设备通过 USB 或以太网，经由 REST API 和 WebSocket 数据流连接到 CSS Electronics [CANsub.2](https://www.csselectronics.com/products/can-fd-usb-interface-ethernet-cansub-2) 或 [CANsub.4](https://www.csselectronics.com/products/can-bus-interface-usb-ethernet-cansub-4)。无需驱动程序。

将 `Host` 设置为设备地址：通过 USB 时使用 `<device id>-usb.local`，通过以太网时使用主机名或 IP。 `Device` 用于选择通道（CANsub.2 具有 CAN1 和 CAN2）。 CAN 时钟为 80 MHz。时间戳来自设备，发送的帧在设备确认后上报。一个通道一次仅服务一个客户端，因此请先在 webCAN 或其他工具中将其断开。

## SLCAN 特殊说明

SLCAN 是一种低成本开源解决方案，固件来源于 [canable-fw](https://github.com/normaldotcom/canable-fw)，通信基于 USB-ACM。

> [!NOTE]
> 此固件目前不提供任何串行命令的 ACK/NACK 反馈。

## GS_USB

基于 usbfs 或 WinUSB WCID 的 Windows/Linux/Mac CAN 驱动程序，适用于 Geschwister Schneider USB/CAN 设备和 candleLight USB CAN 接口。

### Linux gs_usb

Linux 内核 3.7 及以上版本已合并 `gs_usb` 驱动程序。使用以下命令检查 `gs_usb` 模块是否启用：

```bash
lsmod | grep gs_usb
```

如果未加载，请使用

```bash
sudo modprobe gs_usb
```

要移除它，请使用

```bash
sudo rmmod gs_usb
```

配置启动时自动加载：

```bash
echo "gs_usb"  | sudo tee /etc/modules-load.d/gs_usb.conf
```

非 root 用户需要相应的用户组成员资格。

使用 `devadm` 监控设备连接并获取精确的设备路径：

```bash
sudo devadm monitor --property
```

检查设备组所有权。假设为 `ttyUSB0`（实际设备可能不同）：

```bash
stat -c "%G" /dev/ttyUSB0
```

- Arch Linux：应返回 `uucp`

```bash
sudo usermod -aG uucp $USER
newgrp uucp
```

- Debian/Ubuntu：应返回 `dialout`
- Fedora/RHEL：应返回 `dialout`

```bash
sudo usermod -aG dialout $USER
newgrp dialout
```

## 设备配置

出于演示目的，我们将使用模拟设备。您可以在设备设置中配置波特率和采样点。

![alt text](../../../media/um/can/image.png)

### 波特率设置

波特率设置用于配置 CAN 总线的波特率。

点击 `Bit Timing` 按钮打开位时序配置窗口。
![alt text](../../../media/um/can/image-8.png)
![alt text](../../../media/um/can/image-9.png)

## 交互模式和节点脚本

EcuBus-Pro 提供两种主要的 CAN 通信方法：

- 交互模式：用于手动和周期发送
- 节点脚本：用于使用自定义脚本进行自动化通信

![alt text](../../../media/um/can/image-1.png)

### 交互模式

每个帧可以配置为周期性传输或手动触发（单次触发或按键绑定）。
![alt text](../../../media/um/can/image-2.png)

在触发设置中选择 **Periodic**，输入周期（单位为毫秒，最小 1 ms，支持三位小数），然后启动发送。运行时修改数据或 DBC 信号会更新后续帧，无需重新启动。

同一通道的所有周期报文都参与调度，无需设置优先级。提交下一帧下载数据前，调度器会先找出最近的周期发送时刻，再根据帧长和波特率估算在途帧和下一帧占用总线的时间。如果预计会与周期发送冲突，调度器会在周期帧发出后重新计算可用时间。已进入设备队列的帧仍由驱动处理，CAN 仲裁 ID 保持不变。

如果连续多个周期间隔都容不下一帧下载数据，调度器会限制等待时间，让下载继续推进。此时周期报文可能延迟。可适当降低周期报文的发送频率，留出更多总线带宽。

Windows 下 PEAK、Vector、Kvaser、ZLG、Toomoss 和 GS_USB 可由 C++ 线程直接发送。SLCAN、CANsub、Renode、仿真通道及缺少所需发送回执的 Kvaser 通道使用原生定时器唤醒主进程。启用 `setTxPending` 后，主进程会接管周期调度，每帧发送前都要等待脚本回调。实际周期还受总线仲裁和设备延迟影响，建议用另一通道的硬件时间戳验证。

在支持板载周期缓冲区的 Kvaser 通道上，所有周期任务都可以交给设备执行。如果设备不支持某项任务或缓冲区已用完，该任务会回退到主机定时。板载发送[没有本通道 TX_ACK 回执](https://kvaser.com/knowledge-base/will-messages-transmitted-using-the-object-buffers-canobjbuf-show-up-in-my-receive-buffer-if-i-have-tx_ack-turned-on/)，请在同一总线的另一物理通道查看这些报文。

脚本可使用 [startPeriodicCan](../script/script.md#周期发送-can-报文) 创建和更新周期任务。

您可以通过两种方式添加帧：

- 手动帧配置
- 从 DBC 数据库导入
  ![alt text](../../../media/um/can/image-3.png)

### 节点脚本

节点可以配置 UDS 功能（测试器）和自定义脚本。
![alt text](../../../media/um/can/image-4.png)

周期性信号更新的示例脚本：

```typescript
import { setSignal } from 'ECB'
let val = 0
// Update signal value every second
setInterval(() => {
  setSignal('Model3CAN.VCLEFT_liftgateLatchRequest', val++ % 5)
}, 1000)
```

## 诊断操作

1. **测试器配置**

   - 配置寻址
   - 设置诊断参数
     ![alt text](../../../media/um/can/image-5.png)

2. **诊断服务**

   - 配置诊断服务
   - 创建调度表和序列
     ![alt text](../../../media/um/can/image-6.png)

3. **消息监控**
   - 在跟踪窗口中查看发送和接收的消息
     ![alt text](../../../media/um/can/image-7.png)

