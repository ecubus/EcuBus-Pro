import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  startAttachRpc,
  stopAttachRpc,
  getAttachEndpoint,
  type AttachContext
} from 'src/main/attachRpc'
import { findAttachEndpoint, AttachClient } from 'src/mcp/attachClient'
import type { DataSet } from 'src/preload/data'

const emptyDataSet = { devices: {}, tester: {}, nodes: {} } as unknown as DataSet

let userDataDir: string
let projectDir: string

describe('attachClient end-to-end (guest lease against a live attach RPC)', () => {
  beforeAll(async () => {
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ecubus-client-test-'))
    projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ecubus-client-proj-'))
    // simulate the GUI's instance record (written by createInstanceSession at app start)
    fs.mkdirSync(path.join(userDataDir, 'instances'))
    fs.writeFileSync(
      path.join(userDataDir, 'instances', 'slot-0.json'),
      JSON.stringify({
        pid: process.pid,
        slot: 0,
        pipePath: 'pipe-test',
        startedAt: Date.now()
      })
    )
    await startAttachRpc({
      userDataDir,
      projectPath: projectDir,
      projectName: 'demo.ecb',
      maps: {
        canBaseMap: new Map(),
        linBaseMap: new Map(),
        doips: [],
        ethBaseMap: new Map(),
        pwmBaseMap: new Map(),
        someipMap: new Map(),
        serialBaseMap: new Map()
      },
      getDataSet: () => emptyDataSet
    })
  })

  afterAll(async () => {
    await stopAttachRpc()
  })

  it('discovers the endpoint from the instance record', () => {
    const endpoint = findAttachEndpoint(path.join(projectDir, 'demo.ecb'), userDataDir)
    expect(endpoint).toBeTruthy()
    expect(endpoint!.port).toBe(getAttachEndpoint()!.port)
    expect(endpoint!.token).toBe(getAttachEndpoint()!.token)
  })

  it('does not match a different project directory', () => {
    const endpoint = findAttachEndpoint('C:/other/project/demo.ecb', userDataDir)
    expect(endpoint).toBeUndefined()
  })

  it('attaches, serves status and detaches as a guest', async () => {
    const endpoint = findAttachEndpoint(path.join(projectDir, 'demo.ecb'), userDataDir)!
    const client = new AttachClient(endpoint.port)
    await client.connect()
    await client.hello(endpoint.token)
    expect(client.leaseId).toBeTruthy()

    const status = await client.call('session.status')
    expect(status.projectPath).toBe(projectDir)
    expect(status.leases).toBe(1)

    const info = await client.call('project.info')
    expect(info.devices).toEqual([])

    await client.bye()
    // guest release: the server stays up, only the lease is dropped
    expect(getAttachEndpoint()).toBeTruthy()
  })

  it('rejects a bad token', async () => {
    const endpoint = findAttachEndpoint(path.join(projectDir, 'demo.ecb'), userDataDir)!
    const client = new AttachClient(endpoint.port)
    await client.connect()
    await expect(client.hello('bad-token')).rejects.toThrow('invalid token')
    client.close()
  })
})
