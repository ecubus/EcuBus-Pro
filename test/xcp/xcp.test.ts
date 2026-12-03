/**
 * XCP protocol / master tests.
 *
 * The byte-level expectations are ported from the test suite of the mature
 * open-source XCP master pyXCP (https://github.com/christoph2/pyxcp,
 * pyxcp/tests/test_master.py). pyXCP's `_mock_send` assertions include the
 * 4-byte XCP-on-Ethernet header (LEN[2] + CTR[2]); here we compare against the
 * raw XCP packet only (the header is a transport concern), so every expectation
 * below equals the pyXCP vector with its first 4 header bytes removed.
 */
import { describe, it, expect } from 'vitest'
import * as P from 'src/main/xcp/xcpProtocol'
import { ByteOrder, ChecksumType } from 'src/main/xcp/xcpProtocol'
import { XcpMaster, XcpTransport } from 'src/main/xcp/xcpMaster'
import { decodeEthDatagram, encodeEthPacket } from 'src/main/xcp/xcpUdp'

const hex = (s: string): Buffer => Buffer.from(s.replace(/\s+/g, ''), 'hex')
const bytes = (arr: number[]): Buffer => Buffer.from(arr)

/** In-memory transport: records requests and replays queued responses. */
class MockTransport implements XcpTransport {
  sent: Buffer[] = []
  requests: Buffer[] = []
  sends: Buffer[] = []
  private responses: Buffer[] = []

  pushResponse(packet: string | number[]): void {
    this.responses.push(typeof packet === 'string' ? hex(packet) : bytes(packet))
  }
  get last(): Buffer {
    return this.sent[this.sent.length - 1]
  }
  async request(request: Buffer): Promise<Buffer> {
    this.sent.push(request)
    this.requests.push(request)
    const r = this.responses.shift()
    if (!r) throw new Error('MockTransport: no response queued')
    return r
  }
  async send(request: Buffer): Promise<void> {
    this.sent.push(request)
    this.sends.push(request)
  }
  close(): void {}
}

/** Default CONNECT response used across pyXCP tests (INTEL byte order). */
const DEFAULT_CONNECT_RESPONSE = 'FF 1D C0 FF DC 05 01 01'

function connectedMaster(): { master: XcpMaster; mock: MockTransport } {
  const mock = new MockTransport()
  const master = new XcpMaster(mock)
  return { master, mock }
}

describe('XCP-on-Ethernet framing', () => {
  it('packs and splits a datagram of two packets', () => {
    const a = encodeEthPacket(1, Buffer.from([0xff, 0x01]))
    const b = encodeEthPacket(2, Buffer.from([0xfd, 0x00]))
    const packets = decodeEthDatagram(Buffer.concat([a, b]))
    expect(packets.map((p) => Array.from(p))).toEqual([
      [0xff, 0x01],
      [0xfd, 0x00]
    ])
  })

  it('skips zero padding up to the next 4-byte header', () => {
    const head = Buffer.alloc(5)
    head.writeUInt16LE(1, 0)
    head.writeUInt16LE(1, 2)
    head[4] = 0xff
    const datagram = Buffer.concat([
      head,
      Buffer.from([0, 0, 0]),
      encodeEthPacket(2, Buffer.from([0xfe]))
    ])
    expect(decodeEthDatagram(datagram).map((p) => p[0])).toEqual([0xff, 0xfe])
  })
})

