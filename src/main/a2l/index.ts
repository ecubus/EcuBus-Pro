/**
 * TypeScript wrapper and mtime-aware document cache for the Rust N-API A2L
 * parser (`src/main/a2l/build/Release/a2l.node`).
 */
import fs from 'fs/promises'
import path from 'path'
import a2lAddon from './build/Release/a2l.node'
import type {
  A2lContent,
  A2lGroup,
  A2lSummary,
  A2lSymbol,
  A2lSymbolQuery,
  A2lSymbolQueryResult,
  A2lXcpIfData
} from '../share/a2l'

/** Stateful Rust-backed A2L document handle exposed by `a2l.node`. */
export interface A2lDocument {
  getSummary(): A2lSummary
  getContent(moduleName?: string): A2lContent
  getXcpIfData(moduleName?: string): A2lXcpIfData | null
  getGroups(moduleName?: string): A2lGroup[]
  getSymbol(name: string, moduleName?: string): A2lSymbol | null
  querySymbols(filter?: A2lSymbolQuery): A2lSymbolQueryResult
  close(): void
}

interface A2lNativeAddon {
  openA2lFile(filePath: string, strict?: boolean): Promise<A2lDocument>
  openA2lFileSync(filePath: string, strict?: boolean): A2lDocument
  openA2lString(content: string, strict?: boolean): Promise<A2lDocument>
  openA2lStringSync(content: string, strict?: boolean): A2lDocument
}

const nativeAddon = a2lAddon as A2lNativeAddon

/** Asynchronously parse an A2L file on the Rust N-API worker pool. */
export function openA2lFile(filePath: string, strict = false): Promise<A2lDocument> {
  return nativeAddon.openA2lFile(filePath, strict)
}

/** Synchronously parse an A2L file. */
export function openA2lFileSync(filePath: string, strict = false): A2lDocument {
  return nativeAddon.openA2lFileSync(filePath, strict)
}

/** Asynchronously parse A2L text on the Rust N-API worker pool. */
export function openA2lString(content: string, strict = false): Promise<A2lDocument> {
  return nativeAddon.openA2lString(content, strict)
}

/** Synchronously parse A2L text. */
export function openA2lStringSync(content: string, strict = false): A2lDocument {
  return nativeAddon.openA2lStringSync(content, strict)
}

/** Resolve an A2L path that may be relative to the active project directory. */
export function resolveA2lFilePath(filePath: string, projectPath?: string): string {
  const trimmed = filePath.trim()
  if (!trimmed) {
    throw new Error('A2L file path is required')
  }
  if (path.isAbsolute(trimmed) || !projectPath) {
    return path.resolve(trimmed)
  }
  return path.resolve(projectPath, trimmed)
}

interface CacheEntry {
  doc: A2lDocument
  mtimeMs: number
  size: number
  strict: boolean
}

const MAX_CACHE_ENTRIES = 16
const docCache = new Map<string, CacheEntry>()

/**
 * Load a parsed {@link A2lDocument} from disk, reusing the cached Rust AST
 * when the file's mtime, size, and strict mode have not changed.
 */
export async function getCachedA2lDocument(
  filePath: string,
  options?: { projectPath?: string; strict?: boolean }
): Promise<{ resolvedPath: string; doc: A2lDocument }> {
  const strict = options?.strict ?? false
  const resolvedPath = resolveA2lFilePath(filePath, options?.projectPath)
  const stat = await fs.stat(resolvedPath)
  const cacheKey = `${resolvedPath}::${strict ? '1' : '0'}`

  const existing = docCache.get(cacheKey)
  if (existing && existing.mtimeMs === stat.mtimeMs && existing.size === stat.size) {
    // Refresh LRU order
    docCache.delete(cacheKey)
    docCache.set(cacheKey, existing)
    return { resolvedPath, doc: existing.doc }
  }

  if (existing) {
    docCache.delete(cacheKey)
    try {
      existing.doc.close()
    } catch {
      /* ignore */
    }
  }

  const doc = await openA2lFile(resolvedPath, strict)

  if (docCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = docCache.keys().next().value
    if (oldestKey !== undefined) {
      const oldest = docCache.get(oldestKey)
      docCache.delete(oldestKey)
      try {
        oldest?.doc.close()
      } catch {
        /* ignore */
      }
    }
  }

  docCache.set(cacheKey, {
    doc,
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    strict
  })

  return { resolvedPath, doc }
}

/** Close and drop all cached Rust A2L documents. */
export function clearA2lCache(): void {
  for (const entry of docCache.values()) {
    try {
      entry.doc.close()
    } catch {
      /* ignore */
    }
  }
  docCache.clear()
}
