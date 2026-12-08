#!/usr/bin/env node
/**
 * Build the Rust N-API A2L parser addon and copy the compiled shared library
 * to `src/main/a2l/build/Release/a2l.node` so electron-vite, CLI, MCP, and
 * Vitest load it uniformly alongside the other native addons.
 */
import { spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')
const crateDir = path.join(repoRoot, 'src', 'main', 'a2l')
const manifestPath = path.join(crateDir, 'Cargo.toml')
const releaseOutDir = path.join(crateDir, 'build', 'Release')
const targetNodePath = path.join(releaseOutDir, 'a2l.node')

const isDebug = process.argv.includes('--debug')
const profile = isDebug ? 'debug' : 'release'

const cargoArgs = ['build', '--manifest-path', manifestPath]
if (!isDebug) {
  cargoArgs.push('--release')
}

const targetTriple = process.env.A2L_CARGO_TARGET || process.env.CARGO_BUILD_TARGET
if (targetTriple) {
  cargoArgs.push('--target', targetTriple)
}

const result = spawnSync('cargo', cargoArgs, {
  cwd: crateDir,
  stdio: 'inherit',
  shell: process.platform === 'win32'
})

if (result.error) {
  console.error(
    `Failed to invoke cargo: ${result.error.message}\n` +
      'Make sure the Rust toolchain (rustc >= 1.88 & cargo) is installed and on PATH.'
  )
  process.exit(1)
}
if (result.status !== 0) {
  process.exit(result.status ?? 1)
}

const libFilename =
  process.platform === 'win32'
    ? 'a2l.dll'
    : process.platform === 'darwin'
      ? 'liba2l.dylib'
      : 'liba2l.so'

const builtPath = targetTriple
  ? path.join(crateDir, 'target', targetTriple, profile, libFilename)
  : path.join(crateDir, 'target', profile, libFilename)

if (!fs.existsSync(builtPath)) {
  console.error(`Expected compiled Rust addon at ${builtPath}, but it was not found.`)
  process.exit(1)
}

fs.mkdirSync(releaseOutDir, { recursive: true })
fs.copyFileSync(builtPath, targetNodePath)
console.log(`Built A2L N-API addon: ${path.relative(repoRoot, targetNodePath)}`)
