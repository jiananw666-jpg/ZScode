import { randomUUID } from "node:crypto"
import {
  existsSync,
  readFileSync,
  mkdirSync,
  renameSync,
  writeFileSync,
  unlinkSync,
  statSync,
} from "node:fs"
import { spawnSync } from "node:child_process"
import { homedir } from "node:os"
import { isAbsolute, join, resolve, delimiter } from "node:path"

export const ROOT = resolve(import.meta.dirname, "..")
export const VERSION = "4.0.1"
export const official = "https://api.deepseek.com"
export const windows = process.platform === "win32"
function program(name: string, ...parts: string[]) {
  const local = join(ROOT, "vendor", ...parts, name + ".exe")
  return windows && existsSync(local) ? local : name
}
export const bin = {
  rg: program("rg", "bin"),
  git: program("git", "git", "cmd"),
  shell: windows
    ? join(
        process.env.SystemRoot || "C:\\Windows",
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe"
      )
    : "pwsh",
}
export const defaultModel = "deepseek-flash"
export const pro = "deepseek-v4-pro"
export function supportsVision(config: Config, model = config.model) {
  return (
    config.settings?.vision ??
    (config.baseURL === official && [defaultModel, "deepseek-v4-flash-vision-exp"].includes(model))
  )
}
export const availableSkills = ["code-review", "simplify", "verify"] as const
export type Mode = "default" | "auto" | "acceptEdits" | "plan" | "bypassPermissions"
export function permissionMode(input: string): Mode {
  if (input === "bypass") return "bypassPermissions"
  if (
    input === "default" ||
    input === "auto" ||
    input === "acceptEdits" ||
    input === "plan" ||
    input === "bypassPermissions"
  )
    return input
  throw Error("不支持的权限模式。请选择 auto、default、acceptEdits、plan 或 bypassPermissions")
}
export interface Config {
  dir: string
  baseURL: string
  model: string
  mode: Mode
  rules: string
  light: boolean
  motion: boolean
  searchURL: string
  maxTokens: number
  worktreeRoot?: string
  settings?: Settings
  token: () => string
}
export interface Settings {
  pricing?: import("./usage.ts").Pricing
  autoMemoryEnabled?: boolean
  autoMemoryDirectory?: string
  autoCompactChars?: number
  vision?: boolean
  mcpServers?: Record<string, unknown>
  plugins?: string[]
  hooks?: Record<string, unknown>
  languageServers?: Record<string, unknown>
  deferTools?: boolean
  memoryScopes?: Record<string, "user" | "project" | "local" | "off">
  autoMemoryCapture?: boolean
  baseURL?: string
  model?: string
  permissions?: { defaultMode?: Mode }
  theme?: string
  prefersReducedMotion?: boolean
  worktreeRoot?: string
  searchURL?: string
  maxTokens?: number
  env?: Record<string, string>
}

export function atomicWrite(file: string, text: string | Buffer, mode = 0o600) {
  const tmp = file + "." + randomUUID() + ".tmp"
  writeFileSync(tmp, text, { mode, flag: "wx", flush: true })
  try {
    renameSync(tmp, file)
  } catch (error) {
    try {
      unlinkSync(tmp)
    } catch {}
    throw error
  }
}

export function readJSON<T>(file: string, fallback: T): T {
  if (!existsSync(file)) return fallback
  try {
    return JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""))
  } catch {
    throw Error("无法读取 JSON 文件 " + file + "。请检查内容，原文件已保留。")
  }
}

