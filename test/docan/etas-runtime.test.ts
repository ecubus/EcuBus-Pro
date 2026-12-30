import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { boaFramework } from '../../src/main/docan/etas/runtime'

afterEach(() => vi.unstubAllEnvs())

it('ships only the seven x64 ES582 runtime files from ETAS BOA EBI Distribution Package 2.51.0', () => {
  vi.stubEnv('ECUBUS_BOA_DIR', undefined)
  const root = path.resolve(__dirname, '../../resources/lib/etas')
  expect(boaFramework()).toBe(path.join(root, 'Framework'))
  const hashes = {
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
