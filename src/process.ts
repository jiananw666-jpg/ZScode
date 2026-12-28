import { spawn, spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { delimiter, dirname, isAbsolute, join } from "node:path"
import { ROOT, bin, toolEnv, windows } from "./config.ts"

export interface ProcessOptions {
  stdin?: string
  output?: (chunk: string) => void
}
export type CommandResult = { exitCode: number; stdout: string; stderr: string }
export async function execute(
  command: string,
  args: string[],
  cwd: string,
  signal: AbortSignal,
  timeout = 60000,
  extraEnv: NodeJS.ProcessEnv = {},
  options: ProcessOptions = {}
): Promise<CommandResult> {
  signal.throwIfAborted()
  return await new Promise((resolve, reject) => {
    const env = { ...toolEnv(), GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", ...extraEnv }
    const child = spawn(command, args, {
      env,
      cwd,
      windowsHide: true,
      shell: false,
      stdio: "pipe",
      detached: !windows,
    })
    child.stdin.on("error", () => {})
    child.stdin.end(options.stdin)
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
      if (options.output) {
        options.output(text)
        out = (out + text).slice(-24000)
        return
      }
      if ((size += text.length) > 2 * 1024 * 1024) stop("命令输出过大，请缩小范围")
      else out += text
    })
    child.stderr.on("data", (text: string) => {
      if (options.output) {
        options.output(text)
        err = (err + text).slice(-24000)
        return
      }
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

export function runShell(
  command: string,
  cwd: string,
  signal: AbortSignal,
  timeout?: number,
  options?: ProcessOptions
) {
  const script =
    "$ErrorActionPreference='Stop'\n$ProgressPreference='SilentlyContinue'\n[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)\n" +
    "$OutputEncoding=[Console]::OutputEncoding\n[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)\n" +
    command +
    "\nif(-not $?){exit 1}\nif($null -ne $LASTEXITCODE){exit $LASTEXITCODE}"
  const code = Buffer.from(script, "utf16le").toString("base64")
  if (windows && code.length > 31000) throw Error("命令过长，请改用脚本文件")
  return execute(
    bin.shell,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-OutputFormat", "Text", "-EncodedCommand", code],
    cwd,
    signal,
    timeout,
    {},
    options
  )
}

export function bashPath() {
  const override = process.env.ZSCODE_BASH_PATH
  if (override) {
    if (!isAbsolute(override) || !existsSync(override))
      throw Error("请为 ZSCODE_BASH_PATH 提供有效的绝对路径")
    return override
  }
  if (!windows) return "bash"
  const roots = [
    join(ROOT, "vendor", "git"),
    ...["ProgramFiles", "ProgramW6432", "LocalAppData"].flatMap((key) => {
      const base = process.env[key]
      return base ? [join(base, "Git"), join(base, "Programs", "Git")] : []
    }),
  ]
  for (const folder of (process.env.PATH ?? "").split(delimiter)) {
    if (isAbsolute(folder) && existsSync(join(folder, "git.exe"))) roots.push(dirname(folder))
  }
  for (const root of roots) {
    for (const file of ["bin/bash.exe", "usr/bin/bash.exe", "usr/bin/sh.exe"]) {
      const path = join(root, file)
      if (existsSync(path)) return path
    }
  }
  throw Error("未找到 Bash。请安装 Git for Windows 或指定 ZSCODE_BASH_PATH。")
}
export function runBash(
  command: string,
  cwd: string,
  signal: AbortSignal,
  timeout?: number,
  options?: ProcessOptions
) {
  const file = bashPath()
  const env: NodeJS.ProcessEnv = { LANG: "C.UTF-8", LC_ALL: "C.UTF-8" }
  if (windows)
    env.PATH = [dirname(file), join(dirname(file), "..", "usr", "bin"), toolEnv().PATH].join(
      delimiter
    )
  // 便携的精简 Git 发行包缺少外部 sleep，按 Bash 常用的秒数和时间单位补足。
  const setup = windows
    ? [
        "set +o posix",
        "if ! command -v sleep >/dev/null; then",
        "  function sleep() { node -e 'const times=process.argv.slice(1);let ms=0;for(const x of times){const m=/^(\\d+(?:\\.\\d+)?)([smhd]?)$/.exec(x);if(!m)process.exit(1);ms+=Number(m[1])*({s:1,m:60,h:3600,d:86400}[m[2]]||1)*1000}if(!times.length||ms>2147483647)process.exit(1);setTimeout(()=>{},ms)' -- \"$@\"; }",
        "fi",
        "",
      ].join("\n")
    : ""
  return execute(
    file,
    ["--noprofile", "--norc", "-c", setup + command],
    cwd,
    signal,
    timeout,
    env,
    options
  )
}