describe('XCP protocol codec — command builders', () => {
  it('CONNECT', () => {
    expect(P.buildConnect(0)).toEqual(bytes([0xff, 0x00]))
  })
  it('DISCONNECT', () => {
    expect(P.buildDisconnect()).toEqual(bytes([0xfe]))
  })
  it('GET_STATUS', () => {
    expect(P.buildGetStatus()).toEqual(bytes([0xfd]))
  })
  it('SYNCH', () => {
    expect(P.buildSynch()).toEqual(bytes([0xfc]))
  })
  it('GET_COMM_MODE_INFO', () => {
    expect(P.buildGetCommModeInfo()).toEqual(bytes([0xfb]))
  })
  it('GET_VERSION', () => {
    expect(P.buildGetVersion()).toEqual(bytes([0xc0, 0x00]))
  })
  it('GET_ID', () => {
    expect(P.buildGetId(0x01)).toEqual(bytes([0xfa, 0x01]))
  })
  it('SET_REQUEST (session id is MSB-first)', () => {
    expect(P.buildSetRequest(0x15, 0x1234)).toEqual(bytes([0xf9, 0x15, 0x12, 0x34]))
  })
  it('GET_SEED', () => {
    expect(P.buildGetSeed(0x00, 0x00)).toEqual(bytes([0xf8, 0x00, 0x00]))
  })
  it('UNLOCK', () => {
    expect(P.buildUnlock(0x04, [0x12, 0x34, 0x56, 0x78])).toEqual(
      bytes([0xf7, 0x04, 0x12, 0x34, 0x56, 0x78])
    )
  })
  it('SET_MTA', () => {
    expect(P.buildSetMta(0x12345678, 0x55)).toEqual(
      bytes([0xf6, 0x00, 0x00, 0x55, 0x78, 0x56, 0x34, 0x12])
    )
  })
  it('UPLOAD', () => {
    expect(P.buildUpload(8)).toEqual(bytes([0xf5, 0x08]))
  })
  it('SHORT_UPLOAD', () => {
    expect(P.buildShortUpload(8, 0xcafebabe, 1)).toEqual(
      bytes([0xf4, 0x08, 0x00, 0x01, 0xbe, 0xba, 0xfe, 0xca])
    )
  })
  it('BUILD_CHECKSUM', () => {
    expect(P.buildBuildChecksum(1024)).toEqual(
      bytes([0xf3, 0x00, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00])
    )
  })
  it('USER_CMD', () => {
    expect(P.buildUserCmd(0x55, [0xbe, 0xef])).toEqual(bytes([0xf1, 0x55, 0xbe, 0xef]))
  })
  it('TRANSPORT_LAYER_CMD', () => {
    expect(P.buildTransportLayerCmd(0x55, [0xbe, 0xef])).toEqual(bytes([0xf2, 0x55, 0xbe, 0xef]))
  })

  it('DOWNLOAD', () => {
    expect(P.buildDownload([0xca, 0xfe, 0xba, 0xbe])).toEqual(
      bytes([0xf0, 0x04, 0xca, 0xfe, 0xba, 0xbe])
    )
  })
  it('DOWNLOAD_NEXT', () => {
    expect(P.buildDownloadNext(42, [0xca, 0xfe, 0xba, 0xbe])).toEqual(
      bytes([0xef, 42, 0xca, 0xfe, 0xba, 0xbe])
    )
  })
  it('DOWNLOAD_MAX', () => {
    expect(P.buildDownloadMax([0xca, 0xfe, 0xba, 0xbe])).toEqual(
      bytes([0xee, 0xca, 0xfe, 0xba, 0xbe])
    )
  })
  it('SHORT_DOWNLOAD', () => {
    expect(P.buildShortDownload(0x12345678, 0x55, [0xca, 0xfe, 0xba, 0xbe])).toEqual(
      bytes([0xed, 0x04, 0x00, 0x55, 0x78, 0x56, 0x34, 0x12, 0xca, 0xfe, 0xba, 0xbe])
    )
  })
  it('MODIFY_BITS', () => {
    expect(P.buildModifyBits(0xff, 0x1234, 0xabcd)).toEqual(
      bytes([0xec, 0xff, 0x34, 0x12, 0xcd, 0xab])
    )
  })
  it('SET_CAL_PAGE', () => {
    expect(P.buildSetCalPage(0x03, 0x12, 0x34)).toEqual(bytes([0xeb, 0x03, 0x12, 0x34]))
  })
  it('GET_CAL_PAGE', () => {
    expect(P.buildGetCalPage(0x02, 0x44)).toEqual(bytes([0xea, 0x02, 0x44]))
  })
  it('GET_PAG_PROCESSOR_INFO', () => {
    expect(P.buildGetPagProcessorInfo()).toEqual(bytes([0xe9]))
  })
  it('GET_SEGMENT_INFO', () => {
    expect(P.buildGetSegmentInfo(0, 5, 1, 0)).toEqual(bytes([0xe8, 0x00, 0x05, 0x01, 0x00]))
  })
  it('GET_PAGE_INFO', () => {
    expect(P.buildGetPageInfo(0x12, 0x34)).toEqual(bytes([0xe7, 0x00, 0x12, 0x34]))
  })
  it('SET_SEGMENT_MODE', () => {
    expect(P.buildSetSegmentMode(0x01, 0x23)).toEqual(bytes([0xe6, 0x01, 0x23]))
  })
  it('GET_SEGMENT_MODE', () => {
    expect(P.buildGetSegmentMode(0x23)).toEqual(bytes([0xe5, 0x00, 0x23]))
  })
  it('COPY_CAL_PAGE', () => {
    expect(P.buildCopyCalPage(0x12, 0x34, 0x56, 0x78)).toEqual(
      bytes([0xe4, 0x12, 0x34, 0x56, 0x78])
    )
  })

  it('SET_DAQ_PTR', () => {
    expect(P.buildSetDaqPtr(2, 3, 4)).toEqual(bytes([0xe2, 0x00, 0x02, 0x00, 0x03, 0x04]))
  })
  it('WRITE_DAQ', () => {
    expect(P.buildWriteDaq(31, 15, 1, 0x12345678)).toEqual(
      bytes([0xe1, 0x1f, 0x0f, 0x01, 0x78, 0x56, 0x34, 0x12])
    )
  })
  it('SET_DAQ_LIST_MODE', () => {
    expect(P.buildSetDaqListMode(0x3b, 256, 512, 1, 0xff)).toEqual(
      bytes([0xe0, 0x3b, 0x00, 0x01, 0x00, 0x02, 0x01, 0xff])
    )
  })
  it('START_STOP_DAQ_LIST', () => {
    expect(P.buildStartStopDaqList(1, 512)).toEqual(bytes([0xde, 0x01, 0x00, 0x02]))
  })
  it('START_STOP_SYNCH', () => {
    expect(P.buildStartStopSynch(3)).toEqual(bytes([0xdd, 0x03]))
  })
  it('READ_DAQ', () => {
    expect(P.buildReadDaq()).toEqual(bytes([0xdb]))
  })
  it('GET_DAQ_CLOCK', () => {
    expect(P.buildGetDaqClock()).toEqual(bytes([0xdc]))
  })
  it('GET_DAQ_LIST_MODE', () => {
    expect(P.buildGetDaqListMode(256)).toEqual(bytes([0xdf, 0x00, 0x00, 0x01]))
  })
  it('GET_DAQ_EVENT_INFO', () => {
    expect(P.buildGetDaqEventInfo(256)).toEqual(bytes([0xd7, 0x00, 0x00, 0x01]))
  })
  it('CLEAR_DAQ_LIST', () => {
    expect(P.buildClearDaqList(256)).toEqual(bytes([0xe3, 0x00, 0x00, 0x01]))
  })
  it('GET_DAQ_LIST_INFO', () => {
    expect(P.buildGetDaqListInfo(256)).toEqual(bytes([0xd8, 0x00, 0x00, 0x01]))
  })
  it('FREE_DAQ', () => {
    expect(P.buildFreeDaq()).toEqual(bytes([0xd6]))
  })
  it('ALLOC_DAQ', () => {
    expect(P.buildAllocDaq(258)).toEqual(bytes([0xd5, 0x00, 0x02, 0x01]))
  })
  it('ALLOC_ODT', () => {
    expect(P.buildAllocOdt(258, 3)).toEqual(bytes([0xd4, 0x00, 0x02, 0x01, 0x03]))
  })
  it('ALLOC_ODT_ENTRY', () => {
    expect(P.buildAllocOdtEntry(258, 3, 4)).toEqual(bytes([0xd3, 0x00, 0x02, 0x01, 0x03, 0x04]))
  })
  it('WRITE_DAQ_MULTIPLE', () => {
    expect(
      P.buildWriteDaqMultiple([
        { bitOffset: 1, size: 2, address: 3, addressExt: 4 },
        { bitOffset: 5, size: 6, address: 0x12345678, addressExt: 7 }
      ])
    ).toEqual(
      bytes([
        0xc7, 0x02, 0x01, 0x02, 0x03, 0x00, 0x00, 0x00, 0x04, 0x00, 0x05, 0x06, 0x78, 0x56, 0x34,
        0x12, 0x07, 0x00
      ])
    )
  })

  it('PROGRAM_START', () => {
    expect(P.buildProgramStart()).toEqual(bytes([0xd2]))
  })
  it('PROGRAM_CLEAR', () => {
    expect(P.buildProgramClear(0x00, 0xa0000100)).toEqual(
      bytes([0xd1, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0xa0])
    )
  })
  it('PROGRAM', () => {
    expect(P.buildProgram(4, [0x01, 0x02, 0x03, 0x04])).toEqual(
      bytes([0xd0, 0x04, 0x01, 0x02, 0x03, 0x04])
    )
  })
  it('PROGRAM_RESET', () => {
    expect(P.buildProgramReset()).toEqual(bytes([0xcf]))
  })
  it('GET_SECTOR_INFO', () => {
    expect(P.buildGetSectorInfo(0, 0x12)).toEqual(bytes([0xcd, 0x00, 0x12]))
  })
  it('PROGRAM_PREPARE', () => {
    expect(P.buildProgramPrepare(0x1234)).toEqual(bytes([0xcc, 0x00, 0x34, 0x12]))
  })
  it('PROGRAM_FORMAT', () => {
    expect(P.buildProgramFormat(0x81, 0x82, 0x83, 0x01)).toEqual(
      bytes([0xcb, 0x81, 0x82, 0x83, 0x01])
    )
  })
  it('PROGRAM_NEXT', () => {
    expect(P.buildProgramNext(4, [0x01, 0x02, 0x03, 0x04])).toEqual(
      bytes([0xca, 0x04, 0x01, 0x02, 0x03, 0x04])
    )
  })
  it('PROGRAM_MAX', () => {
    expect(P.buildProgramMax([0x01, 0x02, 0x03, 0x04])).toEqual(
      bytes([0xc9, 0x01, 0x02, 0x03, 0x04])
    )
  })
  it('PROGRAM_VERIFY', () => {
    expect(P.buildProgramVerify(0x01, 0x0004, 0xcafebabe)).toEqual(
      bytes([0xc8, 0x01, 0x04, 0x00, 0xbe, 0xba, 0xfe, 0xca])
    )
  })
})

