import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { boaFramework, installedVirtualFramework } from '../../src/main/docan/etas/runtime'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

it('ships the x64 ES582 BOA 2.51 runtime with the matching MSVC 14.44 redistributables', () => {
  vi.stubEnv('ECUBUS_BOA_DIR', undefined)
  const root = path.resolve(__dirname, '../../resources/lib/etas')
  expect(boaFramework()).toBe(path.join(root, 'Framework'))
  const hashes = {
    'Framework/msvcp140.dll': '0f885b509a685d2bbfa652fed26b5fb31d88fbdab0a978c641d1c7b8aa460aa9',
    'Framework/vcruntime140.dll':
      'd5e4d9a3e835fa679450145d6a7d94e36573a509317111904d9b3712c30d9066',
    'Framework/vcruntime140_1.dll':
      '1f2d41c4aa5db0bc33ebf7b66d72943a817d7ce6cbe880502a9403823633093f',
    'Framework/dll-csiBind.dll': '84f49516f536b029137183a5406f394d014c6f7fe96d9761925fcb9850a2c47c',
    'Framework/dll-ocdProxy.dll':
      '0b4f7c30148a58eaf60079739940617bae2672a464318db653dbd5030dc91a5d',
    'Framework/dll-logging.dll': 'ea73c95277c987623f19346628eb31206e060f49385ee8aeb1c1486e34877e79',
    'Framework/dll-boaUtils.dll':
      '5f6333d1a69443bf660c1b040fbf9114008f4424c213eb3060fda7db8cc50825',
    'OCDs/dll-OSM.dll': 'd109a4ada33dfa99de59548097cc61b250330cf37d0ce13606a8678933b3d4a1',
    'OCDs/dll-quickFilter.dll': 'af6faff223c64468ba6cbc360ac1e6c5abca56e97067ae8c77b8a6262b93bc25',
    'OCDs/ES582_1_OCD_CAN.dll': '8195602fd7ba8edd9cae472720437ac27aa5af5feaba871635837deab3694875'
  }
  const files = ['Framework', 'OCDs'].flatMap((dir) =>
    fs.readdirSync(path.join(root, dir)).map((name) => `${dir}/${name}`)
  )
  expect(files.sort()).toEqual(Object.keys(hashes).sort())
  for (const [file, sha256] of Object.entries(hashes)) {
    const dll = fs.readFileSync(path.join(root, file))
    expect(createHash('sha256').update(dll).digest('hex'), file).toBe(sha256)
  }
})

it('accepts an explicit absolute driver path and rejects a working-directory override', () => {
  vi.stubEnv('ECUBUS_BOA_DIR', __dirname)
  expect(boaFramework()).toBe(__dirname)
  vi.stubEnv('ECUBUS_BOA_DIR', './Framework')
  expect(() => boaFramework()).toThrow('absolute path')
})

it.runIf(process.platform === 'win32')(
  'prefers one installed BOA with a virtual provider before scanning any ETAS devices',
  () => {
    vi.stubGlobal('process', Object.create(process, { type: { value: 'browser' } }))
    const root = path.join(__dirname, 'programs')
    const dll = path.join(root, 'ETAS', 'BOA_V2', 'Bin', 'x64', 'Dll')
    vi.stubEnv('ProgramFiles', root)
    vi.stubEnv('ProgramFiles(x86)', undefined)
    vi.stubEnv('ECUBUS_BOA_DIR', undefined)
    const files = new Set(
      ['dll-csiBind.dll', 'dll-ocdProxy.dll'].map((name) => path.join(dll, 'Framework', name))
    )
    vi.spyOn(fs, 'existsSync').mockImplementation((file) => files.has(String(file)))
    expect(installedVirtualFramework()).toBeUndefined()
    expect(boaFramework()).toBe(path.resolve(__dirname, '../../resources/lib/etas/Framework'))
    files.add(path.join(dll, 'OCDs', 'VirtualOcd.dll'))
    expect(installedVirtualFramework()).toBe(path.join(dll, 'Framework'))
    expect(boaFramework()).toBe(installedVirtualFramework())
    vi.stubEnv('ECUBUS_BOA_DIR', __dirname)
    expect(installedVirtualFramework()).toBeUndefined()
    expect(boaFramework()).toBe(__dirname)
  }
)
