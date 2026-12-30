// After building etas.node, run in an x64 VS Developer Shell at the repo root:
//   node --test test/docan/etas-native/run.cjs
// The test uses the real SWIG module and receiver threads, with both DLLs
// supplied by an in-memory bus. No BOA installation or USB hardware is used.
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { EventEmitter, once } = require('node:events')
const { copyFileSync, mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { dirname, join } = require('node:path')
const { test } = require('node:test')

const extended = 1
const remote = 2
const fd = 4
const brs = 8
const uri = (port) => `ETAS://USB/ES582.1:12345678/CAN:${port}`

test('ES582 native adapter with a two-channel BOA test driver', async (t) => {
  assert.equal(process.platform, 'win32')
  assert.equal(process.arch, 'x64')
  const dir = mkdtempSync(join(tmpdir(), 'ecubus-etas-'))
  process.env.ECUBUS_BOA_DIR = dir
  const active = new Set()
  t.after(() => {
    for (const id of active) etas.close(id)
    // Removal also checks that the addon released the loaded DLLs.
    rmSync(dir, { recursive: true, maxRetries: 3 })
  })
  const etas = require('../../../src/main/docan/build/Release/etas.node')

  await t.test('a missing driver reports an error without loading a system DLL', async () => {
    assert.equal(etas.getVersion(dir), 'Not installed')
    await assert.rejects(etas.enumerate(dir), /cannot load dll-csiBind\.dll/)
  })

  const dll = 'dll-ocdProxy.dll'
  execFileSync(
    'cl.exe',
    ['/nologo', '/std:c++17', '/EHsc', '/LD', join(__dirname, 'mock.cpp'), '/link', '/OUT:' + dll],
    { cwd: dir, stdio: 'inherit' }
  )
  copyFileSync(join(dir, dll), join(dir, 'dll-csiBind.dll'))
  assert.equal(etas.getVersion(dir), 'BOA x64')
  assert.deepEqual(await etas.enumerate(dir), [uri(1), uri(2)])

  async function open(port, dataRate = 0, silent = false, bitrate = 500000) {
    const events = new EventEmitter()
    const id = await etas.open(
      uri(port),
      bitrate,
      dataRate,
      800,
      dataRate ? 750 : 0,
      silent,
      (frames) => events.emit('frames', frames),
      (message) => events.emit('error', new Error(message)),
      dir
    )
    active.add(id)
    return { id, events }
  }

  function close(port) {
    etas.close(port.id)
    active.delete(port.id)
  }

  async function transfer(from, to, id, flags, data, expected = { id, flags, data }) {
    etas.send(from.id, id, flags, data)
    const [frames] = await once(to.events, 'frames', { signal: AbortSignal.timeout(3000) })
    assert.equal(frames.length, 1)
    const { timestamp, ...frame } = frames[0]
    assert.ok(timestamp >= 250000)
    assert.deepEqual(frame, expected)
    return timestamp
  }

  await t.test('classic CAN, RTR, failed open and listen-only reopen', async () => {
    const a = await open(1)
    await assert.rejects(open(2, 0, false, 250000), /OCI_OpenCANController/)
    const b = await open(2)
    assert.throws(() => etas.send(a.id, 1, 0, []), /Buffer/)
    assert.throws(() => etas.send(a.id, 1, fd, Buffer.alloc(8)), /Invalid ETAS CAN frame/)
    const first = await transfer(a, b, 0x123, 0, Buffer.of(0, 0xff, 2, 3, 4, 5, 6, 7))
    assert.ok(first < 500000, 'first timestamp converted from 4 MHz ticks to microseconds')
    await transfer(b, a, 0x18daf110, extended | remote, Buffer.alloc(4))
    close(a)
    assert.throws(() => etas.send(a.id, 1, 0, Buffer.alloc(0)), /closed/)
    const listener = await open(1, 0, true)
    assert.throws(() => etas.send(listener.id, 1, 0, Buffer.alloc(0)), /listen-only/)
    await transfer(b, listener, 0x456, 0, Buffer.alloc(0))
    close(listener)
    close(b)
  })

  await t.test('bus off and queue events are separate from CAN frames', async () => {
    const a = await open(1)
    const b = await open(2)
    const data = Buffer.alloc(0)
    await transfer(a, b, 0x700, 0, data, { id: 8, flags: 256, data })
    await transfer(a, b, 0x701, 0, data, { id: 6, flags: 128, data })
    await transfer(a, b, 0x702, 0, data, { id: 4, flags: 16, data })
    assert.throws(() => etas.send(a.id, 0x703, 0, data), /queue is full/)
    await transfer(a, b, 0x704, 0, data)
    close(a)
    close(b)
  })

  await t.test('CAN FD with and without BRS in opposite directions', async () => {
    const a = await open(1, 2000000)
    const b = await open(2, 2000000)
    const payload = Buffer.from(Array.from({ length: 64 }, (_, i) => i))
    await transfer(a, b, 0x1fffffff, extended | fd | brs, payload)
    await transfer(b, a, 0x7ff, fd, payload.subarray(32, 44))
    close(a)
    close(b)
  })

  await t.test('segmented diagnostics and per-channel Trace over CAN and CAN FD', () => {
    const runner = join(dirname(require.resolve('vite-node/package.json')), 'vite-node.mjs')
    execFileSync(
      process.execPath,
      [runner, '--config', 'vitest.config.ts', join(__dirname, 'diagnostic.ts')],
      {
        cwd: join(__dirname, '../../..'),
        env: { ...process.env, ETAS_TEST_DRIVER: dir },
        stdio: 'inherit'
      }
    )
  })
})
