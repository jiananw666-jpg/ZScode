import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process"
import { join } from "node:path"
import { toolEnv, windows } from "./config.ts"
import type { Args } from "./schema.ts"
import { readLimit } from "./api.ts"

const maxBytes = 8 * 1024 * 1024
export function isMap(v: unknown): v is Args {
  return !!v && typeof v === "object" && !Array.isArray(v)
}
export function settingsMap(value: unknown, what: string) {
  if (!isMap(value)) throw Error(what + " 应为对象")
  return value
}
export function strings(o: unknown) {
  if (o == null) return [] as string[]
  if (!Array.isArray(o) || o.some((v) => typeof v !== "string" || v.includes("\0")))
    throw Error("服务参数需要字符串数组")
  return o as string[]
}
function pairs(o: unknown) {
  return Object.fromEntries(
    Object.entries(settingsMap(o ?? {}, "服务变量")).map(([key, value]) => {
      if (typeof value !== "string" || /[\r\n\0]/.test(key + value)) throw Error("无效的服务变量")
      return [key, value]
    })
  )
}
function rpcResult(message: Args) {
  if (message.jsonrpc !== "2.0") throw Error("无效 JSON-RPC 版本")
  if (isMap(message.error)) {
    const e = message.error
    throw Error(
      "服务请求失败 " + String(e.code ?? "") + " " + String(e.message ?? "").slice(0, 500)
    )
  }
  if (!Object.hasOwn(message, "result")) throw Error("服务没有返回结果")
  return message.result
}
export interface Connection {
  request(method: string, params: Args, signal: AbortSignal): Promise<unknown>
  notify(method: string, params: Args): Promise<void>
  close(): Promise<void>
  protocol?: string
}
export type ServerEvent = (method: string, params: Args) => void
interface Pending {
  ok: (data: unknown) => void
  fail: (e: Error) => void
}
export class ProcessConnection implements Connection {
  private child: ChildProcessWithoutNullStreams
  private pending = new Map<number, Pending>()
  private seq = 0
  private buffer: Buffer = Buffer.alloc(0)
  private done = false
  private lsp: boolean
  private timeout: number
  private event: ServerEvent
  constructor(spec: Args, root: string, lsp: boolean, event: ServerEvent) {
    const command = spec.command
    if (typeof command !== "string" || !command.trim() || command.includes("\0"))
      throw Error("服务没有配置有效的 command")
    this.timeout = timeoutMs(spec)
    this.lsp = lsp
    this.event = event
    const child = (this.child = spawn(command, strings(spec.args), {
      shell: false,
      stdio: "pipe",
      cwd: root,
      windowsHide: true,
      detached: !windows,
      env: { ...toolEnv(), ...pairs(spec.env) },
    }))
    child.stderr.resume()
    child.stdout.on("data", (chunk: Buffer) => {
      try {
        this.consume(chunk)
      } catch {
        this.fail(Error("服务返回了无效或过大的 JSON-RPC 消息"))
        this.terminate()
      }
    })
    child.once("error", (e) =>
      this.fail(Error("启动扩展服务失败 " + ((e as NodeJS.ErrnoException).code ?? "")))
    )
    child.once("close", () => this.fail(Error("扩展服务已退出")))
    child.stdin.on("error", () => this.fail(Error("无法写入扩展服务")))
  }
  private consume(chunk: Buffer) {
    this.buffer = Buffer.concat([this.buffer, chunk])
    if (this.buffer.length > maxBytes + 16384) throw Error("消息太大")
    for (;;) {
      let content = ""
      if (this.lsp) {
        const header = this.buffer.indexOf("\r\n\r\n")
        if (header < 0) return
        const m = /^Content-Length:\s*(\d+)\s*$/im.exec(this.buffer.toString("ascii", 0, header))
        if (!m || Number(m[1]) > maxBytes) throw Error("消息头无效")
        const end = header + 4 + Number(m[1])
        if (this.buffer.length < end) return
        content = this.buffer.toString("utf8", header + 4, end)
        this.buffer = this.buffer.subarray(end)
      } else {
        const end = this.buffer.indexOf(10)
        if (end < 0) return
        content = this.buffer.toString("utf8", 0, end).trim()
        this.buffer = this.buffer.subarray(end + 1)
        if (!content) continue
      }
      const msg = settingsMap(JSON.parse(content), "消息")
      if (msg.jsonrpc !== "2.0") throw Error("版本无效")
      if (typeof msg.method === "string") {
        const params = isMap(msg.params) ? msg.params : {}
        if (msg.id !== undefined) {
          // 只响应协议协商请求，绝不代服务读文件、执行命令或发起模型请求。
          if (msg.method === "ping") this.write({ id: msg.id, result: {} })
          else if (
            this.lsp &&
            msg.method === "workspace/configuration" &&
            Array.isArray(params.items)
          )
            this.write({ id: msg.id, result: params.items.map(() => null) })
          else if (
            this.lsp &&
            [
              "client/registerCapability",
              "client/unregisterCapability",
              "window/workDoneProgress/create",
            ].includes(msg.method)
          )
            this.write({ id: msg.id, result: null })
          else this.write({ id: msg.id, error: { code: -32601, message: "Unsupported method" } })
        } else this.event(msg.method, params)
        continue
      }
      const entry = this.pending.get(Number(msg.id))
      if (!entry) continue
      try {
        entry.ok(rpcResult(msg))
      } catch (e) {
        entry.fail(e as Error)
      }
    }
  }
  private write(value: Args) {
    if (this.done || !this.child.stdin.writable) throw Error("服务通道不可用")
    const data = JSON.stringify({ jsonrpc: "2.0", ...value })
    if (Buffer.byteLength(data) > maxBytes) throw Error("请求过大")
    this.child.stdin.write(
      this.lsp ? "Content-Length: " + Buffer.byteLength(data) + "\r\n\r\n" + data : data + "\n"
    )
  }
  private fail(error: Error) {
    this.done = true
    for (const p of this.pending.values()) p.fail(error)
    this.pending.clear()
  }
  async notify(method: string, params: Args) {
    this.write({ method, params })
  }
  async request(method: string, params: Args, signal: AbortSignal): Promise<unknown> {
    signal.throwIfAborted()
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        this.pending.delete(id)
        clearTimeout(timer)
        signal.removeEventListener("abort", stop)
      }
      const stop = () => {
        cleanup()
        try {
          this.write(
            this.lsp
              ? { method: "$/cancelRequest", params: { id } }
              : { method: "notifications/cancelled", params: { requestId: id } }
          )
        } catch {}
        reject(Error(signal.aborted ? "服务调用已取消" : "服务响应超时 " + method))
      }
      const timer = setTimeout(stop, this.timeout)
      signal.addEventListener("abort", stop, { once: true })
      this.pending.set(id, {
        ok: (data) => {
          cleanup()
          resolve(data)
        },
        fail: (e) => {
          cleanup()
          reject(e)
        },
      })
      try {
        this.write({ method, id, params })
      } catch (e) {
        cleanup()
        reject(e)
      }
    })
  }
  private terminate() {
    const { pid, exitCode, signalCode } = this.child
    if (!pid || exitCode !== null || signalCode !== null) return
    if (windows) {
      spawnSync(
        join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"),
        ["/PID", String(pid), "/T", "/F"],
        { windowsHide: true, timeout: 3000, stdio: "ignore" }
      )
    } else
      try {
        process.kill(-pid, "SIGKILL")
      } catch {}
    if (this.child.exitCode === null) this.child.kill("SIGKILL")
  }
  async close() {
    this.fail(Error("会话已关闭"))
    if (this.child.exitCode !== null || this.child.signalCode !== null) return
    this.child.stdin.end()
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.terminate()
        resolve()
      }, 400)
      this.child.once("close", () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }
}