describe('XCP protocol codec — response parsers', () => {
  it('CONNECT response (INTEL)', () => {
    const r = P.parseConnectResponse(hex(DEFAULT_CONNECT_RESPONSE))
    expect(r.maxCto).toBe(255)
    expect(r.maxDto).toBe(1500)
    expect(r.protocolLayerVersion).toBe(1)
    expect(r.transportLayerVersion).toBe(1)
    expect(r.resource).toEqual({ calpag: true, daq: true, stim: true, pgm: true, dbg: false })
    expect(r.commModeBasic.optional).toBe(true)
    expect(r.commModeBasic.slaveBlockMode).toBe(true)
    expect(r.commModeBasic.addressGranularity).toBe(P.AddressGranularity.BYTE)
    expect(r.commModeBasic.byteOrder).toBe(ByteOrder.INTEL)
  })

  it('GET_STATUS response (all clear)', () => {
    const r = P.parseGetStatusResponse(hex('FF 00 1D FF 00 00'))
    expect(r.sessionConfigurationId).toBe(0)
    expect(r.sessionStatus).toEqual({
      storeCalRequest: false,
      storeDaqRequest: false,
      clearDaqRequest: false,
      daqRunning: false,
      resume: false
    })
    expect(r.resourceProtectionStatus).toEqual({ calpag: true, daq: true, stim: true, pgm: true })
  })

  it('GET_STATUS response (with flags + session id)', () => {
    const r = P.parseGetStatusResponse(hex('FF 09 1D 00 34 12'))
    expect(r.sessionStatus.storeCalRequest).toBe(true)
    expect(r.sessionStatus.clearDaqRequest).toBe(true)
    expect(r.sessionStatus.storeDaqRequest).toBe(false)
    expect(r.sessionConfigurationId).toBe(0x1234)
  })

  it('GET_COMM_MODE_INFO response', () => {
    const r = P.parseGetCommModeInfoResponse(hex('FF 00 01 FF 02 00 00 19'))
    expect(r.commModeOptional.masterBlockMode).toBe(true)
    expect(r.commModeOptional.interleavedMode).toBe(false)
    expect(r.maxBs).toBe(2)
    expect(r.minSt).toBe(0)
    expect(r.queueSize).toBe(0)
    expect(r.xcpDriverVersionNumber).toBe(25)
  })

  it('GET_VERSION response', () => {
    const r = P.parseGetVersionResponse(hex('FF 00 01 05 01 04'))
    expect(r).toEqual({ protocolMajor: 1, protocolMinor: 5, transportMajor: 1, transportMinor: 4 })
  })

  it('GET_ID response', () => {
    const r = P.parseGetIdResponse(hex('FF 00 01 FF 06 00 00 00'))
    expect(r).toEqual({ mode: 0, length: 6 })
  })

  it('GET_SEED response', () => {
    const r = P.parseGetSeedResponse(hex('FF 04 12 34 56 78'))
    expect(r).toEqual({ length: 4, seed: [0x12, 0x34, 0x56, 0x78] })
  })

  it('UNLOCK response', () => {
    const r = P.parseUnlockResponse(hex('FF 10'))
    expect(r).toEqual({ calpag: false, daq: false, stim: false, pgm: true })
  })

  it('BUILD_CHECKSUM response', () => {
    const r = P.parseBuildChecksumResponse(hex('FF 09 00 00 04 05 06 07'))
    expect(r.checksumType).toBe(ChecksumType.XCP_CRC_32)
    expect(r.checksum).toBe(0x07060504)
  })

  it('GET_CAL_PAGE response', () => {
    expect(P.parseGetCalPageResponse(hex('FF 00 00 55'))).toBe(0x55)
  })

  it('START_STOP_DAQ_LIST response', () => {
    expect(P.parseStartStopDaqListResponse(hex('FF 00')).firstPid).toBe(0)
  })

  it('GET_DAQ_CLOCK response', () => {
    expect(P.parseGetDaqClockResponse(hex('FF 00 03 04 78 56 34 12'))).toBe(0x12345678)
  })

  it('ERR response raises XcpError', () => {
    expect(() => P.checkResponse(hex('FE 20'))).toThrowError(P.XcpError)
    try {
      P.checkResponse(hex('FE 22'))
    } catch (e) {
      expect((e as P.XcpError).code).toBe(P.XcpErrorCode.ERR_OUT_OF_RANGE)
    }
  })
})

