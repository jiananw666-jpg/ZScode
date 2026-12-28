import { runShell, runBash } from "./process.ts"
import { requiredText, type Args } from "./schema.ts"

export function monitorDescription(input: Args) {
  if (!!input.command === !!input.ws) throw Error("监听时请提供 command 或 ws，其中一项")
  if (!input.ws) return String(input.shell ?? "Bash") + "\n" + requiredText(input, "command")
  const url = new URL(requiredText(input.ws as Args, "url"))
  if (
    url.username ||
    url.password ||
    url.hash ||
    (url.protocol !== "wss:" &&
      !(url.protocol === "ws:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))
  )
    throw Error("监听需使用 WSS 或本机回环地址")
  return url.origin + url.pathname
}

export async function monitor(
  input: Args,
  cwd: string,
  signal: AbortSignal,
  output: (text: string) => void
) {
  signal.throwIfAborted()
  const timeout = Number(input.timeout_ms ?? 3600000)
  if (!input.ws) {
    const runner = input.shell === "PowerShell" ? runShell : runBash
    const reply = await runner(requiredText(input, "command"), cwd, signal, timeout, { output })
    if (reply.exitCode)
      throw Error("监听退出码 " + reply.exitCode + " " + reply.stderr.slice(-2000))
    return reply.stdout || reply.stderr || "监听结束"
  }
  const args = input.ws as Args
  return new Promise<string>((resolve, reject) => {
    const socket = new WebSocket(requiredText(args, "url"), args.protocols as string[] | undefined)
    let count = 0
    function finish(err?: string) {
      signal.removeEventListener("abort", abort)
      clearTimeout(timer)
      socket.onmessage = socket.onclose = socket.onerror = null
      if (socket.readyState < 2) socket.close()
      if (err) reject(Error(err))
      else resolve("已收到 " + count + " 条事件")
    }
    const abort = () => finish("监听已停止")
    const timer = setTimeout(() => finish(), timeout)
    signal.addEventListener("abort", abort, { once: true })
    socket.onmessage = (event) => {
      count++
      output(typeof event.data === "string" ? event.data.slice(0, 8192) + "\n" : "[二进制消息]\n")
    }
    socket.onclose = (e) => finish(e.wasClean ? undefined : "监听连接异常关闭 " + e.code)
    socket.onerror = () => finish("监听连接失败")
  })
}
