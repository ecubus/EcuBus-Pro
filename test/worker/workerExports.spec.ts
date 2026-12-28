import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const bundlePath = path.resolve(__dirname, '../../resources/lib/js/index.js')
const typingsPath = path.resolve(__dirname, '../../src/main/share/index.d.ts.html')

describe('worker bundle exports', () => {
  it('includes periodic CAN tasks in the runtime bundle and script typings', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const worker = require(bundlePath) as Record<string, unknown>
    expect(typeof worker.startPeriodicCan).toBe('function')
    const typings = fs.readFileSync(typingsPath, 'utf-8')
    expect(typings).toContain('declare function startPeriodicCan')
    const options = typings.match(/interface PeriodicCanOptions\s*\{([^}]*)\}/)?.[1]
    expect(options).toContain('periodUs: number')
    expect(options).not.toContain('priority')
    expect(typings).toContain('interface PeriodicCanTask')
    expect(typings).toMatch(/export \{[^}]*startPeriodicCan[^}]*\}/)
  })

  it('includes LIN scheduler APIs in the runtime bundle', () => {
    expect(fs.existsSync(bundlePath)).toBe(true)
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const worker = require(bundlePath) as Record<string, unknown>
    expect(typeof worker.linStartScheduler).toBe('function')
    expect(typeof worker.linStopScheduler).toBe('function')
    expect(typeof worker.linPowerCtrl).toBe('function')
    expect(typeof worker.linBaudRateCtrl).toBe('function')
  })

  it('includes LIN scheduler APIs in generated script typings', () => {
    expect(fs.existsSync(typingsPath)).toBe(true)
    const typings = fs.readFileSync(typingsPath, 'utf-8')
    expect(typings).toContain('declare function linStartScheduler')
    expect(typings).toContain('activeCtrl: boolean[]')
    expect(typings).toContain('declare function linStopScheduler')
    expect(typings).toMatch(/export \{[^}]*linStartScheduler[^}]*\}/)
  })

  it('includes log recording APIs in the runtime bundle and script typings', () => {
    expect(fs.existsSync(bundlePath)).toBe(true)
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const worker = require(bundlePath) as Record<string, unknown>
    expect(typeof worker.startLog).toBe('function')
    expect(typeof worker.stopLog).toBe('function')
    expect(typeof worker.stopAllLogs).toBe('function')

    expect(fs.existsSync(typingsPath)).toBe(true)
    const typings = fs.readFileSync(typingsPath, 'utf-8')
    expect(typings).toContain('declare function startLog')
    expect(typings).toContain('declare function stopLog')
    expect(typings).toContain('declare function stopAllLogs')
    expect(typings).toContain('interface LogStartOptions')
    expect(typings).toContain('can?: boolean')
    expect(typings).toContain('lin?: boolean')
    expect(typings).not.toContain('LogMethod')
    expect(typings).toContain('interface LogRecorder')
  })

  it('includes XCP APIs in the runtime bundle and script typings', () => {
    expect(fs.existsSync(bundlePath)).toBe(true)
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const worker = require(bundlePath) as Record<string, unknown>
    for (const fn of [
      'XcpCreateConnection',
      'XcpCloseConnection',
      'XcpConnect',
      'XcpDisconnect',
      'XcpGetStatus',
      'XcpSynch',
      'XcpGetCommModeInfo',
      'XcpGetVersion',
      'XcpGetId',
      'XcpReadId',
      'XcpSetRequest',
      'XcpGetSeed',
      'XcpUnlock',
      'XcpSetMta',
      'XcpUpload',
      'XcpUploadBytes',
      'XcpShortUpload',
      'XcpBuildChecksum',
      'XcpDownload',
      'XcpDownloadNext',
      'XcpShortDownload',
      'XcpModifyBits',
      'XcpSetCalPage',
      'XcpGetCalPage',
      'XcpCopyCalPage',
      'XcpGetPagProcessorInfo',
      'XcpSetDaqPtr',
      'XcpWriteDaq',
      'XcpSetDaqListMode',
      'XcpStartStopDaqList',
      'XcpStartStopSynch',
      'XcpGetDaqClock',
      'XcpGetDaqProcessorInfo',
      'XcpGetDaqResolutionInfo',
      'XcpGetDaqEventInfo',
      'XcpReadIndication',
      'XcpClearDaqList',
      'XcpFreeDaq',
      'XcpAllocDaq',
      'XcpAllocOdt',
      'XcpAllocOdtEntry',
      'XcpProgramStart',
      'XcpProgramClear',
      'XcpProgram',
      'XcpProgramNext',
      'XcpProgramReset',
      'XcpProgramVerify'
    ]) {
      expect(typeof worker[fn], `expected ${fn} to be exported`).toBe('function')
    }
    expect(typeof worker.ByteOrder).toBe('object')
    expect(typeof worker.AddressGranularity).toBe('object')
    expect(typeof worker.XcpErrorCode).toBe('object')
    expect(typeof worker.ChecksumType).toBe('object')

    expect(fs.existsSync(typingsPath)).toBe(true)
    const typings = fs.readFileSync(typingsPath, 'utf-8')
    expect(typings).toContain('declare function XcpCreateConnection')
    expect(typings).toContain('declare function XcpSynch')
    expect(typings).toContain('declare function XcpUploadBytes')
    expect(typings).toContain('declare function XcpDownloadNext')
    expect(typings).toContain('declare function XcpProgramNext')
    expect(typings).toContain('declare function XcpProgramVerify')
    expect(typings).toContain('declare function XcpCopyCalPage')
    expect(typings).toContain('declare function XcpSetRequest')
    expect(typings).toContain('declare function XcpClearDaqList')
    expect(typings).toContain('interface ConnectResponse')
    expect(typings).toContain('interface XcpCanInline')
    expect(typings).toContain('interface XcpEthInline')
    expect(typings).toContain('enum ByteOrder')
    expect(typings).toContain('enum AddressGranularity')
    expect(typings).toContain('enum XcpErrorCode')
  })
})