export function toolEnv() {
  const env: NodeJS.ProcessEnv = {}
  // 仅传递系统和常见构建工具需要的变量，不把父进程的账号或服务配置带入项目。
  const system =
    /^(?:PATH|PATHEXT|SystemRoot|SystemDrive|windir|ComSpec|TEMP|TMP|TMPDIR|HOME|USERPROFILE|USERNAME|HOMEDRIVE|HOMEPATH|USERDOMAIN|APPDATA|LOCALAPPDATA|PROGRAMDATA|ProgramFiles(?:\(x86\))?|ProgramW6432|CommonProgramFiles(?:\(x86\))?|CommonProgramW6432|PSModulePath|PUBLIC|ALLUSERSPROFILE|OS|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|COMPUTERNAME|SHELL|TERM|COLORTERM|NO_COLOR|LANG|LANGUAGE|LC_[A-Z_]+|TZ|ICU_DATA)$/i
  const build =
    /^(?:JAVA_HOME|GOPATH|GOROOT|CARGO_HOME|RUSTUP_HOME|DOTNET_ROOT|ANDROID_HOME|ANDROID_SDK_ROOT|VIRTUAL_ENV|CONDA_PREFIX|PNPM_HOME|NVM_HOME|NVM_SYMLINK|VCPKG_ROOT|CUDA_PATH|VSINSTALLDIR|INCLUDE|LIB|LIBPATH|CC|CXX|CFLAGS|CXXFLAGS|LDFLAGS|PKG_CONFIG_PATH)$/i
  for (const [k, v] of Object.entries(process.env)) {
    if (system.test(k) || build.test(k)) env[k] = v
  }
  const path = env.Path ?? env.PATH ?? ""
  delete env.Path
  env.PATH = [
    join(ROOT, "vendor", "bin"),
    join(ROOT, "vendor", "git", "cmd"),
    join(ROOT, "vendor", "node"),
    path,
  ]
    .filter(Boolean)
    .join(delimiter)
  return env
}

function credential(dir: string) {
  const keyPath = join(dir, "deepseek.dpapi")
  if (!windows || !existsSync(keyPath)) return process.env.DEEPSEEK_API_KEY?.trim()
  const command = [
    "$ErrorActionPreference='Stop'",
    "[void][Reflection.Assembly]::Load('System.Security, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a')",
    "$b=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($env:ZS_KEY_FILE),$null,'CurrentUser')",
    "try{[Console]::Write([Text.Encoding]::UTF8.GetString($b))}finally{[Array]::Clear($b,0,$b.Length)}",
  ].join(";")
  const out = spawnSync(bin.shell, ["-NoProfile", "-NonInteractive", "-Command", command], {
    env: { ...toolEnv(), ZS_KEY_FILE: keyPath },
    windowsHide: true,
    timeout: 15000,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  })
  if (out.status !== 0)
    throw Error("当前 Windows 账户无法读取独立凭证，请检查账户或运行 ZScode --set-key。")
  return out.stdout.trim()
}
export function endpoint(url: string) {
  const candidate = new URL(url)
  if (candidate.username || candidate.password || candidate.search || candidate.hash)
    throw Error("服务地址不能包含凭证、查询参数或片段")
  const local = ["127.0.0.1", "[::1]", "localhost"].includes(candidate.hostname)
  if (candidate.protocol !== "https:" && !(local && candidate.protocol === "http:"))
    throw Error("服务地址须使用 HTTPS 或本机回环地址")
  return candidate.href.replace(/\/+$/, "")
}
export function modelFor(base: string, model: string) {
  if (base !== official) return model
  if (/^(pro|deepseek-v4-pro)$/i.test(model)) return pro
  if (/^(flash|deepseek-flash|deepseek-v4\.1-flash(?:-1214)?)$/i.test(model)) return defaultModel
  if (!/^deepseek-[\w.-]+$/i.test(model))
    throw Error("不支持的 DeepSeek 模型，请使用 " + defaultModel + " 或 " + pro)
  return model
}

export function modelLabel(model: string) {
  if (model === defaultModel) return "DeepSeek Flash"
  if (model === pro) return "DeepSeek V4 Pro"
  return model
}

export function modelQuestion(text: string) {
  if (text.length > 96 || /[\r\n]/.test(text.trim())) return false
  const question = text
    .trim()
    .replace(/[。？?!！.]+$/u, "")
    .trim()
  if (
    /^(?:what|which) (?:ai |language )?model (?:are you(?: using| running)?|is (?:active|this))$/i.test(
      question
    )
  )
    return true
  const q = question
    .replace(/[\s，,]/gu, "")
    .replace(/^(?:请问|请告诉我|告诉我)/u, "")
    .replace(/[呢呀啊吗]$/u, "")
  return /^(?:你|本次会话|当前会话|我们|我)?(?:现在|目前|当前)?(?:正在)?(?:使用|用|运行)?的?(?:(?:大|语言)?模型(?:名称|名字|型号)?是?(?:什么|啥|哪个|哪一个|哪款)|是?(?:什么|啥|哪个|哪一个|哪款)(?:大|语言)?模型)$/u.test(
    q
  )
}