describe('XcpMaster — end-to-end command flow over a mock transport', () => {
  it('connect negotiates slave properties', async () => {
    const { master, mock } = connectedMaster()
    mock.pushResponse(DEFAULT_CONNECT_RESPONSE)
    const res = await master.connect()
    expect(mock.last).toEqual(bytes([0xff, 0x00]))
    expect(res.maxCto).toBe(255)
    expect(res.maxDto).toBe(1500)
    expect(master.slaveProperties.byteOrder).toBe(ByteOrder.INTEL)
    expect(master.slaveProperties.maxCto).toBe(255)
    expect(master.slaveProperties.maxDto).toBe(1500)
  })

  it('getVersion', async () => {
    const { master, mock } = connectedMaster()
    mock.pushResponse(DEFAULT_CONNECT_RESPONSE)
    await master.connect()
    mock.pushResponse('FF 00 01 05 01 04')
    const res = await master.getVersion()
    expect(mock.last).toEqual(bytes([0xc0, 0x00]))
    expect(res).toEqual({
      protocolMajor: 1,
      protocolMinor: 5,
      transportMajor: 1,
      transportMinor: 4
    })
  })

  it('getId + upload identifier', async () => {
    const { master, mock } = connectedMaster()
    mock.pushResponse(DEFAULT_CONNECT_RESPONSE)
    await master.connect()

    mock.pushResponse('FF 00 01 FF 06 00 00 00')
    const gid = await master.getId(0x01)
    expect(mock.last).toEqual(bytes([0xfa, 0x01]))
    expect(gid).toEqual({ mode: 0, length: 6 })

    mock.pushResponse('FF 58 43 50 73 69 6D')
    const data = await master.upload(gid.length)
    expect(mock.last).toEqual(bytes([0xf5, 0x06]))
    expect(data.toString('latin1')).toBe('XCPsim')
  })

  it('setMta', async () => {
    const { master, mock } = connectedMaster()
    mock.pushResponse(DEFAULT_CONNECT_RESPONSE)
    await master.connect()
    mock.pushResponse('FF')
    await master.setMta(0x12345678, 0x55)
    expect(mock.last).toEqual(bytes([0xf6, 0x00, 0x00, 0x55, 0x78, 0x56, 0x34, 0x12]))
  })

  it('shortUpload', async () => {
    const { master, mock } = connectedMaster()
    mock.pushResponse(DEFAULT_CONNECT_RESPONSE)
    await master.connect()
    mock.pushResponse('FF 01 02 03 04 05 06 07 08')
    const data = await master.shortUpload(8, 0xcafebabe, 1)
    expect(mock.last).toEqual(bytes([0xf4, 0x08, 0x00, 0x01, 0xbe, 0xba, 0xfe, 0xca]))
    expect(Array.from(data)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  })

  it('buildChecksum', async () => {
    const { master, mock } = connectedMaster()
    mock.pushResponse(DEFAULT_CONNECT_RESPONSE)
    await master.connect()
    mock.pushResponse('FF 09 00 00 04 05 06 07')
    const res = await master.buildChecksum(1024)
    expect(mock.last).toEqual(bytes([0xf3, 0x00, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00]))
    expect(res.checksumType).toBe(ChecksumType.XCP_CRC_32)
    expect(res.checksum).toBe(0x07060504)
  })

  it('getSeed + unlock', async () => {
    const { master, mock } = connectedMaster()
    mock.pushResponse(DEFAULT_CONNECT_RESPONSE)
    await master.connect()

    mock.pushResponse('FF 04 12 34 56 78')
    const seed = await master.getSeed(0x00, 0x00)
    expect(mock.last).toEqual(bytes([0xf8, 0x00, 0x00]))
    expect(seed).toEqual({ length: 4, seed: [0x12, 0x34, 0x56, 0x78] })

    mock.pushResponse('FF 10')
    const prot = await master.unlock(0x04, [0x12, 0x34, 0x56, 0x78])
    expect(mock.last).toEqual(bytes([0xf7, 0x04, 0x12, 0x34, 0x56, 0x78]))
    expect(prot).toEqual({ calpag: false, daq: false, stim: false, pgm: true })
  })

  it('download / shortDownload / modifyBits', async () => {
    const { master, mock } = connectedMaster()
    mock.pushResponse(DEFAULT_CONNECT_RESPONSE)
    await master.connect()

    mock.pushResponse('FF')
    await master.download([0xca, 0xfe, 0xba, 0xbe])
    expect(mock.last).toEqual(bytes([0xf0, 0x04, 0xca, 0xfe, 0xba, 0xbe]))

    mock.pushResponse('FF')
    await master.shortDownload(0x12345678, 0x55, [0xca, 0xfe, 0xba, 0xbe])
    expect(mock.last).toEqual(
      bytes([0xed, 0x04, 0x00, 0x55, 0x78, 0x56, 0x34, 0x12, 0xca, 0xfe, 0xba, 0xbe])
    )

    mock.pushResponse('FF')
    await master.modifyBits(0xff, 0x1234, 0xabcd)
    expect(mock.last).toEqual(bytes([0xec, 0xff, 0x34, 0x12, 0xcd, 0xab]))
  })

  it('DAQ configuration sequence', async () => {
    const { master, mock } = connectedMaster()
    mock.pushResponse(DEFAULT_CONNECT_RESPONSE)
    await master.connect()

    mock.pushResponse('FF')
    await master.setDaqPtr(2, 3, 4)
    expect(mock.last).toEqual(bytes([0xe2, 0x00, 0x02, 0x00, 0x03, 0x04]))

    mock.pushResponse('FF')
    await master.writeDaq(31, 15, 1, 0x12345678)
    expect(mock.last).toEqual(bytes([0xe1, 0x1f, 0x0f, 0x01, 0x78, 0x56, 0x34, 0x12]))

    mock.pushResponse('FF')
    await master.setDaqListMode(0x3b, 256, 512, 1, 0xff)
    expect(mock.last).toEqual(bytes([0xe0, 0x3b, 0x00, 0x01, 0x00, 0x02, 0x01, 0xff]))

    mock.pushResponse('FF 00')
    const ss = await master.startStopDaqList(1, 512)
    expect(mock.last).toEqual(bytes([0xde, 0x01, 0x00, 0x02]))
    expect(ss.firstPid).toBe(0)

    mock.pushResponse('FF')
    await master.startStopSynch(3)
    expect(mock.last).toEqual(bytes([0xdd, 0x03]))

    mock.pushResponse('FF 00 03 04 78 56 34 12')
    const ts = await master.getDaqClock()
    expect(mock.last).toEqual(bytes([0xdc]))
    expect(ts).toBe(0x12345678)
  })

  it('PGM sequence', async () => {
    const { master, mock } = connectedMaster()
    mock.pushResponse(DEFAULT_CONNECT_RESPONSE)
    await master.connect()

    mock.pushResponse('FF 00 01 08 2A FF 55')
    await master.programStart()
    expect(mock.last).toEqual(bytes([0xd2]))

    mock.pushResponse('FF')
    await master.programClear(0x00, 0xa0000100)
    expect(mock.last).toEqual(bytes([0xd1, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0xa0]))

    mock.pushResponse('FF')
    await master.program(4, [0x01, 0x02, 0x03, 0x04])
    expect(mock.last).toEqual(bytes([0xd0, 0x04, 0x01, 0x02, 0x03, 0x04]))

    mock.pushResponse('FF')
    await master.programReset()
    expect(mock.last).toEqual(bytes([0xcf]))

    mock.pushResponse('FF')
    await master.programVerify(0x01, 0x0004, 0xcafebabe)
    expect(mock.last).toEqual(bytes([0xc8, 0x01, 0x04, 0x00, 0xbe, 0xba, 0xfe, 0xca]))
  })

  it('shortUpload drops CAN-FD padding past the requested element count', async () => {
    const { master, mock } = connectedMaster()
    mock.pushResponse(DEFAULT_CONNECT_RESPONSE)
    await master.connect()
    mock.pushResponse('FF 11 22 33 44 00 00 00 00 00 00 00')
    const data = await master.shortUpload(4, 0x1000, 0)
    expect(Array.from(data)).toEqual([0x11, 0x22, 0x33, 0x44])
  })

  it('getId keeps inline identification bytes when mode bit 0 is set', async () => {
    const { master, mock } = connectedMaster()
    mock.pushResponse(DEFAULT_CONNECT_RESPONSE)
    await master.connect()
    mock.pushResponse('FF 01 00 00 05 00 00 00 58 43 50 73 69')
    const id = await master.readId(0)
    expect(id).toEqual({ mode: 1, length: 5, data: [0x58, 0x43, 0x50, 0x73, 0x69] })
    expect(mock.sent).toHaveLength(2)
  })

  it('GET_DAQ_CLOCK extended 64-bit format keeps a safe integer', () => {
    const packet = Buffer.alloc(14)
    packet[0] = 0xff
    packet[1] = 0x00
    packet[2] = 0x18
    packet[3] = 0x02
    packet.writeUInt32LE(0x89abcdef, 4)
    packet.writeUInt32LE(0x1, 8)
    expect(P.parseGetDaqClockResponse(packet)).toBe(0x189abcdef)
  })

  it('propagates slave ERR responses as XcpError', async () => {
    const { master, mock } = connectedMaster()
    mock.pushResponse(DEFAULT_CONNECT_RESPONSE)
    await master.connect()
    mock.pushResponse('FE 22') // ERR_OUT_OF_RANGE
    await expect(master.upload(8)).rejects.toBeInstanceOf(P.XcpError)
  })

  it('close() and programReset() set connected to false', async () => {
    const { master, mock } = connectedMaster()
    mock.pushResponse(DEFAULT_CONNECT_RESPONSE)
    await master.connect()
    expect(master.connected).toBe(true)

    mock.pushResponse('FF')
    await master.programReset()
    expect(master.connected).toBe(false)

    mock.pushResponse(DEFAULT_CONNECT_RESPONSE)
    await master.connect()
    expect(master.connected).toBe(true)
    master.close()
    expect(master.connected).toBe(false)
  })
})

describe('XCP protocol codec & master — Motorola (big-endian) byte order', () => {
  it('encodes multi-byte command fields in Motorola order', () => {
    expect(P.buildSetMta(0x12345678, 0x55, ByteOrder.MOTOROLA)).toEqual(
      bytes([0xf6, 0x00, 0x00, 0x55, 0x12, 0x34, 0x56, 0x78])
    )
    expect(P.buildShortUpload(4, 0xcafebabe, 1, ByteOrder.MOTOROLA)).toEqual(
      bytes([0xf4, 0x04, 0x00, 0x01, 0xca, 0xfe, 0xba, 0xbe])
    )
    expect(P.buildShortDownload(0x12345678, 2, [0xaa, 0xbb], ByteOrder.MOTOROLA)).toEqual(
      bytes([0xed, 0x02, 0x00, 0x02, 0x12, 0x34, 0x56, 0x78, 0xaa, 0xbb])
    )
    expect(P.buildBuildChecksum(0x00010203, ByteOrder.MOTOROLA)).toEqual(
      bytes([0xf3, 0x00, 0x00, 0x00, 0x00, 0x01, 0x02, 0x03])
    )
    expect(P.buildModifyBits(3, 0x1234, 0xabcd, ByteOrder.MOTOROLA)).toEqual(
      bytes([0xec, 0x03, 0x12, 0x34, 0xab, 0xcd])
    )
    expect(P.buildSetDaqPtr(0x0102, 3, 4, ByteOrder.MOTOROLA)).toEqual(
      bytes([0xe2, 0x00, 0x01, 0x02, 0x03, 0x04])
    )
    expect(P.buildWriteDaq(0xff, 4, 0, 0x12345678, ByteOrder.MOTOROLA)).toEqual(
      bytes([0xe1, 0xff, 0x04, 0x00, 0x12, 0x34, 0x56, 0x78])
    )
    expect(P.buildProgramClear(0, 0xa0000100, ByteOrder.MOTOROLA)).toEqual(
      bytes([0xd1, 0x00, 0x00, 0x00, 0xa0, 0x00, 0x01, 0x00])
    )
    expect(P.buildProgramVerify(1, 0x0004, 0xcafebabe, ByteOrder.MOTOROLA)).toEqual(
      bytes([0xc8, 0x01, 0x00, 0x04, 0xca, 0xfe, 0xba, 0xbe])
    )
  })

  it('parses responses in Motorola byte order, including 64-bit GET_DAQ_CLOCK', () => {
    // commModeBasic = 0xC1 -> optional=1, slaveBlockMode=1, AG=BYTE, byteOrder=MOTOROLA
    // maxDto = 0x05DC = 1500 in big-endian
    const conn = P.parseConnectResponse(hex('FF 1D C1 FF 05 DC 01 01'))
    expect(conn.commModeBasic.byteOrder).toBe(ByteOrder.MOTOROLA)
    expect(conn.maxDto).toBe(1500)

    const status = P.parseGetStatusResponse(hex('FF 00 00 00 12 34'), ByteOrder.MOTOROLA)
    expect(status.sessionConfigurationId).toBe(0x1234)

    const gid = P.parseGetIdResponse(hex('FF 00 00 00 00 00 00 06'), ByteOrder.MOTOROLA)
    expect(gid).toEqual({ mode: 0, length: 6 })

    const csum = P.parseBuildChecksumResponse(hex('FF 09 00 00 04 05 06 07'), ByteOrder.MOTOROLA)
    expect(csum.checksum).toBe(0x04050607)

    // 32-bit GET_DAQ_CLOCK Motorola
    expect(P.parseGetDaqClockResponse(hex('FF 00 00 00 12 34 56 78'), ByteOrder.MOTOROLA)).toBe(
      0x12345678
    )

    // 64-bit GET_DAQ_CLOCK Motorola: hi at payload offset 3 (packet 4..7), lo at payload offset 7 (packet 8..11)
    const pkt64 = Buffer.alloc(12)
    pkt64[0] = 0xff
    pkt64[1] = 0x00
    pkt64[2] = 0x00
    pkt64[3] = 0x02 // fmt = 2 (64-bit)
    pkt64.writeUInt32BE(0x00000001, 4) // hi
    pkt64.writeUInt32BE(0x89abcdef, 8) // lo
    expect(P.parseGetDaqClockResponse(pkt64, ByteOrder.MOTOROLA)).toBe(0x189abcdef)

    const daqProc = P.parseGetDaqProcessorInfoResponse(
      hex('FF 01 00 10 00 20 02 80'),
      ByteOrder.MOTOROLA
    )
    expect(daqProc.maxDaq).toBe(0x0010)
    expect(daqProc.maxEvent).toBe(0x0020)

    const daqRes = P.parseGetDaqResolutionInfoResponse(
      hex('FF 01 08 01 08 02 01 F4'),
      ByteOrder.MOTOROLA
    )
    expect(daqRes.timestampTicks).toBe(500)
  })

  it('XcpMaster applies negotiated Motorola byte order across commands', async () => {
    const { master, mock } = connectedMaster()
    mock.pushResponse('FF 1D C1 FF 05 DC 01 01')
    await master.connect()
    expect(master.slaveProperties.byteOrder).toBe(ByteOrder.MOTOROLA)

    mock.pushResponse('FF')
    await master.setMta(0x11223344, 0)
    expect(mock.last).toEqual(bytes([0xf6, 0x00, 0x00, 0x00, 0x11, 0x22, 0x33, 0x44]))

    mock.pushResponse('FF AA BB CC DD')
    const data = await master.shortUpload(4, 0x11223344, 0)
    expect(mock.last).toEqual(bytes([0xf4, 0x04, 0x00, 0x00, 0x11, 0x22, 0x33, 0x44]))
    expect(Array.from(data)).toEqual([0xaa, 0xbb, 0xcc, 0xdd])
  })
})

describe('XCP address granularity — WORD (2) and DWORD (4)', () => {
  it('builds aligned DOWNLOAD / DOWNLOAD_NEXT / DOWNLOAD_MAX / SHORT_DOWNLOAD / PROGRAM packets', () => {
    // WORD (AG=2): count = bytes / 2, no extra alignment for DOWNLOAD/PROGRAM, 1 align byte for *_MAX
    expect(P.buildDownload([0x11, 0x22, 0x33, 0x44], P.AddressGranularity.WORD)).toEqual(
      bytes([0xf0, 0x02, 0x11, 0x22, 0x33, 0x44])
    )
    expect(P.buildDownloadMax([0x11, 0x22], P.AddressGranularity.WORD)).toEqual(
      bytes([0xee, 0x00, 0x11, 0x22])
    )
    expect(
      P.buildShortDownload(
        0x1000,
        0,
        [0x11, 0x22, 0x33, 0x44],
        ByteOrder.INTEL,
        P.AddressGranularity.WORD
      )
    ).toEqual(bytes([0xed, 0x02, 0x00, 0x00, 0x00, 0x10, 0x00, 0x00, 0x11, 0x22, 0x33, 0x44]))
    expect(P.buildProgramMax([0x11, 0x22], P.AddressGranularity.WORD)).toEqual(
      bytes([0xc9, 0x00, 0x11, 0x22])
    )

    // DWORD (AG=4): count = bytes / 4, 2 align bytes after count for DOWNLOAD/DOWNLOAD_NEXT/PROGRAM/PROGRAM_NEXT
    expect(P.buildDownload([1, 2, 3, 4], P.AddressGranularity.DWORD)).toEqual(
      bytes([0xf0, 0x01, 0x00, 0x00, 1, 2, 3, 4])
    )
    expect(P.buildDownloadNext(2, [1, 2, 3, 4], P.AddressGranularity.DWORD)).toEqual(
      bytes([0xef, 0x02, 0x00, 0x00, 1, 2, 3, 4])
    )
    expect(P.buildDownloadMax([1, 2, 3, 4], P.AddressGranularity.DWORD)).toEqual(
      bytes([0xee, 0x00, 0x00, 0x00, 1, 2, 3, 4])
    )
    expect(P.buildProgram(1, [1, 2, 3, 4], P.AddressGranularity.DWORD)).toEqual(
      bytes([0xd0, 0x01, 0x00, 0x00, 1, 2, 3, 4])
    )
    expect(P.buildProgramNext(1, [1, 2, 3, 4], P.AddressGranularity.DWORD)).toEqual(
      bytes([0xca, 0x01, 0x00, 0x00, 1, 2, 3, 4])
    )
    expect(P.buildProgramMax([1, 2, 3, 4], P.AddressGranularity.DWORD)).toEqual(
      bytes([0xc9, 0x00, 0x00, 0x00, 1, 2, 3, 4])
    )

    // Non-multiple of AG throws
    expect(() => P.buildDownload([1, 2, 3], P.AddressGranularity.WORD)).toThrow()
    expect(() => P.buildDownload([1, 2], P.AddressGranularity.DWORD)).toThrow()
  })

  it('XcpMaster handles AG=WORD upload alignment, uploadBytes chunking, and download', async () => {
    const { master, mock } = connectedMaster()
    // commModeBasic = 0x02 -> AG=WORD (1 << 1), INTEL, maxCto=8
    mock.pushResponse('FF 1D 02 08 08 00 01 01')
    await master.connect()
    expect(master.slaveProperties.addressGranularity).toBe(P.AddressGranularity.WORD)

    // UPLOAD 2 WORD elements -> response has 1 alignment byte after 0xFF, then 4 data bytes
    mock.pushResponse('FF 99 AA BB CC DD 00 00')
    const up = await master.upload(2)
    expect(mock.last).toEqual(bytes([0xf5, 0x02]))
    expect(Array.from(up)).toEqual([0xaa, 0xbb, 0xcc, 0xdd])

    // uploadBytes(10) with maxCto=8, AG=2 -> maxElements = floor((8-2)/2) = 3 elements (6 bytes) + 2 elements (4 bytes)
    mock.pushResponse('FF 00 01 02 03 04 05 06')
    mock.pushResponse('FF 00 07 08 09 0A')
    const all = await master.uploadBytes(10)
    expect(Array.from(all)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])

    // DOWNLOAD 4 bytes = 2 WORD elements
    mock.pushResponse('FF')
    await master.download([0x10, 0x20, 0x30, 0x40])
    expect(mock.last).toEqual(bytes([0xf0, 0x02, 0x10, 0x20, 0x30, 0x40]))
  })

  it('XcpMaster handles AG=DWORD upload alignment, uploadBytes chunking, and download', async () => {
    const { master, mock } = connectedMaster()
    // commModeBasic = 0x04 -> AG=DWORD (2 << 1), INTEL, maxCto=8
    mock.pushResponse('FF 1D 04 08 08 00 01 01')
    await master.connect()
    expect(master.slaveProperties.addressGranularity).toBe(P.AddressGranularity.DWORD)

    // UPLOAD 1 DWORD element -> 3 alignment bytes after 0xFF, then 4 data bytes
    mock.pushResponse('FF 00 00 00 11 22 33 44')
    const up = await master.upload(1)
    expect(Array.from(up)).toEqual([0x11, 0x22, 0x33, 0x44])

    // uploadBytes(8) with maxCto=8, AG=4 -> maxElements = floor((8-4)/4) = 1 element per UPLOAD
    mock.pushResponse('FF 00 00 00 01 02 03 04')
    mock.pushResponse('FF 00 00 00 05 06 07 08')
    const all = await master.uploadBytes(8)
    expect(Array.from(all)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])

    // DOWNLOAD 4 bytes = 1 DWORD element with 2 alignment bytes
    mock.pushResponse('FF')
    await master.download([0xde, 0xad, 0xbe, 0xef])
    expect(mock.last).toEqual(bytes([0xf0, 0x01, 0x00, 0x00, 0xde, 0xad, 0xbe, 0xef]))

    // Count=2 exceeds MAX_CTO=8 for AG=DWORD
    await expect(master.upload(2)).rejects.toThrow(/MAX_CTO/)
  })
})

