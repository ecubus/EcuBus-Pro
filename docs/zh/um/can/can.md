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
| ETAS    | [ES582 系列](#etas-es582)，Windows x64 下支持经典 CAN 和 CAN FD |
| SLCAN   | CAN, CAN-FD                                                                                  |
| Renode  | CAN、CAN-FD — 用于 Renode CANHub 的外部控制客户端                                                       |
| CANsub  | CAN、CAN-FD — CSS Electronics CANsub.2 / CANsub.4，通过 USB 或以太网 |
| CortexCAN   | CAN、CAN-FD — CortexCAN USB-CAN FD 适配器（WinUSB，双通道） |

## ETAS ES582

Windows x64 版 EcuBus-Pro 和独立 CLI 已内置 ES582 所需的 BOA 运行库，无需单独安装 BOA 或开发包。**ES582 USB 驱动需自行安装。**

1. 在接入设备前，使用随设备提供的安装程序或 [ETAS HSP](https://www.etas.com/en/downloads/software-downloads-overview/hsp-hardware-service-pack/) 安装 ES582 USB 驱动。
2. 连接设备，打开**硬件 → ETAS → CAN**，按设备序列号选择 CAN 1 或 CAN 2。如需同时使用两路，请分别添加。工程会保存每路的 BOA 通道标识。
3. 设置仲裁段比特率和采样点。启用 CAN FD 后可配置数据段。两个通道可以分别绑定 DBC。静默模式下无法发送报文或诊断请求。
4. 经典 CAN 可设置同步跳转宽度（SJW），单位为时间量子。默认值为 1，每位请求 10 个时间量子。每路修改后点击 **Save Device** 保存设备，再启动测量。

启动时，系统日志为每路记录请求的仲裁段位时序（`requested`）和 BOA 回读值（`actual`）。`unavailable` 表示驱动没有提供回读值。`samples` 是每位采样次数，与同步边沿不同。Trace 中的 `0x10 (CRC)` 表示控制器检测到 CRC 校验错误。每类错误每秒最多显示一次，计数包含未逐条显示的错误。停止时，系统日志会汇总出错通道的接收帧、发送入队帧和各类错误。

如果没有发现 ES582 通道，请确认 Windows 设备管理器能识别设备，再刷新列表。桌面版在主进程内直接调用 BOA，原生驱动崩溃可能导致应用退出。内置 BOA 2.51 随附匹配的运行库。若提示运行库过旧，请更新 [Microsoft Visual C++ x64 运行库](https://aka.ms/vc14/vc_redist.x64.exe) 并重启软件。

**ETAS 虚拟通道**需要本机的 ETAS 虚拟设备提供程序。启动仿真或配置 VirtualOCD 后，在 **ETAS → CAN → Device** 中刷新。桌面版会在标准安装目录查找 x64 BOA，列出 BOA 实际返回的仿真和 VLoopBack 通道。虚拟通道需要支持 OCI CAN 1.4，能否启用 CAN FD 取决于提供程序。

同一进程使用一套 BOA。桌面版检测到本机安装的虚拟设备提供程序时，会优先用该安装枚举并打开所有 ETAS 通道。否则使用内置版本。若同时使用 ES582 和虚拟通道，请确认所选 BOA 同时支持这两种设备。若 BOA 安装在其他位置，或需要在 CLI 中使用虚拟通道，请在启动前将 `ECUBUS_BOA_DIR` 设为受信任的 x64 框架目录的绝对路径，如 `C:\Program Files\ETAS\BOA_V2\Bin\x64\Dll\Framework`。清除此环境变量并重启软件即可恢复默认行为。

BOA 将报文放入发送队列后，Trace 就会记录发送帧。请在另一节点检查收帧情况，确认报文已上总线。接收时间戳使用控制器时钟，并换算为相对工程启动的时间。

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

## CortexCAN

CortexCAN 是一款基于 WinUSB（WCID）的双通道 USB-CAN FD 适配器，通过随 `npm run docan` 一起构建的进程内原生 Node-API 插件接入。Windows 10/11 会根据设备描述符自动绑定 `winusb.sys`，无需安装驱动。

在硬件树中选择 `CortexCAN`，按需添加 `Ch0` 或 `Ch1`。FDCAN 内核时钟固定为 120 MHz：仲裁段和数据段的时序行决定频率、采样点（50%-95%）和 SJW，适配器固件据此自行求解预分频和 TSEG。同一块板卡的两个通道共享一个 USB 句柄，因此可同时打开 CH0 和 CH1——例如用带终端电阻的双绞线对接进行回环检查。支持只听模式；发送帧会在适配器返回 TX 确认时间戳后完成。

EcuBus-Pro 桌面版仅提供 Windows x64 构建（Electron 44 不再发布 Windows ia32 运行时），因此 32 位 Windows 无法运行内置该插件的 EcuBus-Pro 桌面版。32 位 Windows 请使用 CortexCAN 独立 Windows SDK / CLI 的 x86 包，通过 `cortexcan.dll` / `cortexcan_cli.exe` 访问设备。原生插件源码已使用 MSVC x86 工具链编译通过；完整的 `node-gyp --arch=ia32` 构建需要 32 位 Electron 头文件与运行时，而 Electron 44 未提供 Windows ia32 运行时。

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

- Interactive Mode supports manual and periodic transmission.
- 节点脚本：用于使用自定义脚本进行自动化通信

![alt text](../../../media/um/can/image-1.png)

### 交互模式

每个帧可以配置为周期性传输或手动触发（单次触发或按键绑定）。
![alt text](../../../media/um/can/image-2.png)

Select **Periodic** in the trigger settings, enter the period in milliseconds (minimum 1 ms, up to three decimal places), and start transmission. Editing data or DBC signals updates subsequent frames without restarting the schedule.

All periodic frames on a channel share the same scheduling rule. No priority setting is needed. Before submitting the next download frame, EcuBus-Pro checks the nearest periodic deadline and estimates the bus time needed for frames already in flight and the next frame. If the next frame would overlap that deadline, the scheduler checks again after the periodic transmission. The driver controls frames already queued. CAN arbitration IDs stay unchanged.

If several consecutive gaps are too short for a download frame, the scheduler limits the wait so the transfer can progress. Periodic frames can then arrive late. Reducing their frequency leaves more bandwidth for downloads.

On Windows, PEAK, Vector, Kvaser, ZLG, Toomoss and GS_USB can transmit directly on a C++ thread. SLCAN, CANsub, Renode, simulated channels and Kvaser channels without local TX acknowledgements use a native timer to wake the main process. While `setTxPending` is active, the main process schedules each frame and waits for the script callback before sending. Bus arbitration and device latency affect the observed period. Use hardware timestamps from a second channel to measure it.

On supported Kvaser channels, every periodic task can use an onboard object buffer. If the device cannot accept a task or runs out of buffers, the host schedules that task. Onboard transmissions [produce no local TX_ACK](https://kvaser.com/knowledge-base/will-messages-transmitted-using-the-object-buffers-canobjbuf-show-up-in-my-receive-buffer-if-i-have-tx_ack-turned-on/). Observe them on another physical channel on the same bus.

Scripts can use [startPeriodicCan](../script/script.md#periodic-can-frames) to create and update periodic transmissions.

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

