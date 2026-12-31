# CAN

CAN/CAN-FD is an industry-standard vehicle bus protocol designed for reliable ECU communication in automotive applications.

> [!IMPORTANT]
> Some features described in this section may require a CAN DBC file. For more information about DBC files, please refer to our [database documentation](../dbc).

Supported Hardware:

| Manufacturer | Protocols |
|--------|-------------------|
| Simulate | CAN, CAN-FD — [software virtual bus](./simulate.md) |
| PEAK | CAN, CAN-FD |
| KVASER | CAN, CAN-FD |
| ZLG | CAN, CAN-FD |
| Toomoss | CAN, CAN-FD |
| VECTOR | CAN, CAN-FD |
| ETAS | [ES582 series](#etas-es582), CAN and CAN FD on Windows x64 |
| SLCAN | CAN, CAN-FD |
| Renode | CAN, CAN-FD — External Control client for a Renode CANHub |
| CANsub | CAN, CAN-FD — CSS Electronics CANsub.2 / CANsub.4 over USB or Ethernet |
| CortexCAN | CAN, CAN-FD — CortexCAN USB-CAN FD adapter (WinUSB, dual channel) |

## ETAS ES582

EcuBus-Pro and the standalone CLI for Windows x64 include the BOA runtime for ES582. No separate BOA installation or SDK is required. **Install the ES582 USB driver separately.**

1. Before connecting the adapter, install the ES582 USB driver from the supplied media or [ETAS HSP](https://www.etas.com/en/downloads/software-downloads-overview/hsp-hardware-service-pack/).
2. Connect the adapter, open **Hardware → ETAS → CAN**, then choose the device serial number and CAN 1 or CAN 2. Add a second entry to use both channels. The project saves the BOA channel URI.
3. Set the arbitration bit rate and sample point. Enable CAN FD to configure the data phase. Each channel can use its own DBC. Silent mode disables transmission, including diagnostic requests.
4. For classic CAN, set the synchronization jump width (SJW) in time quanta. The default is 1 and the adapter requests 10 quanta per bit. Click **Save Device** for each channel before starting measurement.

At startup the system log shows each channel's requested nominal timing and the values read back from BOA (`actual`). If readback fails, the log shows `unavailable`. The `samples` field indicates samples per bit, independently of the synchronization edge. In Trace, `0x10 (CRC)` indicates a CRC error reported by the controller. Trace shows at most one entry per error type per second and counts all reports. When measurement stops, the system log summarizes received frames, queued transmissions and errors for each affected channel.

If no ES582 channels appear, check that Windows Device Manager recognizes the adapter and refresh the list. The desktop app calls BOA directly in the main process. A native driver crash can terminate the app. The bundled BOA 2.51 includes its matching runtime. If the app reports an outdated runtime, update the [Microsoft Visual C++ x64 Redistributable](https://aka.ms/vc14/vc_redist.x64.exe) and restart the app.

**ETAS virtual channels** require a local ETAS provider. Start the simulation or configure VirtualOCD, then refresh **ETAS → CAN → Device**. The desktop app checks standard x64 BOA installation folders and lists the simulation and VLoopBack CAN channels that BOA reports. The provider must support OCI CAN 1.4. CAN FD availability depends on the provider.

Each process uses one BOA installation. When the desktop app detects an installed virtual device provider, it uses that installation for all ETAS channels. Otherwise it uses the bundled runtime. To use ES582 and virtual channels simultaneously, choose a BOA installation that provides both. For a custom BOA installation or virtual channels in the CLI, set `ECUBUS_BOA_DIR` to the absolute path of a trusted x64 framework folder before launch, such as `C:\Program Files\ETAS\BOA_V2\Bin\x64\Dll\Framework`. Unset the variable and restart the app to restore the defaults.

Trace shows outgoing frames when BOA accepts them into the transmit queue. Check reception on a second node to verify physical transmission. Incoming timestamps use the controller clock relative to the project.

## Renode

The Renode device is a TCP client for Renode 1.17 or newer. It joins a `CANHub` through `CANExternalControlBus`.

Defaults are host `127.0.0.1`, port `1234`, machine `machine-0`, and bus `sysbus.can_external`. Bitrate is ignored; the simulated controllers own the timing. One channel sees every controller on that hub, so `can0` and `can1` on the same hub share it. An id above `0x7FF` is an extended frame. A payload longer than 8 bytes is CAN FD. Classical CAN controllers drop frames longer than 8 bytes. The API has no remote-frame bit, so only data frames are sent.

The board script has to publish the hub before EcuBus connects:

```
can_external: CAN.CANExternalControlBus @ sysbus
emulation CreateExternalControlServer "server" 1234
connector Connect sysbus.can_external canHub
```

## CANsub

The CANsub device connects to a CSS Electronics [CANsub.2](https://www.csselectronics.com/products/can-fd-usb-interface-ethernet-cansub-2) or [CANsub.4](https://www.csselectronics.com/products/can-bus-interface-usb-ethernet-cansub-4) through its REST API and WebSocket stream, over USB or Ethernet. No driver is needed.

Set `Host` to the device address: `<device id>-usb.local` over USB, or the hostname or IP over Ethernet. `Device` selects the channel (the CANsub.2 has CAN1 and CAN2). The CAN clock is 80 MHz. Timestamps come from the device, and a transmitted frame is reported once the device confirms it. A channel serves one client at a time, so disconnect it in webCAN or other tools first.

## CortexCAN

CortexCAN is a WinUSB (WCID) USB-CAN FD adapter with two CAN FD channels, supported through an in-process native Node-API addon built with `npm run docan`. Windows 10/11 binds `winusb.sys` automatically from the adapter descriptors, so no driver installation is needed.

In the hardware tree choose `CortexCAN` and add either `Ch0` or `Ch1`. The FDCAN kernel clock is fixed at 120 MHz: the nominal and data bit-timing rows set the frequency, sample point (50%-95%) and SJW, and the adapter firmware solves its own prescaler and TSEG from those values. Both channels share one USB handle, so CH0 and CH1 can be opened at the same time — for example, wire them together with a terminated twisted pair for a loopback check. Listen-only mode is supported, and a transmitted frame completes when the adapter returns its TX confirmation timestamp.

EcuBus-Pro desktop builds are available for Windows x64 only (Electron 44 no longer publishes a Windows ia32 runtime), so the desktop app with this addon cannot run on 32-bit Windows. On 32-bit Windows use the x86 build of the standalone CortexCAN Windows SDK/CLI to access the adapter through `cortexcan.dll` / `cortexcan_cli.exe`. The native addon sources compile with the MSVC x86 toolchain; a full `node-gyp --arch=ia32` build requires 32-bit Electron headers and a 32-bit Electron runtime, which Electron 44 does not publish for Windows.

## SLCAN Special

SLCAN is a low-cost open-source solution, with firmware sourced from [canable-fw](https://github.com/normaldotcom/canable-fw), and communication based on USB-ACM. 
> [!NOTE]
> This firmware currently does not provide any ACK/NACK feedback for serial commands.

## GS_USB

Windows/Linux/Mac CAN driver based on usbfs or WinUSB WCID for Geschwister Schneider USB/CAN devices and candleLight USB CAN interfaces.

### Linux gs_usb

Linux kernels 3.7 and above have merged the `gs_usb` driver.
Check if the `gs_usb` module is enabled using 

```bash
lsmod | grep gs_usb
```

If it's not loaded, use 

```bash
sudo modprobe gs_usb
```

To remove it, use 

```bash
sudo rmmod gs_usb
```

Configure automatic loading at startup:

```bash
echo "gs_usb"  | sudo tee /etc/modules-load.d/gs_usb.conf
```

Non-root users require corresponding user group membership.

Use `devadm` to monitor device connections and obtain the precise device path:

```bash
sudo devadm monitor --property
```

Check the device group ownership. Assuming `ttyUSB0` (actual device may vary):

```bash
stat -c "%G" /dev/ttyUSB0
```

- Arch Linux: Should return `uucp`

```bash
sudo usermod -aG uucp $USER
newgrp uucp
```

- Debian/Ubuntu: Should return `dialout`
- Fedora/RHEL: Should return `dialout`

```bash
sudo usermod -aG dialout $USER
newgrp dialout
```

## Device Configuration

For demonstration purposes, we'll use a simulated device. You can configure the baud rate and sample point in the device settings.

![alt text](../../../media/um/can/image.png)

### Baud Rate Setting

The baud rate setting is used to configure the baud rate of the CAN bus.

Click the `Bit Timing` button to open the bit timing configuration window.
![alt text](../../../media/um/can/image-8.png)
![alt text](../../../media/um/can/image-9.png)



## Interactive Mode and Node Scripts

EcuBus-Pro offers two primary methods for CAN communication:

- Interactive Mode supports manual and periodic transmission.
- Node Scripts: For automated communication using custom scripts

![alt text](../../../media/um/can/image-1.png)

### Interactive Mode

Each frame can be configured for periodic transmission or manual triggering (single-shot or key-bound).
![alt text](../../../media/um/can/image-2.png)

Select **Periodic** in the trigger settings, enter the period in milliseconds (minimum 1 ms, up to three decimal places), and start transmission. Editing data or DBC signals updates subsequent frames without restarting the schedule.

All periodic frames on a channel share the same scheduling rule. No priority setting is needed. Before submitting the next download frame, EcuBus-Pro checks the nearest periodic deadline and estimates the bus time needed for frames already in flight and the next frame. If the next frame would overlap that deadline, the scheduler checks again after the periodic transmission. The driver controls frames already queued. CAN arbitration IDs stay unchanged.

If several consecutive gaps are too short for a download frame, the scheduler limits the wait so the transfer can progress. Periodic frames can then arrive late. Reducing their frequency leaves more bandwidth for downloads.

On Windows, PEAK, Vector, Kvaser, ZLG, Toomoss and GS_USB can transmit directly on a C++ thread. SLCAN, CANsub, Renode, simulated channels and Kvaser channels without local TX acknowledgements use a native timer to wake the main process. While `setTxPending` is active, the main process schedules each frame and waits for the script callback before sending. Bus arbitration and device latency affect the observed period. Use hardware timestamps from a second channel to measure it.

On supported Kvaser channels, every periodic task can use an onboard object buffer. If the device cannot accept a task or runs out of buffers, the host schedules that task. Onboard transmissions [produce no local TX_ACK](https://kvaser.com/knowledge-base/will-messages-transmitted-using-the-object-buffers-canobjbuf-show-up-in-my-receive-buffer-if-i-have-tx_ack-turned-on/). Observe them on another physical channel on the same bus.

Scripts can use [startPeriodicCan](../script/script.md#periodic-can-frames) to create and update periodic transmissions.

You can add frames in two ways:

- Manual frame configuration
- Import from DBC database
  ![alt text](../../../media/um/can/image-3.png)

### Node Scripts

Nodes can be configured with UDS capabilities (tester) and custom scripts.
![alt text](../../../media/um/can/image-4.png)

Example script for periodic signal updates:

```typescript
import { setSignal } from 'ECB'
let val = 0
// Update signal value every second
setInterval(() => {
  setSignal('Model3CAN.VCLEFT_liftgateLatchRequest', val++ % 5)
}, 1000)
```

A node script can also run a CANopen device. See [CANopen](./canopen.md).

## Diagnostic Operations

1. **Tester Configuration**

   - Configure addressing
   - Set diagnostic parameters
     ![alt text](../../../media/um/can/image-5.png)

2. **Diagnostic Services**

   - Configure diagnostic services
   - Create schedule tables and sequences
     ![alt text](../../../media/um/can/image-6.png)

3. **Message Monitoring**
   - View transmitted and received messages in the trace window
     ![alt text](../../../media/um/can/image-7.png)

