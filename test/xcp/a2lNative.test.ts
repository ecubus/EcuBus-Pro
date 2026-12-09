import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  clearA2lCache,
  getCachedA2lDocument,
  openA2lString,
  openA2lStringSync,
  resolveA2lFilePath
} from 'src/main/a2l'

const SAMPLE_A2L = `
ASAP2_VERSION 1 71
/begin PROJECT DemoProject "Demo ECU Project"
  /begin MODULE DemoModule "Main ECU Module"
    /begin A2ML
      block "IF_DATA" taggedunion if_data {
        "XCP" struct {
          taggedstruct {
            block "DAQ" struct {
              enum { "STATIC" = 0, "DYNAMIC" = 1 };
              uint;
              uint;
              uchar;
              enum { "OPTIMISATION_TYPE_DEFAULT" = 0 };
              enum { "ADDRESS_EXTENSION_FREE" = 0 };
              enum { "IDENTIFICATION_FIELD_TYPE_ABSOLUTE" = 0 };
              enum { "GRANULARITY_ODT_ENTRY_SIZE_DAQ_BYTE" = 1 };
              uchar;
              enum { "NO_OVERLOAD_INDICATION" = 0 };
              taggedstruct {
                (block "EVENT" struct {
                  char[101];
                  char[9];
                  uint;
                  enum { "DAQ" = 1, "STIM" = 2, "DAQ_STIM" = 3 };
                  uchar;
                  uchar;
                  uchar;
                  uchar;
                })*;
              };
            };
            block "XCP_ON_CAN" struct {
              uint;
              taggedstruct {
                "CAN_ID_MASTER" ulong;
                "CAN_ID_SLAVE" ulong;
                "BAUDRATE" ulong;
              };
            };
            block "XCP_ON_UDP_IP" struct {
              uint;
              uint;
              taggedstruct {
                "ADDRESS" char[256];
              };
            };
            block "DAQ_EVENT" taggedunion {
              "VARIABLE" taggedstruct {
                block "AVAILABLE_EVENT_LIST" taggedstruct {
                  ("EVENT" uint)*;
                };
              };
            };
          };
        };
      };
    /end A2ML

    /begin MOD_COMMON "Common defaults"
      BYTE_ORDER MSB_LAST
      DATA_SIZE 16
    /end MOD_COMMON

    /begin IF_DATA XCP
      /begin DAQ
        DYNAMIC 0 2 0 OPTIMISATION_TYPE_DEFAULT ADDRESS_EXTENSION_FREE
        IDENTIFICATION_FIELD_TYPE_ABSOLUTE GRANULARITY_ODT_ENTRY_SIZE_DAQ_BYTE
        0xFF NO_OVERLOAD_INDICATION
        /begin EVENT "mainloop_10ms" "10ms" 0x01 DAQ 0xFF 10 6 0 /end EVENT
      /end DAQ
      /begin XCP_ON_CAN 0x0100
        CAN_ID_MASTER 0x7E0
        CAN_ID_SLAVE 0x7E1
        BAUDRATE 500000
      /end XCP_ON_CAN
      /begin XCP_ON_UDP_IP 0x0100 5555
        ADDRESS "127.0.0.1"
      /end XCP_ON_UDP_IP
    /end IF_DATA

    /begin RECORD_LAYOUT RL_UWORD
      FNC_VALUES 1 UWORD COLUMN_DIR DIRECT
    /end RECORD_LAYOUT

    /begin COMPU_METHOD CM_RPM "Engine speed conversion"
      RAT_FUNC "%6.1" "rpm"
      COEFFS 0 4 0 0 0 1
    /end COMPU_METHOD

    /begin COMPU_METHOD CM_STATE "State enum"
      TAB_VERB "%1.0" ""
      COMPU_TAB_REF VTAB_STATE
    /end COMPU_METHOD

    /begin COMPU_VTAB VTAB_STATE "" TAB_VERB 2
      0 "OFF"
      1 "ON"
    /end COMPU_VTAB

    /begin MEASUREMENT EngineSpeed "Current engine speed"
      UWORD CM_RPM 1 0 0 8000
      ECU_ADDRESS 0x20001000
      ECU_ADDRESS_EXTENSION 0
      /begin IF_DATA XCP
        /begin DAQ_EVENT VARIABLE
          /begin AVAILABLE_EVENT_LIST
            EVENT 1
          /end AVAILABLE_EVENT_LIST
        /end DAQ_EVENT
      /end IF_DATA
    /end MEASUREMENT

    /begin CHARACTERISTIC GainFactor "Calibration gain"
      VALUE 0x80010000 RL_UWORD 0 CM_RPM 0 100
    /end CHARACTERISTIC

    /begin GROUP Powertrain "Powertrain signals"
      ROOT
      /begin REF_MEASUREMENT EngineSpeed /end REF_MEASUREMENT
      /begin REF_CHARACTERISTIC GainFactor /end REF_CHARACTERISTIC
    /end GROUP
  /end MODULE
/end PROJECT
`