function init(file: string, value: string) {
  try {
    writeFileSync(file, value, { encoding: "utf8", mode: 0o600, flag: "wx" })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err
  }
}
export function loadConfig(
  overrides: { model?: string; settings?: string; permissionMode?: Mode } = {}
): Config {
  const env = process.env
  const dir = env.ZSCODE_CONFIG_DIR || join(homedir(), ".zscode")
  if (!isAbsolute(dir)) throw Error("ZSCODE_CONFIG_DIR 需要绝对路径")
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = join(dir, "settings.json")
  const defaults: Settings = {
    model: defaultModel,
    baseURL: official,
    permissions: { defaultMode: "auto" },
    theme: "dark",
  }
  init(file, JSON.stringify(defaults, null, 2) + "\n")
  const conf = overrides.settings ? resolve(overrides.settings) : file
  if (!existsSync(conf)) throw Error("设置文件不存在 " + conf)
  const data = readJSON<Settings>(conf, defaults)
  if (!data || Array.isArray(data) || typeof data !== "object")
    throw Error("设置文件需要 JSON 对象")
  if (data.env && Object.keys(data.env).length)
    throw Error("设置中的 env 字段不生效。请使用 baseURL、model 和独立的凭证。")
  const baseURL = endpoint(env.ZSCODE_BASE_URL || data.baseURL || official)
  const selected = overrides.model || env.ZSCODE_MODEL || data.model || defaultModel
  if (typeof selected !== "string" || !/^[\w./:-]{1,110}$/.test(selected))
    throw Error("模型名称无效")
  const model = modelFor(baseURL, selected)
  const mode = permissionMode(overrides.permissionMode ?? data.permissions?.defaultMode ?? "auto")
  const rulePath = join(dir, "coding-rules.md")
  init(rulePath, readFileSync(join(ROOT, "rules", "coding.md"), "utf8"))
  if (statSync(rulePath).size > 1024 * 256) throw Error("编码规范超过 256 KiB，请精简后重试")
  const rules = readFileSync(rulePath, "utf8").trim()
  if (!rules) throw Error("编码规范为空，请恢复 " + rulePath)
  let secret: string | undefined
  return {
    dir,
    settings: data,
    baseURL,
    model,
    rules,
    mode,
    light: data.theme?.startsWith("light") ?? false,
    motion: env.ZSCODE_MOTION !== "0" && !data.prefersReducedMotion,
    worktreeRoot: env.ZSCODE_WORKTREE_ROOT || data.worktreeRoot,
    searchURL: data.searchURL ? endpoint(data.searchURL) : baseURL + "/v1/tools/search",
    maxTokens:
      typeof data.maxTokens === "number" &&
      Number.isSafeInteger(data.maxTokens) &&
      data.maxTokens >= 256 &&
      data.maxTokens <= 65536
        ? data.maxTokens
        : 8192,
    token: () => {
      secret ??=
        env.ZSCODE_AUTH_TOKEN ||
        env.ZSCODE_API_KEY ||
        (baseURL === official ? credential(dir) : undefined)
      if (!secret)
        throw Error(
          baseURL === official
            ? "请运行 ZScode --set-key 或设置 DEEPSEEK_API_KEY。"
            : "自定义地址需要独立的 ZSCODE_API_KEY。"
        )
      return secret
    },
  }
}
export function skillText(name: string) {
  if (!availableSkills.some((s) => s === name)) throw Error("找不到内置技能 " + name)
  return readFileSync(join(ROOT, "rules", name + ".md"), "utf8").trim()
}
export function saveSetting(config: Config, patch: Partial<Settings>) {
  const file = join(config.dir, "settings.json")
  const data = readJSON<Settings>(file, {})
  if (patch.permissions) patch.permissions = { ...data.permissions, ...patch.permissions }
  atomicWrite(file, JSON.stringify({ ...data, ...patch }, null, 2) + "\n")
}
