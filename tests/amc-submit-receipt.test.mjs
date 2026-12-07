import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../index.mjs'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hanlin-amc-'))
const dataDir = path.join(tmp, 'data')
const registered = path.join(tmp, 'registered')
const tools = new Map()
const prompts = new Map()
const effects = []
const ctx = {
  provide() {},
  tools: { register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
  inject(deps, install) {
    if (!deps.includes('systemPrompt')) return
    install({
      systemPrompt: { context(entry) { prompts.set(entry.name, entry); return () => prompts.delete(entry.name) } },
      effect: ctx.effect,
    })
  },
  effect(fn) { effects.push(fn) },
}

try {
  fs.mkdirSync(registered, { recursive: true })
  const service = apply(ctx, { dataDir, projectRoots: [{ root: registered, projectId: 'synthetic-nebula' }], uiEnabled: false })
  assert.deepEqual([...tools.keys()].sort(), ['hanlin_memory_checkup', 'hanlin_memory_search', 'hanlin_memory_submit'])
  const capture = prompts.get('hanlin:active-memory-capture')
  const owner = (id, cwd) => ({ agent: { session: { id, header: { cwd } } } })
  const exec = owner('synthetic-registered', registered)
  const fallback = owner('synthetic-default', tmp)
  for (const phrase of ['任务明确收尾', '最多提交一条', '人工审核', '不得声称已存']) {
    assert.ok(capture.text(exec).includes(phrase))
  }
  assert.equal(capture.text(fallback), capture.text(exec))
  assert.equal(capture.text(owner('synthetic-invalid', 1)), '')
  assert.equal(capture.text({}), '')

  const tool = tools.get('hanlin_memory_submit')
  const render = (value) => ({ isError: false, value, content: [{ type: 'text', text: value }] })
  const submit = async (args, caller = exec) => {
    const value = await tool.execute(args, caller)
    return { result: JSON.parse(value), receipt: tool.finalizeContent(caller, render(value))[0].text }
  }
  const args = { content: '合成项目的 CSV 批量导入先运行 import --dry-run。', layer: 'M3', kind: 'Decision' }
  const { result, receipt } = await submit(args)
  assert.deepEqual([result.status, result.verification, result.approval, result.duplicate], ['candidate', 'Unverified', 'Pending', false])
  assert.equal(receipt, `已提交待审（${result.id}）`)
  assert.equal((await submit(args)).receipt, `已有这条（${result.id}）`)
  assert.equal((await submit({ content: ['password', 'synthetic-fixture-only'].join(': ') })).receipt, '不能宣称已存（SENSITIVE_CONTENT）')
  assert.equal((await submit(args, {})).receipt, '不能宣称已存（NO_TRUSTED_SESSION）')

  service.pause()
  assert.equal(capture.text(fallback), '')
  const defaultResult = await submit(args, fallback)
  assert.equal(defaultResult.receipt, `已提交待审（${defaultResult.result.id}）`)
  service.resume()
  assert.ok(capture.text(fallback))

  const { entries } = JSON.parse(fs.readFileSync(path.join(dataDir, 'memory.json'), 'utf8'))
  assert.equal(entries.length, 2)
  const first = entries.find((entry) => entry.id === result.id)
  const second = entries.find((entry) => entry.id === defaultResult.result.id)
  assert.deepEqual([first.projectId, first.actor, first.source.kind, first.source.sessionId], ['synthetic-nebula', 'model', 'session_ref', 'synthetic-registered'])
  assert.match(second.projectId, /^cwd:/)
  for (const entry of entries) assert.deepEqual([entry.status, entry.approval, entry.approvedBy], ['candidate', 'Pending', null])
  assert.equal(service.status().counts.active, 0)

  assert.equal(tool.finalizeContent(exec, undefined), undefined)
  const redacted = { ...render(JSON.stringify(result)), content: [{ type: 'text', text: 'redacted by policy' }] }
  assert.equal(tool.finalizeContent(exec, redacted), undefined)
  const denied = { isError: true, content: [{ type: 'text', text: 'host denial' }] }
  assert.deepEqual(tool.finalizeContent(exec, denied), [{ type: 'text', text: '不能宣称已存' }, ...denied.content])
  for (const code of ['', ' \t']) {
    assert.equal(tool.finalizeContent(exec, render(JSON.stringify({ ok: false, code })))[0].text, '不能宣称已存')
  }
} finally {
  for (const effect of effects.reverse()) effect()?.()
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log('PASS active-memory prompt, project scope and submit receipts')