describe('XCP block mode — downloadNext / programNext / MAX_BS', () => {
  it('uses transport.send() for intermediate packets and request() only for the final packet', async () => {
    const { master, mock } = connectedMaster()
    // maxCto = 8, AG = BYTE
    mock.pushResponse('FF 1D C0 08 08 00 01 01')
    await master.connect()

    // 3-packet DOWNLOAD block: 6 + 6 + 2 = 14 bytes
    const r1 = await master.downloadBlock(14, [1, 2, 3, 4, 5, 6])
    expect(r1.length).toBe(0)
    const r2 = await master.downloadNext(8, [7, 8, 9, 10, 11, 12])
    expect(r2.length).toBe(0)

    mock.pushResponse('FF')
    const r3 = await master.downloadNext(2, [13, 14])
    expect(r3.length).toBe(0)
    expect(mock.sends).toHaveLength(2)
    // requests: CONNECT + final DOWNLOAD_NEXT
    expect(mock.requests).toHaveLength(2)
    expect(mock.sends[0]).toEqual(bytes([0xf0, 14, 1, 2, 3, 4, 5, 6]))
    expect(mock.sends[1]).toEqual(bytes([0xef, 8, 7, 8, 9, 10, 11, 12]))
    expect(mock.requests[1]).toEqual(bytes([0xef, 2, 13, 14]))
  })

  it('uses transport.send() for intermediate PROGRAM / PROGRAM_NEXT packets', async () => {
    const { master, mock } = connectedMaster()
    mock.pushResponse('FF 1D C0 08 08 00 01 01')
    await master.connect()

    await master.program(10, [1, 2, 3, 4, 5, 6])
    mock.pushResponse('FF')
    await master.programNext(4, [7, 8, 9, 10])
    expect(mock.sends).toHaveLength(1)
    expect(mock.sends[0]).toEqual(bytes([0xd0, 10, 1, 2, 3, 4, 5, 6]))
    expect(mock.requests[1]).toEqual(bytes([0xca, 4, 7, 8, 9, 10]))
  })

  it('enforces MAX_BS learned from GET_COMM_MODE_INFO', async () => {
    const { master, mock } = connectedMaster()
    mock.pushResponse('FF 1D C0 08 08 00 01 01')
    await master.connect()

    // maxBs = 2
    mock.pushResponse('FF 00 01 FF 02 00 00 19')
    await master.getCommModeInfo()

    await master.downloadBlock(14, [1, 2, 3, 4, 5, 6])
    // Second packet still has remaining > in-packet (would need a 3rd packet > maxBs=2)
    await expect(master.downloadNext(8, [7, 8, 9, 10, 11, 12])).rejects.toThrow(/MAX_BS/)
  })
})

