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
| ETAS    | [ES582 系列](#etas-es582)，Windows x64 上的 CAN 和 CAN FD                                          |
| SLCAN   | CAN, CAN-FD                                                                                  |
| Renode  | CAN、CAN-FD — 用于 Renode CANHub 的外部控制客户端                                                       |
| CANsub  | CAN、CAN-FD — CSS Electronics CANsub.2 / CANsub.4，通过 USB 或以太网 |

## ETAS ES582

EcuBus-Pro 和适用于 Windows x64 的独立 CLI 包含 ES582 的 BOA 运行时。无需单独安装 BOA 或 SDK。**请单独安装 ES582 USB 驱动程序。**

1. 连接适配器之前，请从随附介质或 [ETAS HSP](https://www.etas.com/en/downloads/software-downloads-overview/hsp-hardware-service-pack/) 安装 ES582 USB 驱动程序。
2. 连接适配器，打开 **Hardware → ETAS → CAN**，然后选择设备序列号以及 CAN 1 或 CAN 2。添加第二个条目以使用两个通道。项目会保存 BOA 通道 URI。
3. 设置仲裁位速率和采样点。启用 CAN FD 以配置数据阶段。每个通道可以使用自己的 DBC。静默模式禁用发送，包括诊断请求。
4. 对于经典 CAN，请以时间份额为单位设置同步跳转宽度（SJW）。默认值为 1，适配器请求每比特 10 个时间份额。开始测量前，请为每个通道点击 **Save Device**。

启动时，系统日志会显示每个通道请求的标称时序以及从 BOA 读回的值（`actual`）。如果读回失败，日志会显示 `unavailable`。 `samples` 字段表示每比特的采样次数，与同步边沿无关。在 Trace 中，`0x10 (CRC)` 表示控制器报告的 CRC 错误。 Trace 对每种错误类型每秒最多显示一条记录，并统计所有报告。测量停止时，系统日志会汇总每个受影响通道接收到的帧、排队的发送以及错误。

如果没有出现 ES582 通道，请检查 Windows 设备管理器是否能识别该适配器，然后刷新列表。桌面应用在主进程中直接调用 BOA。原生驱动崩溃可能导致应用终止。随附的 BOA 2.51 包含其匹配的运行时。如果应用报告运行时已过时，请更新 [Microsoft Visual C++ x64 Redistributable](https://aka.ms/vc14/vc_redist.x64.exe) 并重启应用。

**ETAS 虚拟通道**需要本地 ETAS 提供程序。启动仿真或配置 VirtualOCD，然后刷新 **ETAS → CAN → Device**。桌面应用会检查标准的 x64 BOA 安装文件夹，并列出 BOA 报告的仿真和 VLoopBack CAN 通道。该提供程序必须支持 OCI CAN 1.4。 CAN FD 的可用性取决于提供程序。

每个进程使用一个 BOA 安装。当桌面应用检测到已安装的虚拟设备提供程序时，它会将该安装用于所有 ETAS 通道。否则，它将使用随附的运行时。要同时使用 ES582 和虚拟通道，请选择一个同时提供两者的 BOA 安装。对于自定义 BOA 安装或 CLI 中的虚拟通道，请在启动前将 `ECUBUS_BOA_DIR` 设置为可信 x64 framework 文件夹的绝对路径，例如 `C:\Program Files\ETAS\BOA_V2\Bin\x64\Dll\Framework`。取消设置该变量并重启应用以恢复默认值。

当 BOA 将出站帧接受到发送队列时，Trace 会显示这些出站帧。在第二个节点上检查接收情况，以验证物理传输。传入时间戳使用控制器时钟，相对于项目计算。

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

- 交互模式支持手动和周期性发送。
- 节点脚本：用于使用自定义脚本进行自动化通信

![alt text](../../../media/um/can/image-1.png)

### 交互模式

每个帧可以配置为周期性传输或手动触发（单次触发或按键绑定）。
![alt text](../../../media/um/can/image-2.png)

在触发设置中选择**周期性**，以毫秒为单位输入周期（最小 1 ms，最多三位小数），然后开始发送。编辑数据或 DBC 信号会更新后续帧，无需重新启动调度。

同一通道上的所有周期性帧共享相同的调度规则。无需设置优先级。在提交下一个下载帧之前，EcuBus-Pro 会检查最近的周期截止时间，并估算已在途帧和下一帧所需的总线时间。如果下一帧会与该截止时间重叠，调度器会在周期性发送后再次检查。驱动程序控制已排队的帧。 CAN 仲裁 ID 保持不变。

如果连续几个间隔对于下载帧来说太短，调度器会限制等待时间，以便传输能够继续推进。此时周期性帧可能会延迟到达。降低其频率可为下载留出更多带宽。

在 Windows 上，PEAK、Vector、Kvaser、ZLG、Toomoss 和 GS_USB 可以直接在 C++ 线程上发送。 SLCAN、CANsub、Renode、仿真通道以及没有本地 TX 确认的 Kvaser 通道使用原生定时器唤醒主进程。当 `setTxPending` 处于活动状态时，主进程会调度每一帧，并在发送前等待脚本回调。总线仲裁和设备延迟会影响观察到的周期。使用第二个通道的硬件时间戳来测量它。

在受支持的 Kvaser 通道上，每个周期性任务都可以使用板载对象缓冲区。如果设备无法接受某个任务或缓冲区耗尽，则由主机调度该任务。板载发送[不会产生本地 TX_ACK](https://kvaser.com/knowledge-base/will-messages-transmitted-using-the-object-buffers-canobjbuf-show-up-in-my-receive-buffer-if-i-have-tx_ack-turned-on/)。在同一总线上的另一个物理通道上观察它们。

脚本可以使用 [startPeriodicCan](../script/script.md#periodic-can-frames) 创建和更新周期性发送。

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

节点脚本也可以运行 CANopen 设备。参见 [CANopen](./canopen.md)。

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

