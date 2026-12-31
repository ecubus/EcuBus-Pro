import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import csi from '../../../../resources/lib/etas/Framework/dll-csiBind.dll?asset&asarUnpack'

// Discovery alone does not exercise the receive queue. Keep OSM and its
// dependencies alongside the device plugin for OCI_ReadCANDataEx.
const runtimeDirs = {
  // BOA 2.51 was built with MSVC 14.44. Resolve its C++ runtime next to
  // csiBind before an older system MSVCP140 can be used by the receive DLL.
  Framework: [
    'dll-csiBind.dll',
    'dll-ocdProxy.dll',
    'dll-logging.dll',
    'dll-boaUtils.dll',
    'msvcp140.dll',
    'vcruntime140.dll',
    'vcruntime140_1.dll'
  ],
  OCDs: ['ES582_1_OCD_CAN.dll', 'dll-OSM.dll', 'dll-quickFilter.dll']
}
const runtimeFiles = Object.entries(runtimeDirs).flatMap(([dir, names]) =>
  names.map((name) => `${dir}/${name}`)
)

let cliFramework: string | undefined

// pkg stores CLI assets in a virtual filesystem. Windows needs real files
// for BOA and its sibling OCDs directory. DLLs may stay locked until exit,
// so share an immutable runtime per version instead of a new copy per run.
function unpackCliRuntime(): string {
  const hash = createHash('sha256')
  const files = runtimeFiles.map((file) => {
    const bytes = fs.readFileSync(path.join(__dirname, 'etas', file))
    hash.update(bytes)
    return { file, bytes }
  })
  const root = path.join(tmpdir(), 'ecubus-etas-' + hash.digest('hex'))
  if (!fs.existsSync(root)) {
    const stage = fs.mkdtempSync(root + '-')
    try {
      for (const dir of Object.keys(runtimeDirs)) fs.mkdirSync(path.join(stage, dir))
      for (const { file, bytes } of files) fs.writeFileSync(path.join(stage, file), bytes)
      fs.renameSync(stage, root)
    } catch (error) {
      fs.rmSync(stage, { recursive: true, force: true })
      // A concurrent invocation can publish the same runtime first.
      if (!fs.existsSync(root)) throw error
    }
  }
  // CSI discovers every plugin in OCDs. Reject extra files as well as
  // modified binaries before loading from an existing cache.
  const valid =
    Object.entries(runtimeDirs).every(
      ([dir, names]) => fs.readdirSync(path.join(root, dir)).length === names.length
    ) && files.every(({ file, bytes }) => fs.readFileSync(path.join(root, file)).equals(bytes))
  if (!valid) throw new Error(`ETAS runtime cache does not match the bundled files: ${root}`)
  return path.join(root, 'Framework')
}

export function boaFramework(): string {
  // Only the local environment may override the bundled driver. Project
  // files and the current working directory never select a DLL location.
  const override = process.env.ECUBUS_BOA_DIR
  if (override) {
    if (!path.isAbsolute(override)) throw new Error('ECUBUS_BOA_DIR must be an absolute path')
    return override
  }
  if ('pkg' in process) return (cliFramework ??= unpackCliRuntime())
  // CSI can remain loaded after destroying its discovery tree. Select the
  // provider before the first scan and use the same one for all channels.
  if (process.type === 'browser') return installedVirtualFramework() ?? path.dirname(csi)
  return path.dirname(csi)
}

// VirtualOCD and the simulation service belong to the local ETAS installation.
// Never search a project directory or put an installed DLL on the global PATH.
export function installedVirtualFramework(): string | undefined {
  if (process.platform !== 'win32' || process.env.ECUBUS_BOA_DIR) return
  for (const root of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]) {
    if (!root || !path.isAbsolute(root)) continue
    const dll = path.join(root, 'ETAS', 'BOA_V2', 'Bin', 'x64', 'Dll')
    const framework = path.join(dll, 'Framework')
    if (
      fs.existsSync(path.join(framework, 'dll-csiBind.dll')) &&
      fs.existsSync(path.join(framework, 'dll-ocdProxy.dll')) &&
      ['VirtualOcd.dll', 'dll-csiEss2Simulations.dll'].some((name) =>
        fs.existsSync(path.join(dll, 'OCDs', name))
      )
    )
      return framework
  }
  return undefined
}
