// Explicit memory runtime mode. Never derive authority from service availability.
export const MODES = Object.freeze(['builtin', 'hanlin-service'])

export function resolveMode(input = {}) {
  const mode = MODES.includes(input.memoryMode) ? input.memoryMode : 'builtin'
  if (mode === 'builtin') {
    return { mode, writable: true, serviceRequired: false, note: '王朝保持原有独立安装兼容' }
  }
  if (!input.serviceAvailable) {
    return { mode, writable: false, serviceRequired: true, code: 'SERVICE_UNAVAILABLE', note: '服务不可用时返回明确不可用，不自动回退' }
  }
  return { mode, writable: true, serviceRequired: true, note: '翰林院为唯一权威写入者' }
}