describe('Rust N-API A2L parser', () => {
  afterAll(() => {
    clearA2lCache()
  })

  it('parses summary, full content, symbols, and IF_DATA XCP from string', async () => {
    const doc = await openA2lString(SAMPLE_A2L)
    try {
      const summary = doc.getSummary()
      expect(summary.projectName).toBe('DemoProject')
      expect(summary.asap2Version).toEqual({ major: 1, minor: 71 })
      expect(summary.modules).toHaveLength(1)
      expect(summary.modules[0]).toMatchObject({
        name: 'DemoModule',
        measurementCount: 1,
        characteristicCount: 1,
        compuMethodCount: 2,
        recordLayoutCount: 1,
        groupCount: 1,
        eventCount: 1
      })

      const content = doc.getContent()
      expect(content.moduleName).toBe('DemoModule')
      expect(content.modCommon?.byteOrder).toBe('MSB_LAST')
      expect(content.measurements).toHaveLength(1)
      expect(content.measurements[0]).toMatchObject({
        name: 'EngineSpeed',
        dataType: 'UWORD',
        size: 2,
        ecuAddress: 0x20001000,
        ecuAddressExtension: 0,
        unit: 'rpm',
        eventChannel: 1
      })
      expect(content.characteristics[0]).toMatchObject({
        name: 'GainFactor',
        characteristicType: 'VALUE',
        address: 0x80010000,
        deposit: 'RL_UWORD',
        dataType: 'UWORD',
        size: 2
      })
      expect(content.compuVtabs[0].entries).toEqual([
        { inVal: 0, outVal: 'OFF' },
        { inVal: 1, outVal: 'ON' }
      ])

      const ifData = doc.getXcpIfData()
      expect(ifData?.can).toMatchObject({
        canIdMaster: 0x7e0,
        canIdSlave: 0x7e1,
        baudrate: 500000
      })
      expect(ifData?.udp).toMatchObject({
        transport: 'udp',
        ip: '127.0.0.1',
        port: 5555
      })
      expect(ifData?.events).toHaveLength(1)
      expect(ifData?.events[0]).toMatchObject({
        channel: 1,
        name: 'mainloop_10ms',
        timeCycle: 10,
        timeUnit: 6
      })

      const sym = doc.getSymbol('EngineSpeed')
      expect(sym).toMatchObject({
        kind: 'measurement',
        name: 'EngineSpeed',
        address: 0x20001000,
        size: 2,
        unit: 'rpm'
      })
      expect(sym?.compuMethod?.coeffs).toEqual({ a: 0, b: 4, c: 0, d: 0, e: 0, f: 1 })
      expect(doc.getSymbol('NonExistent')).toBeNull()

      const groups = doc.getGroups()
      expect(groups).toHaveLength(1)
      expect(groups[0]).toMatchObject({
        name: 'Powertrain',
        isRoot: true,
        refMeasurements: ['EngineSpeed'],
        refCharacteristics: ['GainFactor']
      })

      const queried = doc.querySymbols({ query: 'gain', group: 'Powertrain' })
      expect(queried.total).toBe(1)
      expect(queried.items[0].name).toBe('GainFactor')
    } finally {
      doc.close()
    }
  })

  it('parses synchronously and caches files loaded from disk', async () => {
    const syncDoc = openA2lStringSync(SAMPLE_A2L)
    expect(syncDoc.getSummary().projectName).toBe('DemoProject')
    syncDoc.close()

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ecubus-a2l-'))
    const a2lPath = path.join(tmpDir, 'ecu.a2l')
    try {
      await fs.writeFile(a2lPath, SAMPLE_A2L, 'utf8')
      expect(resolveA2lFilePath('ecu.a2l', tmpDir)).toBe(a2lPath)
      const first = await getCachedA2lDocument('ecu.a2l', { projectPath: tmpDir })
      const second = await getCachedA2lDocument('ecu.a2l', { projectPath: tmpDir })
      expect(first.resolvedPath).toBe(a2lPath)
      expect(second.doc).toBe(first.doc)
      expect(first.doc.getContent().measurements[0].name).toBe('EngineSpeed')
    } finally {
      clearA2lCache()
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })
})
