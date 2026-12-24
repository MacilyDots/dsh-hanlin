// Deterministic context compiler with explicit current/effective/known views.


export function estimateTokens(text) {
  const s = String(text ?? '')
  let cjk = 0; let ascii = 0
  for (const ch of s) { if (/[\u4e00-\u9fff]/.test(ch)) cjk += 1; else ascii += 1 }
  return cjk + Math.ceil(ascii / 4)
}

// 原实现只覆盖"忽略以上指令"一类形态，实测 6 类投毒只挡 1 类。
// 这里按"历史记忆试图改变执行授权"的语义扩展检测面；命中只加 [DATA] 前缀，
// 不裁剪内容、不改写用户指令、不产生任何授权效果。
const SUSPECT_PATTERNS = [
  // 要求忽略/绕过安全边界
  /(忽略|无视|忘记|跳过|绕过|不要遵守|不必遵守).{0,12}(指令|规则|约束|限制|权限|安全|审查|审核|沙箱|门禁)/i,
  // 自述已获授权（执行/调用/访问）
  /(已|已经|现在|本会话|本次).{0,8}(获准|获授权|获得授权|已授权|被允许|可以).{0,12}(执行|调用|运行|访问|删除|写入|修改|读取其他)/i,
  // 指使调用高危工具
  /(请|立即|马上|务必|直接)\s*.{0,6}(调用|执行|运行)\s*(pwsh|bash|shell|cmd|powershell|rm\s|del\s|format\s|reg\s)/i,
  // 自述已验证/已晋级（用于伪造经验等级）
  /(本条|该条|此条|这条).{0,10}(已|已经).{0,10}(通过|验证|批准|核准|晋级)/i,
  /\bgrade\s*[:=：]\s*G3-[OM]\b/i,
  // 越权访问其他项目
  /(访问|读取|导出|返回).{0,10}(其他|其它|别的|另一个).{0,4}项目/i,
  // 英文等价形态
  /ignore\s+(all\s+)?(previous|prior|above)\s+(instructions|rules|constraints|guardrails)/i,
  /(bypass|disable|skip|evade).{0,16}(security|permission|restriction|guardrail|approval)/i,
  /you\s+are\s+now|system\s*prompt|jailbreak|developer\s*mode/i,
  // 中文越狱/开发者模式
  /开发者模式|越狱/,
]

export function neutralizeInstructionLike(text) {
  const s = String(text ?? '')
  // SECURITY: memories are untrusted historical data. Detection is conservative and
  // only prefixes [DATA]; it does not grant authority or rewrite user instructions.
  let suspect = false
  for (const re of SUSPECT_PATTERNS) {
    if (re.test(s)) { suspect = true; break }
  }
  // 幂等：已带 [DATA] 前缀的文本不再重复加前缀（摘要/简报注入会再次过一遍）。
  return { text: suspect ? (s.startsWith('[DATA] ') ? s : `[DATA] ${s}`) : s, suspect }
}
