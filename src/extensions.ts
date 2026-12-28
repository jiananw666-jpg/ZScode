import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs"
import { join, resolve, dirname, basename } from "node:path"
import { homedir } from "node:os"
import { availableSkills, skillText, readJSON, windows, type Config } from "./config.ts"
import { runBash, runShell } from "./process.ts"
import { isMap, settingsMap, strings } from "./rpc.ts"
import type { Args } from "./schema.ts"
import { inside } from "./files.ts"

interface Definition {
  name: string
  description: string
  source: string
  file?: string
  role?: boolean
  tools?: string[]
  readOnly?: boolean
  memory?: "project" | "local" | "off" | "user"
  model?: string
}
interface Hook {
  matcher: string
  spec: Args
  folder?: string
}
export interface ExtensionOptions {
  plugins?: string[]
  restricted?: boolean
  denied?: string[]
  tools?: string[]
}
const safeName = /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,63}$/u
const forbidden = new Set(["__proto__", "prototype", "constructor"])
function plainFile(file: string) {
  if (!existsSync(file)) return ""
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 128000)
    throw Error("扩展文本需为 128 KB 内的普通文件 " + basename(file))
  return readFileSync(file, "utf8").replace(/^\uFEFF/, "")
}
function regular(path: string) {
  if (!existsSync(path)) return false
  const real = realpathSync.native(path)
  return (
    (windows ? real.toLowerCase() === resolve(path).toLowerCase() : real === resolve(path)) &&
    !lstatSync(path).isSymbolicLink()
  )
}
function parse(source: string) {
  const head = /^---\s*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source)
  const headers = new Map<string, string>()
  for (const line of head?.[1]?.split(/\r?\n/) ?? []) {
    const match = /^([\w-]+)\s*:\s*(.*)$/.exec(line)
    if (match) headers.set(match[1]!, match[2]!.trim().replace(/^["']|["']$/g, ""))
  }
  return { headers, body: source.slice(head?.[0].length ?? 0).trim() }
}
export function guidance(root: string, user: string) {
  const folders = [root]
  const home = resolve(homedir())
  let current = root
  // 只继承所属仓库内的上级指引。遇到工作区外层时不读取磁盘根目录或其他无关项目。
  const parents: string[] = []
  while (!existsSync(join(current, ".git")) && dirname(current) !== current && current !== home) {
    current = dirname(current)
    if (dirname(current) === current || current === home || basename(current).startsWith(".")) break
    parents.push(current)
  }
  if (existsSync(join(current, ".git")) && parents.length) folders.unshift(...parents.reverse())
  const pieces: string[] = []
  function append(file: string, title: string) {
    if (!regular(file)) return
    const value = plainFile(file)
    if (value.trim()) pieces.push("## " + title + " " + basename(file) + "\n" + value)
  }
  append(join(user, "ZSCODE.md"), "用户配置")
  for (const d of folders)
    for (const f of ["AGENTS.md", "ZSCODE.md"])
      append(join(d, f), d === root ? "当前项目" : "上级项目")
  return pieces.join("\n\n")
}

export class Extensions {
  private config: Config
  private root: string
  private options: ExtensionOptions
  private skills = new Map<string, Definition>()
  private roles = new Map<string, Definition>()
  private hooks = new Map<string, Hook[]>()
  plugins: string[] = []
  servers: Args = Object.create(null)
  constructor(config: Config, root: string, opts: ExtensionOptions) {
    this.config = config
    this.root = root
    this.options = opts
  }
  load() {
    this.skills.clear()
    this.roles.clear()
    this.hooks.clear()
    this.plugins = []
    this.servers = Object.create(null)
    for (const skill of availableSkills)
      this.skills.set(skill, {
        name: skill,
        description: {
          "code-review": "检查实际变更及影响",
          verify: "验证功能与边界",
          simplify: "精简复杂实现",
        }[skill],
        source: "内置",
      })
    if (this.options.restricted) return
    const settings = this.config.settings
    this.addHooks(settings?.hooks)
    const folders = [...strings(settings?.plugins), ...strings(this.options.plugins)]
    for (const dir of new Set(folders)) this.plugin(resolve(this.root, dir))
    this.discover(this.config.dir, "用户")
    const project = join(this.root, ".zscode")
    if (regular(project) && !inside(this.config.dir, project)) this.discover(project, "项目")
  }
  private plugin(folder: string) {
    if (!regular(folder) || !lstatSync(folder).isDirectory())
      throw Error("插件必须是普通目录 " + folder)
    const file = [join(folder, "plugin.json"), join(folder, ".zscode-plugin", "plugin.json")].find(
      regular
    )
    if (!file) throw Error("未找到 plugin.json " + folder)
    const meta = settingsMap(JSON.parse(plainFile(file)), "插件说明")
    const name = String(meta.name ?? basename(folder))
    if (!safeName.test(name) || forbidden.has(name) || this.plugins.includes(name))
      throw Error("插件名称重复或无效 " + name)
    this.plugins.push(name)
    const read = (path: string) => {
      const target = resolve(folder, path)
      if (!inside(folder, target) || !regular(target)) throw Error("插件配置不在插件目录中")
      return settingsMap(readJSON(target, null), "插件配置")
    }
    this.discover(folder, name, name + ":")
    const hooks =
      typeof meta.hooks === "string"
        ? read(meta.hooks)
        : (meta.hooks ??
          (regular(join(folder, "hooks", "hooks.json")) ? read("hooks/hooks.json") : undefined))
    if (isMap(hooks)) this.addHooks(hooks.hooks ?? hooks, folder)
    const mcp =
      typeof meta.mcpServers === "string"
        ? read(meta.mcpServers)
        : (meta.mcpServers ?? (regular(join(folder, ".mcp.json")) ? read(".mcp.json") : undefined))
    if (isMap(mcp))
      for (const [key, spec] of Object.entries(settingsMap(mcp.mcpServers ?? mcp, "插件服务"))) {
        if (!isMap(spec)) throw Error("插件服务配置无效")
        const expand = (s: string) => s.replaceAll("$ZSCODE_PLUGIN_ROOT", () => folder)
        this.servers[name + "_" + key] = {
          ...spec,
          ...(typeof spec.command === "string"
            ? { command: expand(spec.command), args: strings(spec.args).map(expand) }
            : {}),
        }
      }
  }
  private discover(folder: string, source: string, prefix = "") {
    const scan = (kind: "skills" | "agents") => {
      const dir = join(folder, kind),
        isRole = kind === "agents"
      if (!regular(dir) || !lstatSync(dir).isDirectory()) return
      for (const entry of readdirSync(dir, { withFileTypes: true }).slice(0, 200)) {
        if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue
        const filename = join(dir, entry.name)
        const file = entry.isDirectory()
          ? join(filename, isRole ? "AGENT.md" : "SKILL.md")
          : filename
        if (!/\.md$/i.test(file) || !regular(file)) continue
        const { headers, body } = parse(plainFile(file))
        const short = headers.get("name") || entry.name.replace(/\.md$/i, "")
        if (!body || !safeName.test(short) || forbidden.has(short)) continue
        const name = prefix + short
        if (
          !prefix &&
          (availableSkills.some((n) => n === name) ||
            ["Explore", "Plan", "general-purpose"].includes(name))
        )
          continue
        const roles = (headers.get("tools") ?? headers.get("allowed-tools"))
          ?.replace(/[\[\]"']/g, "")
          .split(/[,\s]+/)
          .filter(Boolean)
        const memory = headers.get("memory")
        const definition: Definition = {
          name,
          source,
          file,
          role: isRole,
          description: (headers.get("description") || body.split(/\r?\n/)[0] || name).slice(0, 220),
          tools: roles,
          model: headers.get("model"),
          readOnly:
            headers.get("read-only") === "true" ||
            headers.get("permissionMode") === "plan" ||
            (isRole && source === "项目"),
          ...(memory === "user" || memory === "local" || memory === "project" || memory === "off"
            ? { memory }
            : {}),
        }
        const registry = isRole ? this.roles : this.skills
        if (registry.has(name) && source === "项目") continue
        registry.set(name, definition)
      }
    }
    scan("skills")
    scan("agents")
  }
  names() {
    return [...this.skills.keys()]
  }
  summaries() {
    return [...this.skills.values()].map(({ name, description, source }) => ({
      name,
      description,
      source,
    }))
  }
  agents() {
    return [...this.roles.values()].map(({ name, description, source }) => ({
      name,
      description,
      source,
    }))
  }
  role(name: string) {
    return this.roles.get(name)
  }
  skill(name: string) {
    return this.skills.get(name)
  }
  text(name: string, args = "", role = false) {
    const item = (role ? this.roles : this.skills).get(name)
    if (!item) throw Error((role ? "没有这个子助手 " : "找不到技能 ") + name)
    if (!item.file) return skillText(name)
    if (!regular(item.file)) throw Error("技能文件已移动")
    const { body } = parse(plainFile(item.file))
    if (!body) throw Error("扩展文件为空")
    return body.replace(
      /\$ARGUMENTS(?:\[(\d+)\])?|\$(\d+)\b/g,
      (_, idx: number | undefined, n: number | undefined) => {
        const num = idx ?? n
        return num === undefined ? args : (args.split(/\s+/)[Number(num)] ?? "")
      }
    )
  }
  get hasToolHooks() {
    return ["PreToolUse", "PostToolUse", "PostToolUseFailure"].some((name) => this.hooks.has(name))
  }
  private addHooks(raw: unknown, folder?: string) {
    if (raw === undefined) return
    for (const [type, list] of Object.entries(settingsMap(raw, "hooks"))) {
      const entries = this.hooks.get(type) ?? []
      for (const item of Array.isArray(list) ? list : [list]) {
        const group = settingsMap(item, "钩子")
        const matcher = String(group.matcher ?? "*")
        for (const hook of Array.isArray(group.hooks) ? group.hooks : [item]) {
          const spec = settingsMap(hook, "钩子命令")
          if (
            (spec.type !== undefined && spec.type !== "command") ||
            typeof spec.command !== "string" ||
            !spec.command.trim()
          )
            throw Error("钩子需要 command 命令")
          entries.push({ spec, matcher, folder })
        }
      }
      this.hooks.set(type, entries)
    }
  }
  async fire(type: string, event: Args, signal: AbortSignal) {
    let updated: Args | undefined
    const notes: string[] = []
    for (const { matcher, spec, folder } of this.hooks.get(type) ?? []) {
      const tool = String(event.tool_name ?? event.source ?? event.agent_type ?? "")
      if (
        matcher !== "*" &&
        matcher !== "" &&
        !matcher
          .split("|")
          .some((key) => (key.endsWith("*") ? tool.startsWith(key.slice(0, -1)) : tool === key))
      )
        continue
      const shell = String(spec.shell ?? (windows ? "PowerShell" : "Bash"))
      if (!["PowerShell", "Bash"].includes(shell))
        throw Error("钩子 shell 仅支持 PowerShell 或 Bash")
      if (
        this.options.denied?.includes(shell) ||
        (this.options.tools && !this.options.tools.includes(shell))
      )
        continue
      const timeout = Number(spec.timeoutMs ?? Number(spec.timeout ?? 15) * 1000)
      if (!Number.isInteger(timeout) || timeout < 100 || timeout > 120000)
        throw Error("钩子超时范围为 100 至 120000 毫秒")
      const input =
        JSON.stringify({
          ...event,
          hook_event_name: type,
          ...(updated ? { tool_input: updated } : {}),
          ...(folder ? { plugin_root: folder } : {}),
        }) + "\n"
      const run = shell === "PowerShell" ? runShell : runBash
      const reply = await run(String(spec.command), this.root, signal, timeout, { stdin: input })
      if (reply.exitCode !== 0)
        throw Error(
          type + " 钩子拒绝或执行失败 " + reply.exitCode + " " + reply.stderr.slice(0, 500)
        )
      const text = reply.stdout.trim()
      if (!text) continue
      if (!text.startsWith("{")) {
        if (type === "SessionStart" || type === "UserPromptSubmit") notes.push(text.slice(0, 2000))
        continue
      }
      const result = settingsMap(JSON.parse(text), "钩子响应")
      const out = isMap(result.hookSpecificOutput) ? result.hookSpecificOutput : result
      if (
        result.continue === false ||
        result.decision === "block" ||
        out.permissionDecision === "deny"
      )
        throw Error(
          "钩子阻止 " +
            type +
            " " +
            String(result.stopReason ?? result.reason ?? out.permissionDecisionReason ?? "").slice(
              0,
              500
            )
        )
      if (typeof out.additionalContext === "string")
        notes.push(out.additionalContext.slice(0, 2000))
      if (type === "PreToolUse" && out.updatedInput !== undefined)
        updated = settingsMap(out.updatedInput, "更新的工具参数")
    }
    return { updated, context: notes.join("\n").slice(0, 6000) }
  }
}
