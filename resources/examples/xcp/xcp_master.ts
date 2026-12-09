/**
 * XCP + A2L Worker API demo script.
 *
 * Demonstrates:
 * 1. Reading A2L metadata, IF_DATA XCP settings, and symbol definitions via the Rust N-API parser.
 * 2. Connecting to the simulated XCP-on-CAN slave using saved connection `xcp_ecu`.
 * 3. Reading a MEASUREMENT and calibrating a CHARACTERISTIC using addresses resolved from A2L.
 * 4. Querying a large real-world A2L file (`4520D30S.a2l`, 12,387 symbols) from a worker script.
 */
import {
  XcpCreateConnection,
  XcpCloseConnection,
  XcpConnect,
  XcpDisconnect,
  XcpGetA2lIfData,
  XcpGetA2lSummary,
  XcpGetA2lSymbol,
  XcpQueryA2lSymbols,
  XcpSetMta,
  XcpShortUpload,
  XcpDownload
} from 'ECB'

Util.Init(async () => {
  // Give the simulated slave node a moment to register its CAN listener
  await new Promise((resolve) => setTimeout(resolve, 200))

  // 1. Inspect the A2L attached to the saved connection `xcp_ecu` (ASAP2_Demo_V161.a2l)
  const summary = await XcpGetA2lSummary('xcp_ecu')
  const mod = summary.modules[0]
  console.log(
    `[xcp_master] A2L project="${summary.projectName}", module="${mod?.name}", ` +
      `measurements=${mod?.measurementCount}, characteristics=${mod?.characteristicCount}, events=${mod?.eventCount}`
  )

  const ifData = await XcpGetA2lIfData('xcp_ecu')
  if (ifData?.can) {
    console.log(
      `[xcp_master] IF_DATA XCP_ON_CAN: master=0x${ifData.can.canIdMaster?.toString(16)}, ` +
        `slave=0x${ifData.can.canIdSlave?.toString(16)}, events=${ifData.events.map((e) => e.name).join(', ')}`
    )
  }

  // 2. Look up exact measurement & characteristic addresses from A2L
  const meas = await XcpGetA2lSymbol('xcp_ecu', 'ASAM.M.SCALAR.UBYTE.IDENTICAL')
  const cal = await XcpGetA2lSymbol('xcp_ecu', 'ASAM.C.SCALAR.UWORD.IDENTICAL')
  if (!meas || meas.address == null || !cal || cal.address == null) {
    throw new Error('Expected demo symbols were not found in ASAP2_Demo_V161.a2l')
  }
  console.log(
    `[xcp_master] Resolved ${meas.name} @ 0x${meas.address.toString(16)} (${meas.dataType}), ` +
      `${cal.name} @ 0x${cal.address.toString(16)} (${cal.dataType})`
  )

  // 3. Open the saved XCP connection and read/write those symbols
  const handle = await XcpCreateConnection('xcp_ecu')
  try {
    const info = await XcpConnect(handle)
    console.log(
      `[xcp_master] Connected to slave: MAX_CTO=${info.maxCto}, MAX_DTO=${info.maxDto}, ` +
        `calpag=${info.resource.calpag}, daq=${info.resource.daq}`
    )

    // Read measurement at its A2L address
    const measBytes = await XcpShortUpload(
      handle,
      meas.size ?? 1,
      meas.address,
      meas.ecuAddressExtension
    )
    console.log(`[xcp_master] Read ${meas.name} = ${measBytes[0]}`)

    // Read initial characteristic value (UWORD little-endian)
    const beforeBytes = await XcpShortUpload(
      handle,
      cal.size ?? 2,
      cal.address,
      cal.ecuAddressExtension
    )
    const beforeVal = Buffer.from(beforeBytes).readUInt16LE(0)
    console.log(`[xcp_master] Initial ${cal.name} = ${beforeVal}`)

    // Calibrate characteristic to 1234 (0x04D2) using SET_MTA + DOWNLOAD
    const newVal = 1234
    const buf = Buffer.alloc(2)
    buf.writeUInt16LE(newVal, 0)
    await XcpSetMta(handle, cal.address, cal.ecuAddressExtension)
    await XcpDownload(handle, buf)

    // Read back to verify
    const afterBytes = await XcpShortUpload(
      handle,
      cal.size ?? 2,
      cal.address,
      cal.ecuAddressExtension
    )
    const afterVal = Buffer.from(afterBytes).readUInt16LE(0)
    console.log(`[xcp_master] Updated ${cal.name} = ${afterVal}`)

    await XcpDisconnect(handle)
  } finally {
    await XcpCloseConnection(handle)
  }

  // 4. Query the large real-world A2L file (4520D30S.a2l, 12,387 symbols) via Rust N-API
  const t0 = Date.now()
  const largeSummary = await XcpGetA2lSummary('xcp_large_a2l')
  const largeMod = largeSummary.modules[0]
  const matches = await XcpQueryA2lSymbols('xcp_large_a2l', {
    query: 'TCO',
    kind: 'measurement',
    limit: 5
  })
  console.log(
    `[xcp_master] Large A2L "${largeSummary.projectName}" (${largeMod?.measurementCount} meas, ` +
      `${largeMod?.characteristicCount} char, ${largeMod?.axisPtsCount} axis) queried in ${Date.now() - t0} ms; ` +
      `matched ${matches.total} symbols for "TCO": ${matches.items.map((i) => i.name).join(', ')}`
  )
})
