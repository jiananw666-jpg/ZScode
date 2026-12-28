import { spawn, spawnSync } from "node:child_process"
import { join } from "node:path"
import { bin, toolEnv, windows } from "./config.ts"

export type CommandResult = { exitCode: number; stdout: string; stderr: string }
export async function execute(
  command: string,
  args: string[],
  cwd: string,
  signal: AbortSignal,
  timeout = 60000,
  extraEnv: NodeJS.ProcessEnv = {}
): Promise<CommandResult> {
  signal.throwIfAborted()
  return await new Promise((resolve, reject) => {
    const env = { ...toolEnv(), GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", ...extraEnv }
    const child = spawn(command, args, {
      env,
      cwd,
      windowsHide: true,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      detached: !windows,
    })
    let stopped = "",
      out = "",
      err = "",
      size = 0
    const stop = (reason: string) => {
      if (stopped || !child.pid || child.exitCode !== null) return
      stopped = reason
      if (windows) {
        const killer = join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe")
        spawnSync(killer, ["/PID", String(child.pid), "/T", "/F"], {
          windowsHide: true,
          timeout: 5000,
          stdio: "ignore",
        })
      } else {
        try {
          process.kill(-child.pid, "SIGKILL")
        } catch {}
      }
      if (child.exitCode === null) child.kill("SIGKILL")
    }
    const abort = () => stop("任务已取消")
    const timer = setTimeout(() => stop("命令执行超时"), timeout)
    signal.addEventListener("abort", abort, { once: true })
    child.stdout.setEncoding("utf8")
    child.stderr.setEncoding("utf8")
    child.stdout.on("data", (text: string) => {
      if ((size += text.length) > 2 * 1024 * 1024) stop("命令输出过大，请缩小范围")
      else out += text
    })
    child.stderr.on("data", (text: string) => {
      if ((size += text.length) > 2 * 1024 * 1024) stop("命令输出过大")
      else err += text
    })
    function clear() {
      clearTimeout(timer)
      signal.removeEventListener("abort", abort)
    }
    child.once("error", (e) => {
      clear()
      reject(Error("程序启动失败 " + command + " " + (e as NodeJS.ErrnoException).code))
    })
    child.once("close", (code) => {
      clear()
      if (stopped) reject(Error(stopped))
      else resolve({ exitCode: code ?? -1, stdout: out.trimEnd(), stderr: err.trimEnd() })
    })
  })
}

export function runShell(command: string, cwd: string, signal: AbortSignal, timeout?: number) {
  const script =
    "$ErrorActionPreference='Stop'\n$ProgressPreference='SilentlyContinue'\n[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)\n" +
    "$OutputEncoding=[Console]::OutputEncoding\n" +
    command +
    "\nif(-not $?){exit 1}\nif($null -ne $LASTEXITCODE){exit $LASTEXITCODE}"
  const code = Buffer.from(script, "utf16le").toString("base64")
  if (windows && code.length > 31000) throw Error("命令过长，请改用脚本文件")
  return execute(
    bin.shell,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-OutputFormat", "Text", "-EncodedCommand", code],
    cwd,
    signal,
    timeout
  )
}
