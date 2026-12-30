// Optional Windows x64 integration test. Build etas.node and reserve the two
// Vector XL virtual CAN channels for this test. Set ECUBUS_TEST_ETAS_VXL_DIR
// to the ED-EBI_V2\Bin\x64\Dll\OCDs folder of ETAS BOA 2.51.0 x64, then run
// node --test test/docan/etas-native/virtual.cjs
//
// This exercises the shipped BOA receive stack, including its first idle read.
// It cannot validate the USB driver or the ES582 hardware.
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const { EventEmitter, once } = require('node:events')
const { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { isAbsolute, join } = require('node:path')
const { test } = require('node:test')
const { setTimeout: delay } = require('node:timers/promises')

const source = process.env.ECUBUS_TEST_ETAS_VXL_DIR
const skip = !source || process.platform !== 'win32' || process.arch !== 'x64'
const virtual = [1, 2].map((i) => `ETAS://VIRTUAL:VXL/CANCARD:100/CAN:${i}`)
const extended = 1
const canFD = 4
const brs = 8

// BOA can keep shared DLLs loaded until the process exits. Only the parent
// owns the temporary directory, so it can clean up even if a driver crashes.
if (process.argv[2] === '--exercise-vxl') {
  exercise(process.argv[3]).catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
} else {
  test('bundled BOA runtime on Vector XL virtual channels', { skip }, (t) => {
    const root = mkdtempSync(join(tmpdir(), 'ecubus-boa-vxl-'))
    t.after(() => rmSync(root, { recursive: true, maxRetries: 3 }))
    execFileSync(process.execPath, [__filename, '--exercise-vxl', root], {
      stdio: 'inherit',
      timeout: 30000
    })
  })
}

async function exercise(root) {
  assert.ok(isAbsolute(source))
  const etas = require('../../../src/main/docan/build/Release/etas.node')
  const framework = join(root, 'Framework')
  cpSync(join(__dirname, '../../../resources/lib/etas'), root, { recursive: true })

  // Copy only the test transport. Copying the full SDK here would mask a
  // missing runtime dependency such as dll-OSM.dll.
  const plugins = {
    'ETASVXLCanOcd.dll': '47cb95153f6905c30958a9bb9bd60a5c0bb079f015cbc8b700a6f14e94b03fa9',
    'VxlApi64.dll': '09803cd44b0d90c7dfb883c4c5a850bebe2367227abb7cbcb4ad647e0e31c212'
  }
  for (const [name, digest] of Object.entries(plugins)) {
    const bytes = readFileSync(join(source, name))
    assert.equal(createHash('sha256').update(bytes).digest('hex'), digest, name)
    writeFileSync(join(root, 'OCDs', name), bytes, { flag: 'wx' })
  }
  const detected = await etas.enumerate(framework)
  for (const uri of virtual) assert.ok(detected.includes(uri), 'Missing ' + uri)

  for (const fd of [false, true]) {
    const ports = []
    const errors = []
    try {
      // Never select an adapter by enumeration order or open a USB URI.
      for (const uri of virtual) {
        const events = new EventEmitter()
        const id = await etas.open(
          uri,
          500000,
          fd ? 2000000 : 0,
          800,
          fd ? 750 : 0,
          false,
          (frames) => events.emit('frames', frames),
          (message) => errors.push(message),
          framework
        )
        ports.push({ id, events })
      }
      await delay(75)
      for (const i of [0, 1]) {
        const id = i ? 0x18daf110 : 0x321
        const flags = (i ? extended : 0) | (fd ? canFD : 0) | (fd && !i ? brs : 0)
        const data = Buffer.from(Array.from({ length: fd ? 64 : 8 }, (_, n) => n + i))
        etas.send(ports[i].id, id, flags, data)
        const [received] = await once(ports[1 - i].events, 'frames', {
          signal: AbortSignal.timeout(2000)
        })
        assert.equal(received.length, 1)
        const { timestamp, ...frame } = received[0]
        assert.ok(Number.isFinite(timestamp))
        assert.deepEqual(frame, { id, flags, data })
      }
      assert.deepEqual(errors, [])
    } finally {
      for (const port of ports.reverse()) etas.close(port.id)
    }
    console.log(fd ? 'CAN FD with and without BRS passed' : 'Classic CAN passed')
  }
}
