// 高置信度凭据形态检测；不因普通技术词 token/cache/security 误过滤。
// 冒号/等号同时接受全角（：＝）与常见全角空格，
// 否则中文写法「密码：xxx」会绕过过滤直接进 system prompt。
const SENSITIVE_RE = new RegExp([
  String.raw`(?:api[_-]?key|secret|password|passphrase|credential|private[_-]?key)\s*[:=：＝]\s*\S+`,
  String.raw`(?:token|auth(?:orization)?)\s*[:=：＝]\s*(?:bearer\s+)?[A-Za-z0-9._~+/-]{12,}`,
  String.raw`bearer\s+[A-Za-z0-9._~+/-]{12,}`,
  String.raw`-----BEGIN [A-Z ]*PRIVATE KEY-----`,
  String.raw`sk-[A-Za-z0-9_-]{16,}`,
  String.raw`AKIA[0-9A-Z]{16}`,
  String.raw`gh[pousr]_[A-Za-z0-9]{20,}`,
  String.raw`xox[baprs]-[A-Za-z0-9-]{10,}`,
  String.raw`(?:密码|密钥|凭据|令牌|口令|私钥)\s*[:=：＝]\s*\S+`,
].join('|'), 'i')

export function isSensitiveText(text) { return SENSITIVE_RE.test(String(text ?? '')) }

export function isSensitiveEntry(entry) {
  const raw = entry.content ?? ''
  if (isSensitiveText(`${entry.title ?? ''}\n${raw}`)) return true
  let value
  try { value = JSON.parse(raw) } catch { return false }
  const pending = [['', value]]
  while (pending.length) {
    const [key, field] = pending.pop()
    if (typeof field === 'string' && field.trim() && isSensitiveText(`${key}=${field}`)) return true
    if (field && typeof field === 'object') {
      for (const child of Object.entries(field)) pending.push(child)
    }
  }
  return false
}