function timeoutMs(spec: Args) {
  const n = Number(spec.timeoutMs ?? spec.timeout ?? 30000)
  if (!Number.isInteger(n) || n < 100 || n > 600000) throw Error("服务超时须为 100 至 600000 毫秒")
  return n
}
export class HttpConnection implements Connection {
  private url: URL
  private session?: string
  private headers: Record<string, string>
  private seq = 0
  private timeout: number
  private life = new AbortController()
  private event: ServerEvent
  protocol?: string
  constructor(spec: Args, event: ServerEvent) {
    const url = (this.url = new URL(String(spec.url)))
    if (
      url.username ||
      url.password ||
      url.hash ||
      (url.protocol !== "https:" &&
        !(url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)))
    )
      throw Error("扩展服务应使用 HTTPS 或本机回环地址")
    this.timeout = timeoutMs(spec)
    this.event = event
    this.headers = pairs(spec.headers)
    for (const key of Object.keys(this.headers))
      if (
        /^(?:host|content-length|transfer-encoding|connection|mcp-session-id|mcp-protocol-version|accept|content-type)$/i.test(
          key
        )
      )
        throw Error("不能覆盖传输协议的保留请求头")
  }
  private requestHeaders() {
    return {
      ...this.headers,
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
      ...(this.session ? { "Mcp-Session-Id": this.session } : {}),
      ...(this.protocol ? { "MCP-Protocol-Version": this.protocol } : {}),
    }
  }
  private async send(method: string, params: Args, signal: AbortSignal, id?: number) {
    const linked = AbortSignal.any([signal, this.life.signal, AbortSignal.timeout(this.timeout)])
    const res = await fetch(this.url, {
      method: "POST",
      redirect: "error",
      signal: linked,
      headers: this.requestHeaders(),
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    })
    if (!res.ok) {
      await res.body?.cancel()
      throw Error("MCP HTTP " + res.status)
    }
    if (method === "initialize") this.session = res.headers.get("mcp-session-id") ?? undefined
    if (id === undefined) {
      await res.body?.cancel()
      return
    }
    const type = res.headers.get("content-type") ?? ""
    if (type.includes("application/json")) {
      const data = settingsMap(JSON.parse(await readLimit(res, maxBytes)), "MCP 响应")
      if (data.id !== id) throw Error("服务响应编号不匹配")
      return rpcResult(data)
    }
    if (!type.includes("text/event-stream") || !res.body) {
      await res.body?.cancel()
      throw Error("MCP 返回类型不受支持")
    }
    let text = ""
    const decoder = new TextDecoder()
    for await (const chunk of res.body) {
      text += decoder.decode(chunk, { stream: true })
      if (text.length > maxBytes) throw Error("服务消息过大")
      const parts = text.split(/\r?\n\r?\n/)
      text = parts.pop() ?? ""
      for (const frame of parts) {
        const lines = frame
          .split(/\r?\n/)
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trimStart())
          .join("\n")
        if (!lines) continue
        const msg = settingsMap(JSON.parse(lines), "MCP 事件")
        if (msg.id === id && !msg.method) return rpcResult(msg)
        if (typeof msg.method === "string" && msg.id === undefined)
          this.event(msg.method, isMap(msg.params) ? msg.params : {})
      }
    }
    throw Error("MCP 流在返回结果前结束")
  }
  async request(method: string, params: Args, signal: AbortSignal) {
    const id = ++this.seq
    try {
      return await this.send(method, params, signal, id)
    } catch (e) {
      if (signal.aborted && method !== "initialize")
        void this.notify("notifications/cancelled", { requestId: id }).catch(() => {})
      throw e
    }
  }
  async notify(method: string, params: Args) {
    await this.send(method, params, this.life.signal)
  }
  async close() {
    this.life.abort()
    if (this.session)
      try {
        const res = await fetch(this.url, {
          method: "DELETE",
          headers: this.requestHeaders(),
          signal: AbortSignal.timeout(2000),
          redirect: "error",
        })
        await res.body?.cancel()
      } catch {}
  }
}
