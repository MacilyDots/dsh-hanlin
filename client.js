window.__ModuleLoader__.load({
  id: 'dsh-hanlin',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const STYLE_ID = 'dsh-hanlin-ui-style'
    const STYLE_CSS = `
.hl-wrap {
  --hl-bg: var(--ldr-bg, #f7f3eb);
  --hl-surface: var(--ldr-surface, #fffdf8);
  --hl-card: var(--ldr-surface, #fffdf8);
  --hl-fg: var(--ldr-fg, #241f1a);
  --hl-muted: var(--ldr-muted, #6f665b);
  --hl-border: var(--ldr-border, rgba(36, 31, 26, 0.1));
  --hl-accent: var(--ldr-accent, #b03a2e);
  --hl-accent-soft: var(--ldr-accent-bg, rgba(176, 58, 46, 0.08));
  --hl-ok: var(--ldr-ok, #176f54);
  --hl-ok-soft: var(--ldr-ok-bg, rgba(23, 111, 84, 0.09));
  --hl-warn: var(--ldr-warn, #a96712);
  --hl-warn-soft: var(--ldr-warn-bg, rgba(169, 103, 18, 0.09));
  --hl-danger: var(--ldr-accent, #b03a2e);
  --hl-danger-soft: var(--ldr-accent-bg, rgba(176, 58, 46, 0.08));
  box-sizing: border-box;
  width: 100%;
  max-width: 1320px;
  margin: 0 auto;
  padding: 18px 24px 128px;
  color: var(--hl-fg);
  background: var(--hl-bg);
  font-family: "Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif;
  font-size: 13px;
  line-height: 1.5;
  font-variant-numeric: tabular-nums;
}
@media (prefers-color-scheme: dark) {
  .hl-wrap {
    --hl-bg: var(--ldr-bg, #171310);
    --hl-surface: var(--ldr-surface, #211c18);
    --hl-card: var(--ldr-surface, #211c18);
    --hl-fg: var(--ldr-fg, #eee7dc);
    --hl-muted: var(--ldr-muted, #b0a397);
    --hl-border: var(--ldr-border, rgba(245, 235, 220, 0.1));
    --hl-accent: var(--ldr-accent, #e2735e);
    --hl-accent-soft: var(--ldr-accent-bg, rgba(226, 115, 94, 0.14));
    --hl-ok: var(--ldr-ok, #38bd90);
    --hl-ok-soft: var(--ldr-ok-bg, rgba(56, 189, 144, 0.12));
    --hl-warn: var(--ldr-warn, #e6ab4d);
    --hl-warn-soft: var(--ldr-warn-bg, rgba(230, 171, 77, 0.12));
    --hl-danger: var(--ldr-accent, #e2735e);
    --hl-danger-soft: var(--ldr-accent-bg, rgba(226, 115, 94, 0.14));
  }
}
.hl-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--hl-border);
}
.hl-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.hl-title {
  margin: 0;
  font-size: 17px;
  font-weight: 600;
}
.hl-sub {
  font-size: 11px;
  color: var(--hl-muted);
  letter-spacing: 0.08em;
}
.hl-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  background: var(--hl-surface);
  border: 1px solid var(--hl-border);
  color: var(--hl-muted);
}
.hl-pill.warn {
  background: var(--hl-warn-soft);
  border-color: transparent;
  color: var(--hl-warn);
}
.hl-pill.ok {
  background: var(--hl-ok-soft);
  border-color: transparent;
  color: var(--hl-ok);
}
.hl-pill.accent {
  background: var(--hl-accent-soft);
  border-color: transparent;
  color: var(--hl-accent);
}
.hl-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.hl-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 28px;
  padding: 0 11px;
  border-radius: 6px;
  border: 1px solid var(--hl-border);
  background: var(--hl-card);
  color: var(--hl-fg);
  font: inherit;
  font-size: 12px;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
}
.hl-btn:hover:not(:disabled) {
  background: var(--hl-surface);
}
.hl-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.hl-btn.primary {
  background: var(--hl-accent);
  border-color: var(--hl-accent);
  color: #ffffff;
}
.hl-btn.primary:hover:not(:disabled) {
  opacity: 0.92;
}
.hl-btn.sm {
  height: 24px;
  padding: 0 9px;
  font-size: 11px;
}
.hl-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 14px;
}
.hl-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 2px;
  border-bottom: 1px solid var(--hl-border);
}
.hl-tab {
  height: 30px;
  padding: 0 12px;
  border: 0;
  border-bottom: 2px solid transparent;
  border-radius: 0;
  background: transparent;
  color: var(--hl-muted);
  font: inherit;
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
}
.hl-tab.on {
  background: transparent;
  border-bottom-color: var(--hl-accent);
  color: var(--hl-fg);
  font-weight: 600;
}
.hl-search-group {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 280px;
  max-width: 440px;
}
.hl-input, .hl-select, .hl-textarea {
  box-sizing: border-box;
  border: 1px solid var(--hl-border);
  border-radius: 6px;
  background: var(--hl-card);
  color: var(--hl-fg);
  font: inherit;
  font-size: 12px;
}
.hl-input, .hl-select {
  height: 28px;
  padding: 0 10px;
}
.hl-select.sm {
  height: 24px;
  padding: 0 6px;
  font-size: 11px;
}
.hl-input {
  width: 100%;
}
.hl-textarea {
  width: 100%;
  min-height: 68px;
  padding: 8px 10px;
  resize: vertical;
}
.hl-batch-bar {
  margin-top: 10px;
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px solid var(--hl-border);
  background: var(--hl-surface);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 12px;
}
.hl-check-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  user-select: none;
}
.hl-batch-wrap {
  position: relative;
  display: inline-flex;
}
.hl-batch-menu {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  z-index: 30;
  min-width: 150px;
  padding: 5px;
  border-radius: 8px;
  border: 1px solid var(--hl-border);
  background: var(--hl-surface);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.18);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.hl-batch-menu button {
  text-align: left;
  padding: 8px 10px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--hl-fg);
  cursor: pointer;
  font-size: 12px;
  line-height: 1.2;
}
.hl-batch-menu button:hover {
  background: var(--hl-accent-soft);
}
.hl-batch-menu button.danger {
  color: var(--hl-danger);
}
.hl-batch-menu button.danger:hover {
  background: var(--hl-danger-soft);
}
.hl-batch-menu .hl-batch-hint {
  padding: 4px 10px 6px;
  color: var(--hl-muted);
  font-size: 11px;
  border-top: 1px solid var(--hl-border);
  margin-top: 2px;
}
.hl-drawer {
  margin-top: 14px;
  padding: 14px;
  border-radius: 8px;
  border: 1px solid var(--hl-border);
  background: var(--hl-surface);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.hl-form-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.hl-form-row > * {
  flex: 1 1 140px;
}
.hl-error {
  margin-top: 12px;
  padding: 9px 12px;
  border-radius: 6px;
  background: var(--hl-danger-soft);
  color: var(--hl-danger);
  font-size: 12px;
}
.hl-list {
  margin-top: 12px;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(340px, 1fr));
  align-items: start;
  gap: 12px;
}
.hl-card {
  min-width: 0;
  padding: 14px 16px;
  border-radius: 10px;
  border: 1px solid var(--hl-border);
  background: var(--hl-card);
  box-shadow: 0 1px 2px var(--ldr-shadow, rgba(35, 31, 27, 0.06));
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.hl-card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.hl-badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.hl-note {
  margin: 10px 0 0;
  font-size: 11px;
  color: var(--hl-muted);
}
@media (max-width: 640px) {
  .hl-wrap { padding: 12px 12px 128px; }
  .hl-list { grid-template-columns: 1fr; }
}
.hl-card-title {
  font-weight: 600;
  font-size: 13px;
}
.hl-card-body {
  min-width: 0;
  white-space: pre-wrap;
  word-break: break-word;
  overflow-wrap: anywhere;
  color: var(--hl-fg);
}
.hl-preview {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow: hidden;
  white-space: pre-wrap;
  word-break: break-word;
  overflow-wrap: anywhere;
}
.hl-classify-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--hl-surface);
  font-size: 11px;
  color: var(--hl-muted);
}
.hl-card-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 4px;
}
.hl-meta {
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 11px;
  color: var(--hl-muted);
}
.hl-detail {
  margin-top: 4px;
  padding: 10px;
  border-radius: 6px;
  background: var(--hl-surface);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  white-space: pre-wrap;
  word-break: break-all;
  color: var(--hl-muted);
}
.hl-empty {
  grid-column: 1 / -1;
  padding: 36px 16px;
  text-align: center;
  color: var(--hl-muted);
  border: 1px dashed var(--hl-border);
  border-radius: 8px;
}
.hl-disabled {
  padding: 28px 0;
  max-width: 560px;
}
.hl-disabled p {
  margin: 8px 0;
}
`

    function ensureStyle() {
      if (typeof document === 'undefined') return
      const existing = document.getElementById(STYLE_ID)
      if (existing) {
        if (existing.textContent !== STYLE_CSS) existing.textContent = STYLE_CSS
        return
      }
      const el = document.createElement('style')
      el.id = STYLE_ID
      el.textContent = STYLE_CSS
      document.head.appendChild(el)
    }

    function scrollPanelToTop(root) {
      if (!root) return
      root.scrollTop = 0
      const header = root.querySelector('[data-hanlin-header]')
      if (header && typeof header.scrollIntoView === 'function') {
        header.scrollIntoView({ block: 'start', inline: 'nearest' })
      }
      let node = root.parentElement
      while (node && node !== document.body && node !== document.documentElement) {
        const overflowY = getComputedStyle(node).overflowY
        if ((overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') && node.scrollHeight > node.clientHeight + 1) {
          node.scrollTop = 0
          break
        }
        node = node.parentElement
      }
    }

    function uiNoticeFor(status, data = {}) {
      if (status === 403) return { kind: 'forbidden', title: '权限拒绝。', detail: '宿主未授权当前会话访问翰林管理接口；请确认登录状态或 profile 权限。' }
      if (status === 404) return { kind: 'unavailable', title: '管理界面暂不可用。', detail: '管理路由未注册、插件尚未加载或宿主正在重启；这不是权限拒绝，也不等于 uiEnabled=false。刷新页面或重启 DSH 后重试。' }
      if (data?.uiEnabled === false) return { kind: 'disabled', title: '管理界面已关闭。', detail: '当前 profile 的 dsh-hanlin 配置为 uiEnabled: false；改为 true 并重启 DSH 后启用。核心记忆工具不受影响。' }
      return { kind: 'enabled', title: '', detail: '' }
    }

    async function api(path, options = {}) {
      const res = await fetch(`/api/dsh-hanlin${path}`, {
        credentials: 'same-origin',
        headers: options.body ? { 'content-type': 'application/json' } : undefined,
        ...options,
      })
      const data = await res.json().catch(() => null)
      if (!res.ok || !data?.ok) {
        const err = new Error(data?.error || data?.message || data?.code || `HTTP ${res.status}`)
        err.status = res.status
        err.code = data?.code
        throw err
      }
      return data
    }

    const STATUS_LABELS = {
      candidate: '待审核',
      active: '已生效',
      superseded: '已替代',
      archived: '已归档',
      invalid: '已失效',
    }

    const LAYER_LABELS = {
      M0: 'M0 底档',
      M1: 'M1 随记',
      M2: 'M2 实录',
      M3: 'M3 决议',
      M4: 'M4 律令',
    }

    const KIND_LABELS = {
      Fact: '事实',
      Decision: '决策',
      Claim: '主张',
      Hypothesis: '假设',
      Verdict: '决策',
      Rule: '律令',
    }
    const kindLabel = (layer, kind) => (layer === 'M4' ? '律令' : (KIND_LABELS[kind] || kind || '未标注'))

    function suggestLocally(title = '', content = '') {
      const text = `${title} ${content}`
      if (/(禁止|必须|永远不要|切勿|严禁|规则|约定|偏好|规范|纪律|不得)/.test(text)) {
        return { layer: 'M4', kind: 'Rule', reason: '含规则/约束语义' }
      }
      if (/(决定|裁决|选用|方案|架构|弃用|替代|切换|采用|结论)/.test(text)) {
        return { layer: 'M3', kind: 'Decision', reason: '含决策/方案语义' }
      }
      if (/(待办|进度|下一步|当前任务|临时|正在)/.test(text)) {
        return { layer: 'M1', kind: 'Claim', reason: '含短期任务/进度语义' }
      }
      return { layer: 'M2', kind: 'Fact', reason: '项目事实/技术根因' }
    }

    const STATUS_TABS = [
      { id: 'all', label: '全部' },
      { id: 'candidate', label: '待审核' },
      { id: 'active', label: '已生效' },
      { id: 'locked', label: '已锁定' },
      { id: 'superseded', label: '已替代' },
      { id: 'archived', label: '已归档' },
    ]

    function memoSource(row) {
      const source = row.source
      const prefix = 'hanlin-memo:'
      if (source?.kind !== 'project_fact' || !source.ref?.startsWith(prefix) || !source.versionId || !row.projectId) return null
      return { projectId: row.projectId, sourceId: source.ref.slice(prefix.length), version: source.versionId }
    }

    function formatTime(ts) {
      if (!Number.isSafeInteger(ts) || ts <= 0) return '-'
      try {
        return new Date(ts).toLocaleString('zh-CN', { hour12: false })
      } catch {
        return String(ts)
      }
    }

    const SYNC_PREVIEW_KEY = 'hanlin.dsh.last-free-preview.v1'
    function syncPreviewStorage() {
      try { return globalThis.localStorage ?? globalThis.window?.localStorage ?? null } catch { return null }
    }
    function readCachedSyncPreview() {
      try {
        const value = JSON.parse(syncPreviewStorage()?.getItem(SYNC_PREVIEW_KEY) ?? 'null')
        return value && typeof value === 'object' && typeof value.planId === 'string' ? value : null
      } catch { return null }
    }
    function saveSyncPreview(preview) {
      try { syncPreviewStorage()?.setItem(SYNC_PREVIEW_KEY, JSON.stringify(preview)) } catch {}
    }

    // 卡片只展示可读摘要；详情区域继续使用未经改动的原始 content。
    function cardText(content) {
      if (typeof content !== 'string') return content
      try {
        const value = JSON.parse(content)
        if (value && typeof value === 'object' && !Array.isArray(value)
          && typeof value.summary === 'string' && value.summary.trim()) return value.summary.trim()
      } catch {}
      return content
    }

    // 折叠预览：DOM 里始终是完整正文，只用 CSS 限两行；只有实际被截断时才出现展开动作。
    function PreviewText({ content, expanded, onToggle }) {
      const display = cardText(content)
      const boxRef = React.useRef(null)
      const [clipped, setClipped] = React.useState(false)
      React.useLayoutEffect(() => {
        const el = boxRef.current
        if (!el) return
        const measure = () => {
          if (!expanded) setClipped(el.scrollHeight > el.clientHeight + 1)
        }
        measure()
        if (typeof ResizeObserver === 'undefined') return
        const observer = new ResizeObserver(measure)
        observer.observe(el)
        return () => observer.disconnect()
      }, [display, expanded])
      return h('div', { className: 'hl-card-body' },
        h('div', { ref: boxRef, className: expanded ? undefined : 'hl-preview' }, display),
        clipped ? h('button', {
          type: 'button',
          className: 'hl-btn sm',
          style: { marginTop: 4 },
          'aria-expanded': expanded ? 'true' : 'false',
          onClick: onToggle,
        }, expanded ? '收起' : '展开全文') : null)
    }

    function defaultDraftFor(r) {
      const sug = r.suggested || {}
      const baseLayer = r.layer || 'M2'
      // 审核下拉框默认尊重候选原有层级；绝不因启发式关键词自动把普通候选默认升成最高级 M4 律令。
      const layer = r.layer ? baseLayer : (sug.layer && sug.layer !== 'M4' ? sug.layer : baseLayer)
      const baseKind = r.kind || r.type || 'Fact'
      const kind = layer === 'M4' ? 'Rule' : (r.layer ? baseKind : (sug.kind || baseKind))
      const scope = layer === 'M4' && r.scope === 'global' ? 'global' : 'project'
      return { layer, kind, scope }
    }

    function HanlinView() {
      ensureStyle()
      const rootRef = React.useRef(null)
      const [statusFilter, setStatusFilter] = React.useState('all')
      const [layerFilter, setLayerFilter] = React.useState('')
      const [q, setQ] = React.useState('')
      const [rows, setRows] = React.useState([])
      const [counts, setCounts] = React.useState({ active: 0, candidate: 0, locked: 0, archived: 0, superseded: 0, invalid: 0 })
      const [total, setTotal] = React.useState(0)
      const [projectRoots, setProjectRoots] = React.useState([])
      const [loading, setLoading] = React.useState(false)
      const [uiEnabled, setUiEnabled] = React.useState(true)
      const [uiNotice, setUiNotice] = React.useState('')
      const [busyId, setBusyId] = React.useState(null)
      const [error, setError] = React.useState('')
      const [expanded, setExpanded] = React.useState({})
      const [detailIds, setDetailIds] = React.useState({})
      const [selectedIds, setSelectedIds] = React.useState({})
      const [batchMenuOpen, setBatchMenuOpen] = React.useState(false)
      const [drafts, setDrafts] = React.useState({})
      const [reviseTarget, setReviseTarget] = React.useState(null)
      const [reviseContent, setReviseContent] = React.useState('')
      const [reviseReason, setReviseReason] = React.useState('')
      const [reviseLayer, setReviseLayer] = React.useState('M2')
      const [reviseKind, setReviseKind] = React.useState('Fact')
      // 二次确认用组件内状态，不用原生 confirm（本仓 UI 约定）
      const [pendingPurge, setPendingPurge] = React.useState(null)
      const [restoreTarget, setRestoreTarget] = React.useState(null)
      const [restoreReason, setRestoreReason] = React.useState('')
      const [editTarget, setEditTarget] = React.useState(null)
      const [editTitle, setEditTitle] = React.useState('')
      const [editContent, setEditContent] = React.useState('')
      const [showCreate, setShowCreate] = React.useState(false)
      const [createLayer, setCreateLayer] = React.useState('M2')
      const [createKind, setCreateKind] = React.useState('Fact')
      const [createScope, setCreateScope] = React.useState('project')
      const [createProjectId, setCreateProjectId] = React.useState('')
      const [createTitle, setCreateTitle] = React.useState('')
      const [createContent, setCreateContent] = React.useState('')
      const [memoDraft, setMemoDraft] = React.useState(null)
      const [memoNotice, setMemoNotice] = React.useState('')
      const [memoReview, setMemoReview] = React.useState(null)
      const [memoOriginal, setMemoOriginal] = React.useState(null)
      // 运行状态/体检面板与自动记忆紧急开关（/amc-status、/vpe-status、/checkup、/pause、/resume）
      const [diagOpen, setDiagOpen] = React.useState(false)
      const [diag, setDiag] = React.useState(null)
      const [diagBusy, setDiagBusy] = React.useState(false)
      const [paused, setPaused] = React.useState(false)
      // 0.4.5：两段式扫描 Agent 对话。预览与确认严格分离，确认按钮是唯一 run 入口。
      const [syncOpen, setSyncOpen] = React.useState(false)
      const [syncPreviewBusy, setSyncPreviewBusy] = React.useState(false)
      const [syncSubmitting, setSyncSubmitting] = React.useState(false)
      const syncAbortRef = React.useRef(null)
      const syncPreviewSeq = React.useRef(0)
      React.useEffect(() => () => {
        syncPreviewSeq.current += 1
        syncAbortRef.current?.abort()
        syncAbortRef.current = null
      }, [])
      const [syncNotice, setSyncNotice] = React.useState('')
      const [syncPreview, setSyncPreview] = React.useState(null)
      // 后台提炼任务状态：running 时轮询 /extract-sync/status；结束后停轮询并提示完成。
      const [syncJob, setSyncJob] = React.useState(null)
      const [syncDone, setSyncDone] = React.useState(null)
      const [syncTick, setSyncTick] = React.useState(0)
      const syncPrevStatusRef = React.useRef(null)
      const syncJobActive = syncJob?.status === 'running'
      const syncBusy = syncPreviewBusy || syncSubmitting || syncJobActive
      const [syncSelection, setSyncSelection] = React.useState({ dsh: true, antigravity: true, codex: true, chatgpt: true })
      const [syncLimits, setSyncLimits] = React.useState({ maxUsd: '', maxWindows: '' })

      const load = React.useCallback(async (opts = {}) => {
        const nextStatus = opts.status ?? statusFilter
        const nextLayer = opts.layer ?? layerFilter
        const nextQ = opts.q ?? q
        setLoading(true)
        setError('')
        setMemoOriginal(null)
        setMemoReview(null)
        try {
          const params = new URLSearchParams()
          if (nextStatus) params.set('status', nextStatus)
          if (nextLayer) params.set('layer', nextLayer)
          if (nextQ.trim()) params.set('q', nextQ.trim())
          params.set('limit', '100')
          const statusRes = await api('/status')
          if (statusRes?.uiEnabled === false) {
            setUiEnabled(false)
            setUiNotice('disabled')
            setLoading(false)
            return
          }
          setUiEnabled(true)
          setUiNotice('')
          const listRes = await api(`/list?${params.toString()}`)
          const list = Array.isArray(listRes.entries) ? listRes.entries : []
          setRows(list)
          setDrafts((prev) => {
            const next = { ...prev }
            for (const item of list) {
              if (item.status === 'candidate' && !next[item.id]) {
                next[item.id] = defaultDraftFor(item)
              }
            }
            return next
          })
          setSelectedIds((prev) => {
            const candidateSet = new Set(list.filter((x) => x.status === 'candidate').map((x) => x.id))
            const next = {}
            for (const id of Object.keys(prev)) {
              if (prev[id] && candidateSet.has(id)) next[id] = true
            }
            return next
          })
          if (listRes.counts) setCounts(listRes.counts)
          setTotal(Number(listRes.total) || 0)
          if (statusRes?.projectRoots) {
            setProjectRoots(statusRes.projectRoots)
            setCreateProjectId((prev) => prev || (statusRes.projectRoots[0]?.projectId ?? ''))
          }
        } catch (e) {
          const notice = uiNoticeFor(e?.status, e)
          if (notice.kind === 'forbidden' || notice.kind === 'unavailable') {
            setUiEnabled(false)
            setUiNotice(notice.kind)
          } else {
            setError(`加载失败：${String(e?.message ?? e)}（若刚更新插件，请刷新页面或重启 DSH）`)
          }
        } finally {
          setLoading(false)
        }
      }, [statusFilter, layerFilter, q])

      React.useEffect(() => {
        // 切换筛选等于换了一批条目，未提交的恢复输入不应跨批次残留。
        setRestoreTarget(null)
        setRestoreReason('')
        load()
      }, [statusFilter, layerFilter])

      const syncCompletionNotice = (job) => {
        const run = job?.run
        return {
          jobId: job?.jobId ?? null,
          status: job?.status ?? 'idle',
          inserted: run?.summary?.pending_inserted ?? 0,
          blocked: run?.summary?.gate_blocked ?? 0,
          costUsd: run?.actual_cost_usd,
          error: job?.error?.message ?? '',
        }
      }
      const applySyncJob = (rawJob) => {
        const raw = rawJob && typeof rawJob === 'object' && typeof rawJob.status === 'string' ? rawJob : null
        const next = raw && raw.status !== 'idle' ? raw : null
        const nextStatus = next?.status ?? 'idle'
        const prevStatus = syncPrevStatusRef.current
        syncPrevStatusRef.current = nextStatus
        setSyncJob(next)
        if (next && (nextStatus === 'completed' || nextStatus === 'partial')) {
          setSyncDone(syncCompletionNotice(next))
          if (prevStatus === 'running') {
            // 运行 → 完成：只自动刷新待审核列表，不自动确认/晋升任何候选。
            setStatusFilter('candidate')
            setPendingPurge(null)
            setError('')
            Promise.resolve(load({ status: 'candidate', q: '' })).catch(() => {})
          }
        } else if (next && nextStatus === 'failed' && prevStatus === 'running') {
          setSyncDone({ ...syncCompletionNotice(next), status: 'failed' })
        }
      }
      const refreshSyncStatus = async () => {
        try {
          const res = await api('/extract-sync/status')
          applySyncJob(res?.job ?? null)
        } catch {}
      }
      React.useEffect(() => {
        // 首次加载恢复后台任务：只读查询一次，不自动发起提炼。
        let alive = true
        ;(async () => {
          try {
            const res = await api('/extract-sync/status')
            if (!alive) return
            const job = res?.job && typeof res.job === 'object' && typeof res.job.status === 'string' ? res.job : null
            if (!job || job.status === 'idle') {
              syncPrevStatusRef.current = 'idle'
              setSyncJob(null)
              return
            }
            syncPrevStatusRef.current = job.status
            setSyncJob(job)
            if (job.status === 'completed' || job.status === 'partial') setSyncDone(syncCompletionNotice(job))
          } catch {}
        })()
        return () => { alive = false }
      }, [])
      React.useEffect(() => {
        if (!syncJobActive) return undefined
        let alive = true
        const timer = setInterval(async () => {
          try {
            const res = await api('/extract-sync/status')
            if (alive) applySyncJob(res?.job ?? null)
          } catch {}
        }, 2000)
        return () => { alive = false; clearInterval(timer) }
      }, [syncJobActive, syncJob?.jobId])
      React.useEffect(() => {
        if (!syncJobActive) return undefined
        const timer = setInterval(() => setSyncTick(Date.now()), 1000)
        return () => clearInterval(timer)
      }, [syncJobActive])

      const loadDiag = React.useCallback(async () => {
        setDiagBusy(true)
        try {
          const [amc, vpe, checkup] = await Promise.all([
            api('/amc-status').catch((e) => ({ ok: false, code: String(e?.message ?? e) })),
            api('/vpe-status').catch((e) => ({ ok: false, code: String(e?.message ?? e) })),
            api('/checkup').catch((e) => ({ ok: false, code: String(e?.message ?? e) })),
          ])
          setDiag({ amc, vpe, checkup })
          setPaused(amc?.paused === true)
        } finally {
          setDiagBusy(false)
        }
      }, [])

      const togglePause = async () => {
        setDiagBusy(true)
        setError('')
        try {
          const next = !paused
          await api(next ? '/pause' : '/resume', { method: 'POST', body: JSON.stringify({ confirm: true }) })
          setPaused(next)
          await loadDiag()
        } catch (e) {
          setError(`切换失败：${String(e?.message ?? e)}`)
        } finally {
          setDiagBusy(false)
        }
      }

      React.useLayoutEffect(() => {
        scrollPanelToTop(rootRef.current)
      }, [])

      const runAction = async (id, path, payload) => {
        setBusyId(id)
        setError('')
        try {
          await api(path, { method: 'POST', body: JSON.stringify({ ...payload, confirm: true }) })
          await load()
        } catch (e) {
          setError(String(e?.message ?? e))
        } finally {
          setBusyId(null)
        }
      }

      const saveCandidateEdit = async (row, draft) => {
        if (!editContent.trim()) { setError('记忆正文不能为空'); return }
        setBusyId(row.id)
        setError('')
        try {
          await api('/verify', {
            method: 'POST',
            body: JSON.stringify({
              id: row.id,
              title: editTitle.trim() || undefined,
              content: editContent.trim(),
              layer: draft.layer,
              kind: draft.kind,
              scope: draft.layer === 'M4' ? draft.scope : 'project',
              reason: 'ui edit candidate and verify',
              confirm: true,
            }),
          })
          setEditTarget(null)
          await load()
        } catch (e) {
          setError(String(e?.message ?? e))
        } finally {
          setBusyId(null)
        }
      }

      const candidateRows = rows.filter((r) => r.status === 'candidate' && !memoSource(r))
      const chosenIds = candidateRows.map((r) => r.id).filter((id) => selectedIds[id] === true)
      const allCandidatesSelected = candidateRows.length > 0 && chosenIds.length === candidateRows.length

      const toggleSelectAll = (checked) => {
        const next = {}
        if (checked) {
          for (const r of candidateRows) next[r.id] = true
        }
        setSelectedIds(next)
      }

      const runBatch = async (action) => {
        if (chosenIds.length === 0) return
        setBatchMenuOpen(false)
        setBusyId('__batch__')
        setError('')
        try {
          const items = chosenIds.map((id) => {
            const row = candidateRows.find((r) => r.id === id)
            if (action !== 'verify') return { id }
            const d = drafts[id] || (row ? defaultDraftFor(row) : {})
            return {
              id,
              layer: d.layer,
              kind: d.kind,
              scope: d.layer === 'M4' ? d.scope : 'project',
            }
          })
          const res = await api('/batch', {
            method: 'POST',
            body: JSON.stringify({ action, items, confirm: true, reason: `ui batch ${action}` }),
          })
          const label = action === 'verify' ? '确认' : action === 'reject' ? '拒绝' : '归档'
          if (res.failed > 0) {
            setError(`批量${label}完成：成功 ${res.succeeded} 条，失败 ${res.failed} 条`)
          }
          setSelectedIds({})
          await load()
        } catch (e) {
          setError(String(e?.message ?? e))
        } finally {
          setBusyId(null)
        }
      }

      // 物理清理：只对失效/归档条目生效，且必须二次确认。
      // flow=true 时只清 amc-event 自动流水账；否则清勾选的 id。
      const runPurge = async (ids, flow, label) => {
        if (!flow && (!Array.isArray(ids) || ids.length === 0)) return
        const key = flow ? 'flow' : ids.join(',')
        // 第一次点击只武装确认；第二次点击同一入口才执行（不用原生 confirm）。
        if (!pendingPurge || pendingPurge.key !== key) {
          setPendingPurge({ key, ids, flow, label })
          setError(`再次点击「${label}」确认：将物理删除${flow ? '所有自动流水账失效条目' : `${ids.length} 条选中条目`}，删除后只能从审计追溯，不可恢复。`)
          return
        }
        setPendingPurge(null)
        setBatchMenuOpen(false)
        setBusyId('__purge__')
        setError('')
        try {
          const res = await api('/purge', {
            method: 'POST',
            body: JSON.stringify(flow ? { flowOnly: true, confirm: true } : { ids, confirm: true }),
          })
          setError(`清理完成：删除 ${res.removed ?? 0} 条，剩余 ${res.remaining ?? '?'} 条`)
          setSelectedIds({})
          await load()
        } catch (e) {
          setError(String(e?.message ?? e))
        } finally {
          setBusyId(null)
        }
      }

      // 取消待确认的物理删除：回到原入口，不发任何请求。
      const cancelPurge = () => {
        setPendingPurge(null)
        setError('')
      }

      const submitCreate = async (ev) => {
        ev.preventDefault()
        if (!createContent.trim()) { setError('记忆正文不能为空'); return }
        setBusyId('__create__')
        setError('')
        try {
          await api('/entry', {
            method: 'POST',
            body: JSON.stringify({
              layer: createLayer,
              kind: createKind,
              scope: createScope,
              projectId: createScope === 'global' ? undefined : (createProjectId.trim() || undefined),
              title: createTitle.trim() || undefined,
              content: createContent.trim(),
              confirm: true,
            }),
          })
          setCreateTitle('')
          setCreateContent('')
          setShowCreate(false)
          await load()
        } catch (e) {
          setError(String(e?.message ?? e))
        } finally {
          setBusyId(null)
        }
      }

      const submitMemo = async (event) => {
        event.preventDefault()
        setBusyId('__memo__')
        setError('')
        setMemoNotice('')
        try {
          const result = await api('/import-memo', { method: 'POST', body: JSON.stringify({ ...memoDraft, confirm: true }) })
          setMemoDraft(null)
          setMemoNotice(result.duplicate ? `该版本已存在 · ${STATUS_LABELS[result.status] ?? result.status}` : '已导入待审核候选')
          setQ('')
          setLayerFilter('')
          setStatusFilter('all')
          await load({ status: 'all', q: '', layer: '' })
        } catch (e) {
          setError(`导入失败：${String(e?.message ?? e)}`)
        } finally {
          setBusyId(null)
        }
      }

      const openMemoReview = async (row, { projectId, sourceId }) => {
        setError('')
        setMemoReview({ id: row.id, loading: true })
        try {
          const params = new URLSearchParams({ projectId, sourceId, status: 'active', limit: '2' })
          const { entries } = await api(`/list?${params}`)
          if (!Array.isArray(entries) || entries.length > 1) throw new Error('无法确定唯一的同源现行版')
          setMemoReview((prev) => prev?.id === row.id ? { id: row.id, current: entries[0] ?? null, reason: '' } : prev)
        } catch (e) {
          setMemoReview((prev) => prev?.id === row.id ? null : prev)
          setError(`读取现行版失败：${String(e?.message ?? e)}`)
        }
      }

      const toggleMemoOriginal = async (row, source) => {
        if (memoOriginal?.id === row.id) { setMemoOriginal(null); return }
        setError('')
        setMemoOriginal({ id: row.id, loading: true })
        try {
          const result = await api(`/expand?${new URLSearchParams(source)}`)
          if (result.id !== row.id || result.source?.ref !== row.source.ref || result.source.versionId !== source.version
            || result.source.projectId !== source.projectId || result.source.note !== row.source.note || typeof result.markdown !== 'string') {
            throw new Error('返回原文与选中条目的来源不一致')
          }
          setMemoOriginal((prev) => prev?.id === row.id ? { id: row.id, markdown: result.markdown } : prev)
        } catch (e) {
          setMemoOriginal((prev) => prev?.id === row.id ? null : prev)
          setError(`读取来源原文失败：${String(e?.message ?? e)}`)
        }
      }

      const submitRevise = async (entry) => {
        if (!reviseContent.trim()) { setError('修正后的内容不能为空'); return }
        if (entry.scope === 'global' && reviseLayer !== 'M4') {
          setError('全局律令只能保持 M4；当前抽屉没有范围控件，不能改为其他层级')
          return
        }
        await runAction(entry.id, '/supersede', {
          id: entry.id,
          layer: reviseLayer,
          kind: reviseLayer === 'M4' ? 'Rule' : reviseKind,
          title: entry.title,
          projectId: entry.projectId,
          scope: entry.scope,
          content: reviseContent.trim(),
          reason: reviseReason.trim() || 'ui revision',
        })
        setReviseTarget(null)
        setReviseContent('')
        setReviseReason('')
      }

      // RESTORE：与修正抽屉同构。失败时保留输入，只有成功才清空并刷新队列。
      const submitRestore = async (entry) => {
        if (busyId) return
        const reason = restoreReason.trim()
        if (!reason) { setError('恢复理由不能为空'); return }
        setBusyId(entry.id)
        setError('')
        try {
          await api('/restore', { method: 'POST', body: JSON.stringify({ id: entry.id, reason, confirm: true }) })
          setRestoreTarget(null)
          setRestoreReason('')
          await load()
        } catch (e) {
          setError(`提议恢复失败：${String(e?.message ?? e)}`)
        } finally {
          setBusyId(null)
        }
      }

      const totalCount = (counts.active || 0) + (counts.candidate || 0) + (counts.superseded || 0) + (counts.archived || 0) + (counts.invalid || 0)
      const createSuggestion = createContent.trim() ? suggestLocally(createTitle, createContent) : null

      const syncProviders = (selection) => {
        const picked = []
        if (selection.dsh) picked.push('dsh')
        if (selection.antigravity) picked.push('antigravity')
        if (selection.codex) picked.push('codex')
        if (selection.chatgpt) picked.push('chatgpt_official', 'chatgpt_incremental')
        return picked
      }
      const positiveLimit = (value) => {
        if (value === '' || value === null || value === undefined) return undefined
        const n = Number(value)
        return Number.isFinite(n) && n > 0 ? n : undefined
      }
      const limitProblem = (limits) => {
        const usd = limits.maxUsd
        if (usd !== '' && usd !== null && usd !== undefined && (!Number.isFinite(Number(usd)) || Number(usd) <= 0)) {
          return '费用上限必须为正数；留空才表示本批不设费用上限。'
        }
        const windows = limits.maxWindows
        if (windows !== '' && windows !== null && windows !== undefined
          && (!Number.isSafeInteger(Number(windows)) || Number(windows) <= 0)) {
          return '窗口上限必须为正整数；留空才表示本批不设窗口上限。'
        }
        return ''
      }
      const previewScan = async (selection = syncSelection, limits = syncLimits) => {
        if (syncBusy || syncAbortRef.current) return
        const problem = limitProblem(limits)
        if (problem) { setSyncNotice(problem); return }
        const controller = new AbortController()
        const sequence = ++syncPreviewSeq.current
        syncAbortRef.current = controller
        setSyncPreviewBusy(true)
        setSyncDone(null)
        setSyncNotice('正在增量扫描授权会话并计算费用预估（$0，不发模型请求）…')
        try {
          const body = { providers: syncProviders(selection) }
          const maxUsd = positiveLimit(limits.maxUsd)
          const maxWindows = positiveLimit(limits.maxWindows)
          if (maxUsd !== undefined) body.maxUsd = maxUsd
          if (maxWindows !== undefined) body.maxWindows = maxWindows
          const p = await api('/extract-sync/preview', { method: 'POST', body: JSON.stringify(body), signal: controller.signal })
          if (controller.signal.aborted || sequence !== syncPreviewSeq.current) return
          setSyncPreview(p)
          saveSyncPreview(p)
          setSyncNotice(`免费预估已冻结：${p.planId}。确认前不会发起任何模型调用。`)
        } catch (e) {
          if (controller.signal.aborted || sequence !== syncPreviewSeq.current || e?.name === 'AbortError') return
          setSyncNotice(String(e?.message ?? e))
        } finally {
          if (sequence === syncPreviewSeq.current) {
            syncAbortRef.current = null
            setSyncPreviewBusy(false)
          }
        }
      }
      const cancelPreviewAndClose = () => {
        if (syncAbortRef.current) {
          syncPreviewSeq.current += 1
          const controller = syncAbortRef.current
          syncAbortRef.current = null
          controller.abort()
          setSyncPreviewBusy(false)
          setSyncNotice(syncPreview?.planId ? '已取消本次预估；保留最近一次免费结果。' : '已取消本次预估。')
        }
        // 后台提炼运行中只收起弹窗，不取消任务；预览中的请求才真正中止。
        setSyncOpen(false)
      }
      const openExtractSync = () => {
        setSyncOpen(true)
        if (syncJobActive) {
          setSyncNotice('后台提炼运行中；重新预估与确认提炼已禁用，进度会自动更新。')
          return
        }
        const recent = syncPreview?.planId ? syncPreview : readCachedSyncPreview()
        if (recent) {
          setSyncPreview(recent)
          setSyncNotice(`显示最近一次免费预估：${recent.planId}。可重新扫描预估。`)
        } else {
          setSyncNotice('选择来源与可选上限，再点击「开始免费预估」。')
        }
      }
      const confirmExtract = async () => {
        if (syncBusy || syncAbortRef.current || !syncPreview?.planId) return
        const problem = limitProblem(syncLimits)
        if (problem) { setSyncNotice(problem); return }
        setSyncSubmitting(true)
        setSyncDone(null)
        setSyncNotice('正在提交后台提炼；可在运行中收起弹窗继续操作，进度会自动更新。')
        try {
          const body = { planId: syncPreview.planId, confirm: true }
          const maxUsd = positiveLimit(syncLimits.maxUsd)
          const maxWindows = positiveLimit(syncLimits.maxWindows)
          if (maxUsd !== undefined) body.maxUsd = maxUsd
          if (maxWindows !== undefined) body.maxWindows = maxWindows
          const response = await api('/extract-sync/run', { method: 'POST', body: JSON.stringify(body) })
          const job = response?.job && typeof response.job === 'object' ? response.job : null
          if (job) {
            const normalized = job.status === 'idle' ? null : job
            const status = normalized?.status ?? 'idle'
            syncPrevStatusRef.current = status
            setSyncJob(normalized)
            if (status === 'running') {
              setSyncNotice('后台提炼已启动；可点击「后台运行」或遮罩收起弹窗，进度会自动更新。')
              return
            }
            if (status === 'completed' || status === 'partial') {
              setSyncDone(syncCompletionNotice(normalized))
              setSyncNotice(status === 'completed' ? '提炼执行完成，待审核列表已刷新。' : '本批已按上限停止，待审核列表已刷新；可调整上限后再确认下一批。')
              setStatusFilter('candidate')
              setPendingPurge(null)
              setError('')
              await load({ status: 'candidate', q: '' })
              return
            }
            setSyncDone({ ...syncCompletionNotice(normalized ?? {}), status: 'failed' })
            setSyncNotice(normalized?.error?.message ?? '提炼执行失败；失败窗口不推进水位线。')
            return
          }
          if (response?.run) {
            // 向后兼容旧后端同步返回 { ok:true, run }。
            const run = response.run
            const status = run.status === 'completed' || run.status === 'partial' ? run.status : 'failed'
            const legacyJob = { jobId: 'legacy-sync-run', planId: body.planId, status, startedAt: Date.now(), finishedAt: Date.now(), run }
            syncPrevStatusRef.current = status
            setSyncJob(legacyJob)
            const notice = syncCompletionNotice(legacyJob)
            if (status === 'failed') {
              setSyncDone({ ...notice, status: 'failed' })
              setSyncNotice('提炼执行失败；失败窗口不推进水位线。')
            } else {
              setSyncDone(notice)
              setSyncNotice(status === 'completed' ? '提炼执行完成，待审核列表已刷新。' : '本批已按上限停止，可调整上限后再确认下一批。')
              setStatusFilter('candidate')
              setPendingPurge(null)
              setError('')
              await load({ status: 'candidate', q: '' })
            }
            return
          }
          setSyncNotice('提炼任务未返回状态，请刷新后重试。')
        } catch (e) {
          setSyncNotice(String(e?.message ?? e))
          // 并发冲突（409）时拉回当前运行中任务，恢复状态条与轮询。
          if (e?.code === 'EXTRACT_SYNC_BUSY') await refreshSyncStatus()
        } finally {
          setSyncSubmitting(false)
        }
      }
      const syncTier = (tier) => syncPreview?.routing?.tiers?.[tier] ?? { windows: 0, model_id: '未提供', total_tokens: 0, estimated_usd: 0 }
      const fmtMoney = (v) => `$${Number(v ?? 0).toFixed(6)}`
      const syncNowMs = syncTick || Date.now()
      const syncElapsedSec = syncJob?.startedAt
        ? Math.max(0, Math.floor((((syncJob.finishedAt ?? syncNowMs) - syncJob.startedAt) / 1000)))
        : 0
      const syncTotalWindows = syncJob?.totalWindows || syncPreview?.windowization?.net_windows || 0
      const syncStatusBar = syncJobActive
        ? h('div', { className: 'hl-note', role: 'status', 'data-sync-bar': 'running', style: { display: 'flex', alignItems: 'center', gap: '8px' } },
          h('button', {
            type: 'button', className: 'hl-btn', 'data-sync-open': '1', onClick: openExtractSync,
          }, syncTotalWindows > 0
            ? `后台提炼中：${syncJob.completedWindows ?? 0}/${syncTotalWindows} 窗 · 已耗时 ${syncElapsedSec}s · 查看详情`
            : `后台提炼中：运行中 · 已耗时 ${syncElapsedSec}s · 查看详情`))
        : syncDone
          ? h('div', { className: 'hl-note', role: 'status', 'data-sync-bar': syncDone.status, style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' } },
            h('span', { 'data-sync-complete': '1' }, syncDone.status === 'failed'
              ? `后台提炼失败：${syncDone.error || '请查看详情'}`
              : `后台提炼${syncDone.status === 'partial' ? '部分完成' : '完成'}：新增待审 ${syncDone.inserted} · 门禁拦截 ${syncDone.blocked} · 实际费用 ${syncDone.costUsd === null || syncDone.costUsd === undefined ? '未知' : fmtMoney(syncDone.costUsd)}`),
            h('button', { type: 'button', className: 'hl-btn', 'data-sync-dismiss': '1', onClick: () => setSyncDone(null) }, '关闭提示'))
          : null
      const syncJobNote = syncJob ? h('div', { className: 'hl-note', role: 'status', 'data-sync-job': syncJob.status },
        syncJob.status === 'running'
          ? (syncTotalWindows > 0
            ? `后台提炼中：已完成 ${syncJob.completedWindows ?? 0}/${syncTotalWindows} 个冻结窗口 · 已耗时 ${syncElapsedSec}s。可收起弹窗，后台继续执行。`
            : `后台提炼中：运行中（旧版服务无逐窗进度事件） · 已耗时 ${syncElapsedSec}s。可收起弹窗，后台继续执行。`)
          : syncJob.status === 'failed'
            ? `执行失败：${syncJob.error?.message ?? '扫描服务不可用'}${syncJob.run?.summary ? `；新增待审 ${syncJob.run.summary.pending_inserted ?? 0}；门禁拦截 ${syncJob.run.summary.gate_blocked ?? 0}；实际费用 ${syncJob.run.actual_cost_usd === null || syncJob.run.actual_cost_usd === undefined ? '未知' : fmtMoney(syncJob.run.actual_cost_usd)}` : ''}`
            : `执行结果：${syncJob.status}；新增待审 ${syncJob.run?.summary?.pending_inserted ?? 0}；门禁拦截 ${syncJob.run?.summary?.gate_blocked ?? 0}；重复跳过 ${(syncJob.run?.summary?.duplicate_skipped ?? 0) + (syncJob.run?.summary?.duplicate_at_write ?? 0)}；已处理 ${syncJob.run?.summary?.processed ?? 0}；实际费用 ${syncJob.run?.actual_cost_usd === null || syncJob.run?.actual_cost_usd === undefined ? '未知' : fmtMoney(syncJob.run.actual_cost_usd)}。`) : null
      const syncPopup = syncOpen ? h('div', {
        role: 'dialog', 'aria-modal': 'true', 'aria-label': '扫描 Agent 对话',
        style: { position: 'fixed', inset: '0', zIndex: 10000, background: 'rgba(20,18,15,.38)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '6vh 16px' },
        onMouseDown: (ev) => { if (ev.target === ev.currentTarget) cancelPreviewAndClose() },
      }, h('div', { className: 'hl-drawer', style: { maxWidth: '780px', width: '100%', maxHeight: '84vh', overflow: 'auto', background: 'var(--hl-surface)', border: '1px solid var(--hl-border)', borderRadius: '12px', padding: '18px', boxShadow: '0 18px 60px rgba(0,0,0,.24)' } },
        h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' } },
          h('h3', { style: { margin: 0 } }, '扫描 Agent 对话'),
          h('button', {
            type: 'button', className: 'hl-btn',
            'data-sync-cancel': syncPreviewBusy ? '1' : undefined,
            'data-sync-background': (syncJobActive || syncSubmitting) && !syncPreviewBusy ? '1' : undefined,
            onClick: cancelPreviewAndClose,
          }, syncPreviewBusy ? '取消并关闭' : (syncJobActive || syncSubmitting) ? '后台运行' : '关闭')),
        h('p', { className: 'hl-meta' }, '两段式：先免费预估，再显式确认。所有产物只能进入「待审核」；不会自动晋升。Dot 与未授权工作区不参与提炼。'),
        h('div', { className: 'hl-form-row', 'data-sync-sources': '1' },
          ...[['dsh', 'DSH · 已授权工作区'], ['antigravity', 'Antigravity · 已授权工作区'], ['codex', 'Codex · 已授权工作区'], ['chatgpt', 'ChatGPT · 已授权白名单']].map(([key, label]) => h('label', { key }, h('input', {
            type: 'checkbox', name: 'sync-provider-' + key, checked: syncSelection[key], disabled: syncBusy,
            onChange: (e) => setSyncSelection({ ...syncSelection, [key]: e.target.checked }),
          }), ' ' + label))),
        h('div', { className: 'hl-form-row' },
          h('label', null, '本批费用上限（美元，可留空）', h('input', { className: 'hl-input', name: 'sync-max-usd', type: 'number', min: '0.000001', step: '0.01', value: syncLimits.maxUsd, disabled: syncBusy, onChange: (e) => setSyncLimits({ ...syncLimits, maxUsd: e.target.value }) })),
          h('label', null, '本批窗口上限（可留空）', h('input', { className: 'hl-input', name: 'sync-max-windows', type: 'number', min: '1', step: '1', value: syncLimits.maxWindows, disabled: syncBusy, onChange: (e) => setSyncLimits({ ...syncLimits, maxWindows: e.target.value }) })),
          h('button', { type: 'button', className: 'hl-btn', 'data-sync-free-preview': '1', disabled: syncBusy || !Object.values(syncSelection).some(Boolean), onClick: () => previewScan() }, syncPreviewBusy ? '预估中…' : syncPreview?.planId ? '重新扫描预估' : '开始免费预估')),
        syncNotice ? h('div', { className: 'hl-note', role: 'status', 'data-sync-status': '1' }, syncNotice) : null,
        syncPreview ? h('div', { 'data-sync-preview': syncPreview.planId },
          h('p', null, `发现授权会话 ${syncPreview.discovered} 个：DSH ${syncPreview.sources?.dsh ?? 0}，Antigravity ${syncPreview.sources?.antigravity ?? 0}，Codex ${syncPreview.sources?.codex ?? 0}，ChatGPT ${(syncPreview.sources?.chatgpt_official ?? 0) + (syncPreview.sources?.chatgpt_incremental ?? 0)}。`),
          h('p', { className: 'hl-meta' }, `已排除项：${JSON.stringify(syncPreview.excluded ?? {})}；Dot：${syncPreview.dotExcluded ? '明确排除提炼（原归档回读保留）' : '未知'}。私人 ChatGPT 未进入白名单，不枚举正文。`),
          h('p', null, `切分窗口 ${syncPreview.windowization?.total_windows ?? 0}，已有记忆预去重跳过 ${syncPreview.windowization?.dedupe_skipped_windows ?? 0}，净待提炼 ${syncPreview.windowization?.net_windows ?? 0} 窗。`),
          h('div', { 'data-sync-tier': 'simple' }, `简单档 ${syncTier('simple').windows} 窗 · ${syncTier('simple').model_id} · ${syncTier('simple').total_tokens} tokens · ${fmtMoney(syncTier('simple').estimated_usd)} · reasoning_effort=${syncTier('simple').settings?.reasoning_effort ?? 'high'}`),
          h('div', { 'data-sync-tier': 'complex' }, `复杂档 ${syncTier('complex').windows} 窗 · ${syncTier('complex').model_id} · ${syncTier('complex').total_tokens} tokens · ${fmtMoney(syncTier('complex').estimated_usd)} · reasoning_effort=low, json_object`),
          h('p', { 'data-sync-estimate': '1' }, `合计预估 ${syncPreview.estimate?.total_tokens ?? 0} tokens，约 ${fmtMoney(syncPreview.estimate?.estimated_usd)}。${syncPreview.estimate?.disclaimer ?? ''}`),
          h('p', { className: 'hl-meta' }, `分批建议：${syncPreview.batching?.note ?? ''} 建议每批最多 ${syncPreview.batching?.suggested_max_windows ?? '?'} 窗，约 ${fmtMoney(syncPreview.batching?.suggested_max_usd)}。`),
          h('button', { type: 'button', className: 'hl-btn primary', 'data-sync-confirm': '1', disabled: syncBusy || (syncPreview.windowization?.net_windows ?? 0) === 0, onClick: confirmExtract }, '确认提炼')) : null,
        syncJobNote,
        h('p', { className: 'hl-meta' }, '详情中的原始会话来源、节点键与逐字引文由 Pending 写入门禁保存；原文不会被本按钮改写。'))) : null

      if (!uiEnabled) {
        const notice = uiNoticeFor(uiNotice === 'forbidden' ? 403 : uiNotice === 'unavailable' ? 404 : null, { uiEnabled: false })
        return h('div', { className: 'hl-wrap' },
          h('div', { className: 'hl-disabled' },
            h('h2', { className: 'hl-title' }, '翰林院'),
            h('p', null, notice.title),
            h('p', { className: 'hl-meta' }, notice.detail)))
      }

      return h('div', { className: 'hl-wrap', ref: rootRef },
        h('div', { className: 'hl-header', 'data-hanlin-header': '1' },
          h('div', { className: 'hl-title-row' },
            h('h2', { className: 'hl-title' }, '翰林院'),
            h('span', { className: 'hl-sub' }, '记忆复核'),
            h('span', { className: 'hl-pill' }, `总计 ${totalCount}`),
            h('span', { className: 'hl-pill ok' }, `已生效 ${counts.active || 0}`),
            h('span', { className: `hl-pill${(counts.candidate || 0) > 0 ? ' warn' : ''}` }, `待审核 ${counts.candidate || 0}`),
            h('span', { className: 'hl-pill accent' }, `已锁定 ${counts.locked || 0}`)),
          h('div', { className: 'hl-actions' },
            h('button', {
              type: 'button',
              className: 'hl-btn primary',
              onClick: () => setShowCreate((v) => !v),
            }, showCreate ? '收起新建' : '新建记忆'),
            h('button', {
              type: 'button', className: 'hl-btn', disabled: busyId === '__memo__' || !projectRoots.length,
              onClick: () => {
                setMemoNotice('')
                setMemoDraft(memoDraft ? null : { projectId: projectRoots[0].projectId, sourceId: '', version: '', markdown: '' })
              },
            }, memoDraft ? '收起导入' : '导入备忘'),
            h('button', {
              type: 'button', className: 'hl-btn', 'data-hanlin-scan': '1',
              disabled: loading || syncPreviewBusy || syncSubmitting,
              onClick: openExtractSync,
            }, '扫描 Agent 对话'),
            h('button', {
              type: 'button',
              className: 'hl-btn',
              disabled: loading,
              onClick: () => load(),
            }, loading ? '刷新中...' : '刷新'))),

        syncStatusBar,
        syncPopup,
        memoDraft ? h('form', { className: 'hl-drawer', onSubmit: submitMemo },
          h('div', { className: 'hl-form-row' },
            h('label', null, '项目', h('select', {
              className: 'hl-select', value: memoDraft.projectId, required: true, name: 'projectId',
              onChange: (e) => setMemoDraft({ ...memoDraft, projectId: e.target.value }),
            }, [...new Set(projectRoots.map((root) => root.projectId))].map((id) => h('option', { key: id, value: id }, id)))),
            ...[['sourceId', '来源 ID'], ['version', '来源版本']].map(([field, label]) => h('label', { key: field }, label, h('input', {
              className: 'hl-input', value: memoDraft[field], pattern: '[a-z0-9](?:[a-z0-9_]|-){0,63}', required: true, name: field,
              onChange: (e) => setMemoDraft({ ...memoDraft, [field]: e.target.value }),
            })))),
          h('label', null, 'Markdown 原文', h('textarea', {
            className: 'hl-textarea', value: memoDraft.markdown, required: true, name: 'markdown',
            onChange: (e) => setMemoDraft({ ...memoDraft, markdown: e.target.value }),
          })),
          h('div', { className: 'hl-meta' }, '首行使用一级标题，并用一行「> 工作事实：」标记要审核的事实。同源新版沿用来源 ID，填写新版本。'),
          h('button', { type: 'submit', className: 'hl-btn primary', disabled: busyId === '__memo__' },
            busyId === '__memo__' ? '导入中…' : '确认导入为候选')) : null,
        memoNotice ? h('div', { className: 'hl-note', role: 'status' }, memoNotice) : null,

        showCreate ? h('form', { className: 'hl-drawer', onSubmit: submitCreate },
          h('div', { className: 'hl-form-row' },
            h('select', {
              className: 'hl-select',
              value: createLayer,
              onChange: (e) => {
                const v = e.target.value
                setCreateLayer(v)
                if (v === 'M4') setCreateKind('Rule')
                else if (createKind === 'Rule') setCreateKind('Fact')
              },
            },
              h('option', { value: 'M0' }, 'M0 · 底档'),
              h('option', { value: 'M1' }, 'M1 · 随记'),
              h('option', { value: 'M2' }, 'M2 · 实录'),
              h('option', { value: 'M3' }, 'M3 · 决议'),
              h('option', { value: 'M4' }, 'M4 · 律令')),
            createLayer !== 'M4' ? h('select', {
              className: 'hl-select',
              value: createKind,
              onChange: (e) => setCreateKind(e.target.value),
            },
              h('option', { value: 'Fact' }, KIND_LABELS.Fact),
              h('option', { value: 'Decision' }, KIND_LABELS.Decision),
              h('option', { value: 'Claim' }, KIND_LABELS.Claim),
              h('option', { value: 'Hypothesis' }, KIND_LABELS.Hypothesis)) : null,
            h('select', {
              className: 'hl-select',
              value: createScope,
              onChange: (e) => setCreateScope(e.target.value),
            },
              h('option', { value: 'project' }, '作用域：项目内'),
              h('option', { value: 'global' }, '作用域：全局（仅 M4 有效）')),
            createScope === 'project'
              ? h('input', {
                className: 'hl-input',
                value: createProjectId,
                onChange: (e) => setCreateProjectId(e.target.value),
                placeholder: projectRoots[0]?.projectId ? `项目 ID（如 ${projectRoots[0].projectId}）` : '项目 ID（可选）',
              })
              : null),
          h('input', {
            className: 'hl-input',
            value: createTitle,
            onChange: (e) => setCreateTitle(e.target.value),
            placeholder: '标题（可选，最多 160 字）',
          }),
          h('textarea', {
            className: 'hl-textarea',
            value: createContent,
            onChange: (e) => setCreateContent(e.target.value),
            placeholder: '输入权威记忆正文（最多 2000 字）',
          }),
          createSuggestion ? h('div', { className: 'hl-classify-bar' },
            h('span', null, `自动判断：${LAYER_LABELS[createSuggestion.layer] || createSuggestion.layer}${createSuggestion.layer === 'M4' ? '' : ` · ${kindLabel(createSuggestion.layer, createSuggestion.kind)}`}（${createSuggestion.reason}）`),
            (createLayer !== createSuggestion.layer || createKind !== createSuggestion.kind) ? h('button', {
              type: 'button',
              className: 'hl-btn sm',
              onClick: () => {
                setCreateLayer(createSuggestion.layer)
                setCreateKind(createSuggestion.kind)
              },
            }, '采纳建议') : h('span', null, '✓ 已匹配')) : null,
          h('div', { className: 'hl-actions' },
            h('button', { type: 'submit', className: 'hl-btn primary', disabled: busyId === '__create__' }, busyId === '__create__' ? '保存中...' : '确认保存'),
            h('button', { type: 'button', className: 'hl-btn', onClick: () => setShowCreate(false) }, '取消'))) : null,

        h('div', { className: 'hl-toolbar' },
          h('div', { className: 'hl-tabs' },
            STATUS_TABS.map((t) => h('button', {
              key: t.id,
              type: 'button',
              className: `hl-tab${statusFilter === t.id ? ' on' : ''}`,
              onClick: () => { setStatusFilter(t.id); setPendingPurge(null); setError('') },
            }, t.label))),
          h('div', { className: 'hl-search-group' },
            h('input', {
              className: 'hl-input',
              value: q,
              onChange: (e) => setQ(e.target.value),
              onKeyDown: (e) => { if (e.key === 'Enter') load({ q: e.currentTarget.value }) },
              placeholder: '检索关键词或记忆 ID，回车搜索',
            }),
            h('select', {
              className: 'hl-select',
              style: { width: 108, flexShrink: 0 },
              value: layerFilter,
              onChange: (e) => setLayerFilter(e.target.value),
            },
              h('option', { value: '' }, '全部层级'),
              h('option', { value: 'M0' }, 'M0 底档'),
              h('option', { value: 'M1' }, 'M1 随记'),
              h('option', { value: 'M2' }, 'M2 实录'),
              h('option', { value: 'M3' }, 'M3 决议'),
              h('option', { value: 'M4' }, 'M4 律令')),
            h('button', { type: 'button', className: 'hl-btn', onClick: () => load() }, '搜索'))),

        h('div', { className: 'hl-note' }, '层级表示用途（底档/随记/实录/决议/律令），类型表示性质（事实/决策/主张/假设）；M4 固定为律令。'),

        // 运行状态、体检结果与"暂停自动记忆"紧急开关（本机 UI 可达，不必改配置重启）
        h('div', { className: 'hl-actions', style: { marginBottom: 8, flexWrap: 'wrap', gap: 8 } },
          h('button', {
            type: 'button',
            className: 'hl-btn sm',
            disabled: diagBusy || !uiEnabled,
            onClick: async () => {
              const next = !diagOpen
              setDiagOpen(next)
              if (next) await loadDiag()
            },
          }, diagOpen ? '收起状态与体检' : '运行状态与体检'),
          h('button', {
            type: 'button',
            className: paused ? 'hl-btn sm danger' : 'hl-btn sm',
            disabled: diagBusy || !uiEnabled,
            onClick: togglePause,
          }, paused ? '恢复自动记忆' : '暂停自动记忆'),
          paused ? h('span', { className: 'hl-note' }, '已暂停：停止自动采集与注入；人工审核/纠错仍可用') : null),
        diagOpen
          ? h('div', {
            className: 'hl-note',
            style: { whiteSpace: 'pre-wrap', fontFamily: 'monospace', marginBottom: 8, lineHeight: 1.6 },
          }, diagBusy || !diag
            ? '读取中…'
            : [
              `AMC: ${diag.amc?.ok ? `assemblies=${diag.amc.assemblies} cacheHits=${diag.amc.cacheHits} cacheMisses=${diag.amc.cacheMisses} budgetBlocked=${diag.amc.budgetBlocked} paused=${diag.amc.paused}` : (diag.amc?.code ?? '不可用')}`,
              diag.amc?.revocationContract?.notice ? `撤权边界: ${diag.amc.revocationContract.notice}` : null,
              `VPE: ${diag.vpe?.ok ? `available=${diag.vpe.available} recovery=${diag.vpe.recovery?.state ?? '?'} rows=${JSON.stringify(diag.vpe.experience?.counts ?? {})} reason=${diag.vpe.reason ?? 'ok'}` : (diag.vpe?.code ?? '不可用')}`,
              `体检: ${diag.checkup?.ok ? `条目=${JSON.stringify(diag.checkup.stats?.counts ?? {})} 冲突对=${diag.checkup.conflictScan?.matchedPairs ?? 0} 重复组=${(diag.checkup.duplicates ?? []).length} 已过期=${(diag.checkup.expiredCandidates ?? []).length} 候选积压=${(diag.checkup.candidateBacklog ?? []).length}` : (diag.checkup?.code ?? '不可用')}`,
            ].filter(Boolean).join('\n'))
          : null,

        candidateRows.length > 0 ? h('div', { className: 'hl-batch-bar' },
          h('label', { className: 'hl-check-label' },
            h('input', {
              type: 'checkbox',
              checked: allCandidatesSelected,
              onChange: (e) => toggleSelectAll(e.target.checked),
            }),
            h('span', null, `全选当前页待审核 (${candidateRows.length}) · 默认已按规则预填建议分层`)),
          h('div', { className: 'hl-actions' },
            h('div', { className: 'hl-batch-wrap' },
              h('button', {
                type: 'button',
                className: 'hl-btn primary sm',
                disabled: chosenIds.length === 0 || busyId === '__batch__' || busyId === '__purge__',
                'aria-haspopup': 'menu',
                'aria-expanded': batchMenuOpen ? 'true' : 'false',
                onClick: () => setBatchMenuOpen((v) => !v),
              }, busyId === '__batch__' ? '处理中...' : `批量处理 (${chosenIds.length})`),
              batchMenuOpen && chosenIds.length > 0 && busyId !== '__batch__' && busyId !== '__purge__'
                ? h('div', { className: 'hl-batch-menu', role: 'menu' },
                  h('button', { type: 'button', role: 'menuitem', onClick: () => runBatch('verify') }, '确认生效'),
                  h('button', { type: 'button', role: 'menuitem', className: 'danger', onClick: () => runBatch('reject') }, '拒绝'),
                  h('button', { type: 'button', role: 'menuitem', onClick: () => runBatch('archive') }, '归档'),
                  h('div', { className: 'hl-batch-hint' }, '拒绝/归档只对候选有效；删除见失效/归档页'))
                : null))) : null,

        (statusFilter === 'invalid' || statusFilter === 'archived' || statusFilter === 'all') ? h('div', { className: 'hl-batch-bar', style: { marginTop: 6 } },
          h('span', { className: 'hl-note' }, '失效/归档条目可物理清理（仅未锁定的 invalid/archived）'),
          h('div', { className: 'hl-actions' },
            h('button', {
              type: 'button',
              className: 'hl-btn sm',
              disabled: busyId === '__purge__',
              onClick: () => runPurge(null, true, '清理全部自动流水账'),
            }, busyId === '__purge__' ? '清理中...' : pendingPurge?.key === 'flow' ? '确认清理全部流水账' : '清理全部流水账'),
            pendingPurge?.key === 'flow' ? h('button', {
              type: 'button',
              className: 'hl-btn sm',
              onClick: cancelPurge,
            }, '取消') : null)) : null,

        error ? h('div', { className: 'hl-error', role: 'status' }, error) : null,

        h('div', { className: 'hl-list' },
          rows.length === 0 && !loading
            ? h('div', { className: 'hl-empty' }, q.trim() ? '没有匹配的记忆条目' : `当前筛选下暂无记忆（共 ${total} 条匹配）`)
            : null,
          rows.map((r) => {
            const isExpanded = expanded[r.id] === true
            const showDetail = detailIds[r.id] === true
            const isBusy = busyId === r.id
            const source = memoSource(r)
            const review = memoReview?.id === r.id ? memoReview : null
            const original = memoOriginal?.id === r.id ? memoOriginal : null
            const titleTrim = (r.title || '').trim()
            const contentTrim = (r.content || '').trim()
            const showDistinctTitle = Boolean(titleTrim) && titleTrim !== contentTrim && !contentTrim.startsWith(titleTrim)
            const draft = drafts[r.id] || defaultDraftFor(r)
            const setDraft = (patch) => setDrafts((prev) => ({ ...prev, [r.id]: { ...draft, ...patch } }))

            return h('div', { key: r.id, className: 'hl-card' },
              h('div', { className: 'hl-card-head' },
                h('div', { className: 'hl-badges' },
                  r.status === 'candidate' && !source ? h('input', {
                    type: 'checkbox',
                    checked: selectedIds[r.id] === true,
                    onChange: (e) => setSelectedIds((prev) => ({ ...prev, [r.id]: e.target.checked })),
                  }) : null,
                  h('span', { className: 'hl-pill' }, LAYER_LABELS[r.layer] || r.layer),
                  r.layer !== 'M4' ? h('span', { className: 'hl-pill' }, kindLabel(r.layer, r.kind || r.type)) : null,
                  h('span', {
                    className: `hl-pill${r.status === 'active' ? ' ok' : r.status === 'candidate' ? ' warn' : ''}`,
                  }, r.approval === 'Rejected' ? '已拒绝' : (STATUS_LABELS[r.status] || r.status)),
                  source ? h('span', { className: 'hl-pill' }, `${source.sourceId} · 来源版本 ${source.version}`) : null,
                  r.locked ? h('span', { className: 'hl-pill accent' }, '已锁定') : null,
                  r.scope === 'global' ? h('span', { className: 'hl-pill' }, '全局') : null,
                  r.projectId ? h('span', { className: 'hl-pill' }, r.projectId) : null)),

              showDistinctTitle ? h('div', { className: 'hl-card-title' }, r.title) : null,
              h(PreviewText, {
                content: r.content,
                expanded: isExpanded,
                onToggle: () => setExpanded((prev) => ({ ...prev, [r.id]: !isExpanded })),
              }),

              original ? h('div', { className: 'hl-drawer', 'aria-label': `来源原文 ${source.version}` },
                h('div', { className: 'hl-meta' }, `来源原文 ${source.sourceId} · ${source.version}`),
                original.loading ? h('div', { role: 'status' }, '读取原文中…')
                  : h('pre', { className: 'hl-detail' }, original.markdown)) : null,

              editTarget === r.id ? h('div', { className: 'hl-drawer', style: { marginTop: 6 } },
                h('div', { className: 'hl-meta', style: { marginBottom: 4 } }, '编辑候选（保存后立即确认生效）'),
                h('input', {
                  className: 'hl-input',
                  value: editTitle,
                  placeholder: '标题（可选）',
                  onChange: (e) => setEditTitle(e.target.value),
                }),
                h('textarea', {
                  className: 'hl-textarea',
                  value: editContent,
                  placeholder: '记忆正文',
                  onChange: (e) => setEditContent(e.target.value),
                }),
                h('div', { className: 'hl-actions', style: { marginTop: 6 } },
                  h('button', {
                    type: 'button',
                    className: 'hl-btn sm primary',
                    disabled: isBusy,
                    onClick: () => saveCandidateEdit(r, draft),
                  }, isBusy ? '保存中...' : '保存并确认生效'),
                  h('button', {
                    type: 'button',
                    className: 'hl-btn sm',
                    disabled: isBusy,
                    onClick: () => { setEditTarget(null); setError('') },
                  }, '取消'))) : null,

              r.status === 'candidate' && !source ? h('div', { className: 'hl-classify-bar' },
                h('span', null, r.suggested
                  ? (r.suggested.layer === 'M4'
                    ? `建议 ${LAYER_LABELS.M4}（${r.suggested.reason}）`
                    : `建议 ${LAYER_LABELS[r.suggested.layer] || r.suggested.layer} · ${kindLabel(r.suggested.layer, r.suggested.kind)}（${r.suggested.reason}）`)
                  : '归类：'),
                h('select', {
                  className: 'hl-select sm',
                  value: draft.layer,
                  onChange: (e) => {
                    const nextLayer = e.target.value
                    setDraft({ layer: nextLayer, kind: nextLayer === 'M4' ? 'Rule' : (draft.kind === 'Rule' ? 'Fact' : draft.kind) })
                  },
                },
                  h('option', { value: 'M1' }, 'M1 随记'),
                  h('option', { value: 'M2' }, 'M2 实录'),
                  h('option', { value: 'M3' }, 'M3 决议'),
                  h('option', { value: 'M4' }, 'M4 律令')),
                draft.layer !== 'M4' ? h('select', {
                  className: 'hl-select sm',
                  value: draft.kind,
                  onChange: (e) => setDraft({ kind: e.target.value }),
                },
                  h('option', { value: 'Fact' }, KIND_LABELS.Fact),
                  h('option', { value: 'Decision' }, KIND_LABELS.Decision),
                  h('option', { value: 'Claim' }, KIND_LABELS.Claim),
                  h('option', { value: 'Hypothesis' }, KIND_LABELS.Hypothesis)) : h('span', { className: 'hl-meta' }, '律令（M4 固定）'),
                draft.layer === 'M4' ? h('select', {
                  className: 'hl-select sm',
                  value: draft.scope,
                  onChange: (e) => setDraft({ scope: e.target.value }),
                },
                  h('option', { value: 'project' }, '项目内'),
                  h('option', { value: 'global' }, '全局生效')) : null) : null,

              h('div', { className: 'hl-card-foot' },
                h('span', { className: 'hl-meta' }, `v${r.version || 1}${Number.isSafeInteger(r.invalidAt) && r.invalidAt > 0 ? ` · 有效至 ${formatTime(r.invalidAt)}` : ''}`),
                h('div', { className: 'hl-actions' },
                  h('button', {
                    type: 'button',
                    className: 'hl-btn sm',
                    onClick: () => setDetailIds((prev) => ({ ...prev, [r.id]: !showDetail })),
                  }, showDetail ? '隐藏详情' : '详情'),
                  source ? h('button', {
                    type: 'button', className: 'hl-btn sm', 'aria-expanded': Boolean(original),
                    onClick: () => toggleMemoOriginal(r, source),
                  }, original ? '收起来源原文' : '查看来源原文') : null,
                  r.status === 'candidate' && source ? h('button', {
                    type: 'button', className: 'hl-btn sm primary', disabled: Boolean(busyId) || r.locked,
                    'aria-expanded': Boolean(review),
                    onClick: () => review ? setMemoReview(null) : openMemoReview(r, source),
                  }, review ? '收起备忘审核' : '审核此备忘候选') : null,
                  r.status === 'candidate' && source ? h('button', {
                    type: 'button', className: 'hl-btn sm', disabled: Boolean(busyId) || r.locked,
                    onClick: () => runAction(r.id, '/reject', { id: r.id, reason: '用户拒绝候选' }),
                  }, '拒绝') : null,
                  r.status === 'candidate' && !source ? h('button', {
                    type: 'button',
                    className: 'hl-btn sm',
                    disabled: isBusy,
                    onClick: () => {
                      if (editTarget === r.id) {
                        setEditTarget(null)
                      } else {
                        setEditTarget(r.id)
                        setEditTitle(r.title || '')
                        setEditContent(r.content || '')
                      }
                    },
                  }, editTarget === r.id ? '取消编辑' : '编辑') : null,
                  r.status === 'candidate' && !source ? h('button', {
                    type: 'button',
                    className: 'hl-btn sm primary',
                    disabled: isBusy,
                    onClick: () => runAction(r.id, '/verify', {
                      id: r.id,
                      layer: draft.layer,
                      kind: draft.kind,
                      scope: draft.layer === 'M4' ? draft.scope : 'project',
                      reason: 'ui verify',
                    }),
                  }, '确认生效') : null,
                  r.status === 'active' ? h('button', {
                    type: 'button',
                    className: 'hl-btn sm',
                    disabled: isBusy,
                    onClick: () => runAction(r.id, '/lock', { id: r.id, locked: !r.locked, reason: r.locked ? 'ui unlock' : 'ui lock' }),
                  }, r.locked ? '解锁' : '锁定') : null,
                  r.status === 'active' && !r.locked && !source ? h('button', {
                    type: 'button',
                    className: 'hl-btn sm',
                    disabled: isBusy,
                    onClick: () => {
                      if (reviseTarget === r.id) {
                        setReviseTarget(null)
                      } else {
                        setReviseTarget(r.id)
                        setReviseContent(r.content || '')
                        setReviseReason('')
                        setReviseLayer(r.layer || 'M2')
                        setReviseKind(r.kind ?? r.type ?? 'Fact')
                      }
                    },
                  }, reviseTarget === r.id ? '取消修正' : '修正') : null,
                  (r.status === 'candidate' || r.status === 'active') && !r.locked ? h('button', {
                    type: 'button',
                    className: 'hl-btn sm',
                    disabled: isBusy,
                    onClick: () => runAction(r.id, '/archive', { id: r.id, reason: 'ui archive' }),
                  }, '归档') : null,
                  r.status === 'candidate' && !r.locked && !source ? h('button', {
                    type: 'button',
                    className: 'hl-btn sm',
                    disabled: isBusy,
                    onClick: () => runAction(r.id, '/reject', { id: r.id, reason: '用户拒绝候选' }),
                  }, '拒绝') : null,
                  ['archived', 'superseded', 'invalid'].includes(r.status) && r.approval !== 'Rejected' && !r.locked && !source ? h('button', {
                    type: 'button',
                    className: 'hl-btn sm',
                    disabled: isBusy,
                    onClick: () => {
                      if (restoreTarget === r.id) {
                        setRestoreTarget(null)
                        setRestoreReason('')
                      } else {
                        setRestoreTarget(r.id)
                        setRestoreReason('')
                      }
                    },
                  }, restoreTarget === r.id ? '取消恢复' : '提议恢复') : null,
                  ['archived', 'invalid'].includes(r.status) && !r.locked ? h('button', {
                    type: 'button',
                    className: 'hl-btn sm danger',
                    disabled: isBusy || busyId === '__purge__',
                    onClick: () => runPurge([r.id], false, '删除该条目'),
                  }, pendingPurge?.key === r.id ? '确认删除' : '删除') : null,
                  pendingPurge?.key === r.id ? h('button', {
                    type: 'button',
                    className: 'hl-btn sm',
                    onClick: cancelPurge,
                  }, '取消') : null)),

              review ? h('div', { className: 'hl-drawer', 'aria-label': '备忘候选审核' },
                review.loading ? h('div', { role: 'status' }, '正在查询同源现行版…') : h(React.Fragment, null,
                  review.current
                    ? h('div', { className: 'hl-meta' },
                      `将用候选 ${source.version}（${r.id}）替代现行 ${review.current.source.versionId}（${review.current.id}）。旧版原文留在历史中。${review.current.locked ? '请先解锁现行版。' : ''}`)
                    : h('div', { className: 'hl-meta' }, `确认 ${source.version}（${r.id}）为现行版。`),
                  review.current ? h('label', null, '替代理由', h('input', {
                    className: 'hl-input', value: review.reason, name: 'memoReplacementReason',
                    onChange: (e) => setMemoReview({ ...review, reason: e.target.value }),
                  })) : null,
                  h('button', {
                    type: 'button', className: 'hl-btn sm primary',
                    disabled: Boolean(busyId) || Boolean(review.current && (review.current.locked || !review.reason.trim())),
                    onClick: () => review.current
                      ? runAction(r.id, '/supersede', { id: review.current.id, candidateId: r.id, reason: review.reason.trim() })
                      : runAction(r.id, '/verify', { id: r.id, reason: review.reason.trim() || 'ui memo verify' }),
                  }, review.current ? '确认用此候选替代' : '确认备忘生效'))) : null,

              reviseTarget === r.id ? h('div', { className: 'hl-drawer', style: { marginTop: 6 } },
                h('div', { className: 'hl-meta', style: { marginBottom: 4 } }, '修正会新建一条生效版本，旧版本保留在历史中。可同时调整层级与类别。'),
                h('div', { className: 'hl-actions', style: { marginBottom: 6 } },
                  h('select', {
                    className: 'hl-select',
                    value: reviseLayer,
                    onChange: (e) => {
                      const next = e.target.value
                      setReviseLayer(next)
                      if (next === 'M4') setReviseKind('Rule')
                      else if (reviseKind === 'Rule') setReviseKind('Fact')
                    },
                  }, ['M0', 'M1', 'M2', 'M3', 'M4'].map((x) => h('option', { key: x, value: x }, x + ' ' + (LAYER_LABELS[x] || '')))),
                  h('select', {
                    className: 'hl-select',
                    value: reviseKind,
                    onChange: (e) => setReviseKind(e.target.value),
                    disabled: reviseLayer === 'M4',
                  }, (reviseLayer === 'M4' ? ['Rule'] : ['Fact', 'Claim', 'Hypothesis', 'Decision']).map((x) => h('option', { key: x, value: x }, KIND_LABELS[x] || x)))),
                h('textarea', {
                  className: 'hl-textarea',
                  value: reviseContent,
                  onChange: (e) => setReviseContent(e.target.value),
                  placeholder: '输入修正后的内容',
                }),
                h('input', {
                  className: 'hl-input',
                  value: reviseReason,
                  onChange: (e) => setReviseReason(e.target.value),
                  placeholder: '变更原因（Decision 必填，如：需求已变更）',
                }),
                h('div', { className: 'hl-actions' },
                  h('button', {
                    type: 'button',
                    className: 'hl-btn sm primary',
                    disabled: isBusy,
                    onClick: () => submitRevise(r),
                  }, '提交修正'),
                  h('button', {
                    type: 'button',
                    className: 'hl-btn sm',
                    onClick: () => setReviseTarget(null),
                  }, '取消'))) : null,

              restoreTarget === r.id ? h('div', { className: 'hl-drawer', style: { marginTop: 6 } },
                h('div', { className: 'hl-meta' },
                  '恢复会新建一条待审核候选，不会把这条记忆直接改回已生效；仍需人工确认。'),
                h('input', {
                  className: 'hl-input',
                  value: restoreReason,
                  onChange: (e) => setRestoreReason(e.target.value),
                  placeholder: '恢复理由（必填，如：原结论仍然成立，附新证据锚点）',
                }),
                h('div', { className: 'hl-actions' },
                  h('button', {
                    type: 'button',
                    className: 'hl-btn sm primary',
                    disabled: isBusy || !restoreReason.trim(),
                    onClick: () => submitRestore(r),
                  }, isBusy ? '提交中...' : '确认提议恢复'),
                  h('button', {
                    type: 'button',
                    className: 'hl-btn sm',
                    disabled: isBusy,
                    onClick: () => {
                      setRestoreTarget(null)
                      setRestoreReason('')
                    },
                  }, '取消'))) : null,

              showDetail ? h(React.Fragment, null,
                h('div', { className: 'hl-card-body hl-detail-body' }, r.content),
                h('pre', { className: 'hl-detail' }, JSON.stringify({
                  id: r.id,
                  logicalId: r.logicalId,
                  actor: r.actor || 'user',
                  version: r.version,
                  rev: r.rev,
                  updatedAt: formatTime(r.updatedAt),
                  supersedes: r.supersedes,
                  supersededBy: r.supersededBy,
                  verification: r.verification,
                  approval: r.approval,
                  approvedBy: r.approvedBy ?? null,
                  source: r.source,
                  validAt: formatTime(r.validAt),
                  invalidAt: formatTime(r.invalidAt),
                  createdAt: formatTime(r.createdAt),
                  archivedAt: formatTime(r.archivedAt),
                  expiredAt: formatTime(r.expiredAt),
                  changeReason: r.changeReason ?? null,
                }, null, 2))) : null)
          })))
    }

    return {
      name: 'dsh-hanlin-ui',
      inject: ['slots'],
      uiNoticeFor,
      apply(ctx) {
        ctx.effect(() => ctx.slots.inject('conversation.view', () => ctx.slots.register({
          name: 'conversation.view',
          id: 'hanlin-memory',
          order: 35,
          label: () => '翰林',
        }, HanlinView)), 'dsh-hanlin-ui: conversation tab')
      },
    }
  },
})
