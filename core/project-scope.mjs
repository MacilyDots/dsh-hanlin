// Explicit project mapping: trusted cwd only. Git roots are suggestions, never grants.
import path from 'node:path'
import { canonicalDir } from './file-lock.mjs'

const norm = (p) => {
  if (typeof p !== 'string' || !p) return null
  try {
    const real = canonicalDir(p)
    return process.platform === 'win32' ? real.toLowerCase() : real
  } catch {
    const fallback = path.resolve(p)
    return process.platform === 'win32' ? fallback.toLowerCase() : fallback
  }
}

export function createProjectScope(entries = []) {
  const map = new Map()
  for (const item of entries) {
    if (!item || typeof item.projectId !== 'string' || !item.projectId) continue
    const root = norm(item.root)
    if (!root || map.has(root)) throw Object.assign(new Error('项目映射冲突'), { code: 'PROJECT_SCOPE_CONFLICT' })
    map.set(root, item.projectId)
  }
  return {
    canonicalRoot(cwd) { return norm(cwd) },
    projectIdFor(cwd) {
      const root = norm(cwd)
      if (!root) return { ok: false, code: 'NO_TRUSTED_CWD', projectId: 'cwd:' }
      // SECURITY: explicit roots only; longest-prefix match, never Git ancestry.
      // COMPAT: unregistered cwd keeps the old cwd:<canonical> isolation behavior.
      let match = null
      for (const [registeredRoot, projectId] of map) {
        const rel = path.relative(registeredRoot, root)
        const outside = rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)
        if (!outside) {
          if (!match || registeredRoot.length > match.root.length) match = { root: registeredRoot, projectId }
        }
      }
      if (match) return { ok: true, projectId: match.projectId }
      // Unregistered cwd gets only its own isolated canonical scope; no parent fallback.
      return { ok: true, projectId: `cwd:${root}`, unregistered: true }
    },
  }
}
