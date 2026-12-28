import { randomUUID } from "node:crypto"
import { official, type Config } from "./config.ts"
import type { ToolDefinition } from "./schema.ts"

export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } }
export type ChatMessage = {
  role: "user" | "assistant" | "tool" | "system"
  content: string | null
  tool_calls?: ToolCall[]
  tool_call_id?: string
}
export type Reply = { message: ChatMessage; input: number; output: number; served: string }
export interface ChatInput {
  messages: ChatMessage[]
  tools: ToolDefinition[]
  signal: AbortSignal
  onText?: (text: string) => void
  limit?: number
}
export type Complete = (options: ChatInput) => Promise<Reply>

export async function readLimit(response: Response, max: number) {
  if (!response.body) return ""
  const reader = response.body.getReader(),
    dec = new TextDecoder()
  let text = "",
    size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.length
      if (size > max) throw Error("响应过大")
      text += dec.decode(value, { stream: true })
    }
    return text + dec.decode()
  } finally {
    await reader.cancel().catch(() => {})
  }
}

async function request(url: string, token: string | undefined, signal: AbortSignal, body?: unknown) {
  const headers: Record<string, string> = { "User-Agent": "ZScode/3.0", Accept: "application/json" }
  if (token) headers.Authorization = "Bearer " + token
  if (body !== undefined) headers["Content-Type"] = "application/json"
  let response: Response
  try {
    response = await fetch(url, {
      method: body === undefined ? "GET" : "POST",
      headers,
      signal: AbortSignal.any([signal, AbortSignal.timeout(180000)]),
      redirect: "error",
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch (error) {
    signal.throwIfAborted()
    const msg =
      error instanceof Error && error.name === "TimeoutError"
        ? "请求超时"
        : "连接失败，请检查网络及服务地址"
    throw Error(msg + " " + new URL(url).origin)
  }
  if (!response.ok) {
    const code = response.status
    await response.body?.cancel()
    const hints: Record<number, string> = {
      400:
        url === official + "/chat/completions"
          ? "请用 /model 查看模型，或用 /model flash 切换后重试。若仍出错，请检查请求参数"
          : "请检查模型和参数",
      401: "鉴权失败，请检查独立密钥",
      402: "账户额度不足",
      403: "当前账户未获准调用",
      404: "接口不存在",
      429: "服务限流，请稍后再试",
    }
    throw Error("服务返回 HTTP " + code + "。" + (hints[code] ?? "请检查服务状态"))
  }
  return response
}

type Delta = {
  content?: string | null
  tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>
}
type Chunk = {
  model?: string
  choices?: Array<{ message?: Delta; delta?: Delta; finish_reason?: string | null }>
  usage?: { prompt_tokens?: number; completion_tokens?: number }
  error?: unknown
}
async function* chunks(response: Response): AsyncGenerator<Chunk> {
  if (!response.headers.get("content-type")?.includes("event-stream")) {
    yield JSON.parse(await readLimit(response, 8 * 1024 * 1024))
    return
  }
  if (!response.body) throw Error("模型返回空响应")
  const dec = new TextDecoder()
  let rest = "",
    size = 0
  for await (const part of response.body) {
    size += part.byteLength
    if (size > 12 * 1024 * 1024) throw Error("模型响应超出限制")
    rest += dec.decode(part, { stream: true })
    let nl
    while ((nl = rest.indexOf("\n")) !== -1) {
      const line = rest.slice(0, nl).trim()
      rest = rest.slice(nl + 1)
      if (!line.startsWith("data:")) continue
      const str = line.slice(5).trim()
      if (str === "[DONE]") return
      if (str) yield JSON.parse(str)
    }
  }
  rest += dec.decode()
  if (rest.trim().startsWith("data:") && !rest.includes("[DONE]"))
    yield JSON.parse(rest.trim().slice(5))
}

export function chat(config: Config): Complete {
  return async ({ messages, tools, signal, onText, limit }) => {
    const params = {
      model: config.model,
      messages,
      tools: tools.length ? tools : undefined,
      stream: !!onText,
      stream_options: onText ? { include_usage: true } : undefined,
      max_tokens: limit ?? config.maxTokens,
      thinking: config.baseURL === official ? { type: "disabled" } : undefined,
    }
    const response = await request(config.baseURL + "/chat/completions", config.token(), signal, params)
    const calls: ToolCall[] = []
    let text = "",
      input = 0,
      output = 0,
      served = "",
      reason = ""
    for await (const event of chunks(response)) {
      if (event.error) throw Error("服务在传输回复时报告错误")
      const choice = event.choices?.[0]
      const part = choice?.delta ?? choice?.message
      served = event.model || served
      input = event.usage?.prompt_tokens ?? input
      output = event.usage?.completion_tokens ?? output
      reason = choice?.finish_reason || reason
      if (part?.content) {
        text += part.content
        onText?.(part.content)
      }
      for (const [i, data] of (part?.tool_calls ?? []).entries()) {
        const index = data.index ?? i
        if (!Number.isInteger(index) || index < 0 || index >= 64) throw Error("工具索引无效")
        const c = (calls[index] ??= { id: "", type: "function", function: { name: "", arguments: "" } })
        if (data.id) c.id = data.id
        if (data.function?.name) c.function.name += data.function.name
        c.function.arguments += data.function?.arguments ?? ""
      }
    }
    if (reason === "length") throw Error("回复超过 token 上限，本轮未执行截断的工具请求")
    if (!reason && response.headers.get("content-type")?.includes("event-stream"))
      throw Error("模型回复中断，本轮未执行工具请求")
    if (!calls.length && !text.trim()) throw Error("模型未返回文本或工具调用")
    const ids = new Set<string>()
    for (const c of calls) {
      if (!c?.function.name) throw Error("模型返回了不完整的工具请求")
      c.id ||= "call_" + randomUUID()
      if (ids.has(c.id)) throw Error("模型重复了工具调用标识")
      ids.add(c.id)
      c.function.arguments ||= "{}"
    }
    const message: ChatMessage = { role: "assistant", content: text || null }
    if (calls.length) message.tool_calls = calls
    return { message, input, output, served }
  }
}
export async function listModels(config: Config, signal: AbortSignal) {
  const response = await request(config.baseURL + "/models", config.token(), signal)
  const obj = JSON.parse(await readLimit(response, 2 * 1024 * 1024)) as { data?: { id: string }[] }
  return obj.data?.map((m) => m.id) ?? []
}
export async function search(config: Config, query: string, count: number, signal: AbortSignal) {
  const same = new URL(config.searchURL).origin === new URL(config.baseURL).origin
  const key = same ? config.token() : process.env.ZSCODE_SEARCH_API_KEY
  const response = await request(config.searchURL, key, signal, { query, count })
  const data = JSON.parse(await readLimit(response, 3 * 1024 * 1024)) as {
    results?: { title: string; url: string; summary?: string }[]
  }
  if (!Array.isArray(data.results)) throw Error("搜索服务未返回 results")
  return data.results
    .filter((item) => /^https?:\/\//.test(item.url))
    .slice(0, count)
    .map(({ title, url, summary }) => ({ title, url, summary: summary?.slice(0, 1800) }))
}
