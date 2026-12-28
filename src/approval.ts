import { existsSync, statSync } from "node:fs"
import { relative } from "node:path"
import { bin } from "./config.ts"
import type { ProjectFiles } from "./files.ts"
import { execute, runShell, type CommandResult } from "./process.ts"

type Approved = (signal: AbortSignal) => Promise<CommandResult>

// 每段分别校验，只用通过校验的参数重建命令。
function words(source: string) {
  if (source.length > 2048 || /[\x00-\x1f\x7f|;&<>$`(){}@#*?\[\]“”‘’]/u.test(source)) return
  const parts = source.trim().match(/"[^"]*"|'[^']*'|[^\s'"]+/gu)
  if (!parts || parts.length > 12 || parts.join(" ") !== source.trim().replace(/ +/g, " ")) return
  return parts.map((v) => (/^['"]/.test(v) ? v.slice(1, -1) : v))
}

// 只允许目录列表投影为普通属性。禁止脚本块、表达式、额外管道和任意属性访问。
function listingProjection(source: string) {
  const match = /^ *Select-Object +(?:-Property +)?([A-Za-z]+(?: *, *[A-Za-z]+)*) *$/i.exec(source)
  if (!match) return
  const fields = match[1]!.split(/ *, */)
  const properties = new Set([
    "mode",
    "name",
    "length",
    "fullname",
    "extension",
    "lastwritetime",
    "creationtime",
    "attributes",
    "psiscontainer",
  ])
  if (!fields.every((s) => properties.has(s.toLowerCase()))) return
  return " | Select-Object -Property " + fields.join(",")
}

const gitRead = new Map<string, RegExp>([
  ["status", /^(?:--(?:short|branch|porcelain(?:=v[12])?|untracked-files=no)|-[sb]{1,2})$/],
  ["diff", /^(?:--(?:stat|shortstat|name-only|name-status|cached|staged|check|numstat|summary))$/],
  ["log", /^(?:--(?:oneline|stat|no-merges|decorate|graph|max-count=[1-9]\d?)|-[1-9]\d?)$/],
  ["branch", /^(?:--(?:show-current|list|all)|-a)$/],
  ["ls-files", /^(?:--(?:cached|modified|deleted|others|exclude-standard)|-[cmd])$/],
  ["rev-parse", /^(?:--show-toplevel|--is-inside-work-tree|--short|HEAD|--abbrev-ref)$/],
])
function quoted(s: string) {
  return "'" + s.replaceAll("'", "''") + "'"
}
function item(files: ProjectFiles, path: string) {
  if (!path || /^[-~]|^[\\/]{2}|^[a-zA-Z]+:(?![\\/])/.test(path) || /[‘’“”\r\n]/.test(files.root))
    return
  try {
    return files.path(path)
  } catch {
    return
  }
}
export function automaticCommand(
  command: string,
  files: ProjectFiles,
  timeout?: number
): Approved | undefined {
  if (command.length > 2048 || /[\r\n]/.test(command)) return
  const pipe = command.indexOf("|")
  const projection = pipe < 0 ? "" : listingProjection(command.slice(pipe + 1))
  if (projection === undefined) return
  const tokens = words(pipe < 0 ? command : command.slice(0, pipe))
  if (!tokens) return
  const [first, ...args] = tokens
  const name = first?.toLowerCase()
  if (projection && name !== "get-childitem") return
  const shell =
    (script: string): Approved =>
    (signal) =>
      runShell(script, files.root, signal, timeout)
  const program =
    (exe: string, options: string[]): Approved =>
    (signal) =>
      execute(exe, options, files.root, signal, timeout)
  if (name === "get-location" && !args.length) return shell("Get-Location")
  if (name === "get-date" && !args.length) return shell("Get-Date")
  if (name === "write-output" && args.length === 1 && !args[0]!.startsWith("-"))
    return shell("Write-Output " + quoted(args[0]!))
  if (name === "git") {
    if (args.length === 1 && args[0] === "--version") return program(bin.git, args)
    const [verb = "", ...options] = args
    const allow = gitRead.get(verb)
    if (!allow || !options.every((s) => allow.test(s))) return
    if (
      verb === "diff" &&
      !options.some((s) =>
        /^--(stat|name-only|name-status|check|shortstat|numstat|summary)$/.test(s)
      )
    )
      return
    if (verb === "rev-parse" && !options.length) return
    const flags = verb === "diff" || verb === "log" ? ["--no-ext-diff", "--no-textconv"] : []
    return program(bin.git, [
      "--no-pager",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.hooksPath=",
      "-c",
      "color.ui=false",
      verb,
      ...flags,
      ...options,
    ])
  }
  if (name === "node") {
    if (args.length === 1 && ["--version", "-v"].includes(args[0]!))
      return program(process.execPath, args)
    if (args.length === 2 && ["--check", "-c"].includes(args[0]!)) {
      const path = item(files, args[1]!)
      if (path && existsSync(path) && statSync(path).isFile() && /\.[mc]?[jt]s$/i.test(path))
        return program(process.execPath, ["--check", path])
    }
    // 只运行显式指定的项目测试文件，禁用文件写入、子进程和原生扩展。
    if (args[0] === "--test" && args.length > 1 && !/[,=*]/.test(files.root)) {
      const tests = []
      for (const name of args.slice(1)) {
        const path = item(files, name)
        if (
          !path ||
          !/\.(test|spec)\.[mc]?[jt]s$/i.test(path) ||
          !existsSync(path) ||
          !statSync(path).isFile()
        )
          return
        tests.push("./" + relative(files.root, path).replaceAll("\\", "/"))
      }
      return program(process.execPath, [
        "--permission",
        "--allow-fs-read=" + files.root,
        "--test",
        "--test-isolation=none",
        ...tests,
      ])
    }
    return
  }
  const cmd = ["Get-ChildItem", "Get-Item", "Test-Path", "Get-Content"].find(
    (s) => s.toLowerCase() === name
  )
  if (!cmd) return
  const options: string[] = []
  let file: string | undefined
  for (let i = 0; i < args.length; i++) {
    const key = args[i]!.toLowerCase()
    if (cmd === "Get-ChildItem" && ["-file", "-directory", "-name", "-force"].includes(key))
      options.push(key)
    else if (cmd === "Get-Content" && key === "-raw") options.push("-Raw")
    else if (
      cmd === "Get-Content" &&
      ["-totalcount", "-head", "-tail"].includes(key) &&
      /^[1-9]\d{0,3}$/.test(args[i + 1] ?? "")
    )
      options.push(key, args[++i]!)
    else if (["-path", "-literalpath"].includes(key) && !file && args[i + 1]) file = args[++i]
    else if (!key.startsWith("-") && !file) file = args[i]
    else return
  }
  if (!file && cmd !== "Get-ChildItem") return
  const path = item(files, file ?? ".")
  if (!path) return
  if (cmd === "Get-Content") {
    if (!existsSync(path)) return
    const stat = statSync(path)
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) return
    options.push("-Encoding", "UTF8")
  }
  return shell([cmd, "-LiteralPath", quoted(path), ...options].join(" ") + projection)
}