describe('XCP validation and short-packet error handling', () => {
  it('checkResponse rejects empty packets and non-0xFF PIDs', () => {
    expect(() => P.checkResponse(Buffer.alloc(0))).toThrow(/empty/)
    expect(() => P.checkResponse(hex('FD 06'))).toThrow(/0xfd/i)
    expect(() => P.checkResponse(hex('FC 01'))).toThrow(/0xfc/i)
    expect(() => P.checkResponse(hex('00 01'))).toThrow(/0x00/i)
  })

  it('every parse*Response rejects truncated payloads', () => {
    expect(() => P.parseConnectResponse(hex('FF 1D C0'))).toThrow(/too short/)
    expect(() => P.parseGetStatusResponse(hex('FF 00 00'))).toThrow(/too short/)
    expect(() => P.parseGetCommModeInfoResponse(hex('FF 00 01'))).toThrow(/too short/)
    expect(() => P.parseGetVersionResponse(hex('FF 00 01'))).toThrow(/too short/)
    expect(() => P.parseGetIdResponse(hex('FF 00 00 00'))).toThrow(/too short/)
    expect(() => P.parseGetSeedResponse(hex('FF'))).toThrow(/too short/)
    expect(() => P.parseUnlockResponse(hex('FF'))).toThrow(/too short/)
    expect(() => P.parseBuildChecksumResponse(hex('FF 09 00'))).toThrow(/too short/)
    expect(() => P.parseGetCalPageResponse(hex('FF 00 00'))).toThrow(/too short/)
    expect(() => P.parseStartStopDaqListResponse(hex('FF'))).toThrow(/too short/)
    expect(() => P.parseGetDaqClockResponse(hex('FF 00 00 00'))).toThrow(/too short/)
    expect(() => P.parseGetDaqProcessorInfoResponse(hex('FF 01 00'))).toThrow(/too short/)
    expect(() => P.parseGetDaqResolutionInfoResponse(hex('FF 01 08'))).toThrow(/too short/)
    expect(() => P.parseGetDaqEventInfoResponse(hex('FF 01 02'))).toThrow(/too short/)
    expect(() => P.parseGetPagProcessorInfoResponse(hex('FF 01'))).toThrow(/too short/)
  })

  it('XcpMaster validates upload count and download length against MAX_CTO', async () => {
    const { master, mock } = connectedMaster()
    // maxCto = 8, AG = BYTE
    mock.pushResponse('FF 1D C0 08 08 00 01 01')
    await master.connect()

    await expect(master.upload(-1)).rejects.toThrow(/count/)
    await expect(master.upload(256)).rejects.toThrow(/count/)
    await expect(master.upload(1.5)).rejects.toThrow(/count/)
    await expect(master.upload(8)).rejects.toThrow(/MAX_CTO/)
    await expect(master.shortUpload(8, 0x1000)).rejects.toThrow(/MAX_CTO/)

    // DOWNLOAD header is 2 bytes, so 7 bytes = 9 > MAX_CTO(8)
    await expect(master.download([1, 2, 3, 4, 5, 6, 7])).rejects.toThrow(/MAX_CTO/)
    // SHORT_DOWNLOAD header is 8 bytes, so even 1 byte = 9 > MAX_CTO(8)
    await expect(master.shortDownload(0x1000, 0, [1])).rejects.toThrow(/MAX_CTO/)
  })
})
