// 可读摘要提取：与 client.js 0.4.6 卡片口径一致（核心纯函数，不改原文）。
// 仅当 content 是 JSON 非数组对象且带非空字符串 summary 时返回 trim 后的 summary；
// 否则原样返回 content。调用方必须继续用未经摘要化的 title + content 做敏感检测与 contentHash。
export function extractStructuredSummary(content) {
  if (typeof content !== 'string') return content
  try {
    const value = JSON.parse(content)
    if (value && typeof value === 'object' && !Array.isArray(value)
      && typeof value.summary === 'string' && value.summary.trim()) {
      return value.summary.trim()
    }
  } catch {}
  return content
}
