# Replay

## Overview

**Replay** plays recorded CAN, CAN FD, and LIN traffic according to the timestamps in the log.
This is useful for:

- **Debugging** complex issues that are hard to reproduce live.
- **Analysis** of diagnostic sessions and network behavior.
- **Demonstrations** and training without needing a real vehicle or bench.

> To browse a file without playing it, drop it into [Trace](../trace/trace.md). Viewing a LIN log in Trace requires no hardware.

![Replay toolbar](../../../media/um/replay/replay.gif)

## Offline replay

Replay delivers records to the application through the mapped device. It does not transmit the recorded frames on the physical bus. You can use a simulated CAN device. LIN replay requires a LIN device that the project can open.

## Supported File Formats

- **`.asc`** supports CAN, CAN FD and LIN, including mixed logs recorded by Logger.
- **`.blf`** supports CAN and CAN FD.

## Opening a Replay

1. Open the **Network** view.
2. Add **Replay** node.
3. Select the log file, assign devices in **Connected**, and configure **Channel Map**.
4. Enable the Replay node, start the measurement, then click **Play** on the Replay node.


![Network replay view](../../../media/um/replay/net.png)



## Replay Configuration

The **Replay Configuration** panel lets you fine‑tune how the replay behaves:

- **File selection**: Choose an ASC or BLF file.
- **Speed factor (`speedFactor`)**: Controls how fast frames are played relative to the original timestamps.  
  - `1.0`: normal speed (default).  
  - `> 1.0`: faster than real time (e.g. `2.0` = 2×).  
  - `< 1.0`: slower than real time (e.g. `0.5` = half speed).  
  - `0`: play as fast as possible, ignoring real-time delays.
- **Repeat count (`repeatCount`)**: Number of times the log is replayed.  
  - `1`: play once (default).  
  - `N > 1`: play the entire file N times.  
  - `0`: loop continuously until you manually stop the replay.


![Replay configuration](../../../media/um/replay/config.png)

### Channel Map

Map each log channel to one or more devices of the same bus type. For example, map `Li` or `L1` to channel `1` and `L2` to channel `2`. If both CAN and LIN use channel `1`, select both devices in the same row. Each device receives only records for its bus.

![Replay channel map](../../../media/um/replay/map.png)

Typical use cases include:

- Mapping different ASC channels to different CAN interfaces in your project.
- Replaying a multi-channel log into a subset of devices for focused analysis or testing.



