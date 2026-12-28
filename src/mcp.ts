import { existsSync, statSync } from "node:fs"
import { resolve } from "node:path"
import { VERSION, readJSON } from "./config.ts"
import { isMap, settingsMap, ProcessConnection, HttpConnection, type Connection } from "./rpc.ts"
import { requiredText, type Args, type ToolDefinition } from "./schema.ts"

const supported = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]
const latest = supported[0]!
interface Server {
  name: string
  rpc: Connection
  capabilities: Args
  refresh: boolean
  tasks: boolean
  version: string
}
interface Entry {
  server: Server
  original: string
  definition: ToolDefinition
  schema: Args
  task: boolean
}
export function mcpConfig(spec: string, root: string) {
  let value: unknown
  if (spec.trim().startsWith("{")) value = JSON.parse(spec)
  else {
    const path = resolve(root, spec)
    if (!existsSync(path) || statSync(path).size > 1024 * 1024) throw Error("MCP 配置不存在或过大")
    value = readJSON(path, null)
  }
  const cfg = settingsMap(value, "MCP 配置")
  return settingsMap(cfg.mcpServers ?? cfg, "MCP 服务列表")
}
function slug(s: string) {
  return s.replace(/[^a-zA-Z0-9_-]/g, "_")
}
function validateInput(value: unknown, schema: Args, label: string, depth = 0) {
  if (depth >= 32) throw Error("MCP 参数层级过深")
  const expected = schema.type
  const matches = (s: unknown) =>
    s === "null"
      ? value === null
      : s === "integer"
        ? Number.isSafeInteger(value)
        : s === "array"
          ? Array.isArray(value)
          : s === "object"
            ? isMap(value)
            : s === typeof value
  if (expected && !(Array.isArray(expected) ? expected.some(matches) : matches(expected)))
    throw Error(label + " 类型不符")
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) throw Error(label + " 取值错误")
  if (isMap(value)) {
    for (const k of Array.isArray(schema.required) ? schema.required : [])
      if (typeof k === "string" && !Object.hasOwn(value, k)) throw Error("缺少 MCP 必填参数 " + k)
    const fields = isMap(schema.properties) ? schema.properties : {}
    for (const [key, item] of Object.entries(value)) {
      const rule = Object.hasOwn(fields, key) ? fields[key] : schema.additionalProperties
      if (rule === false) throw Error("不支持的 MCP 参数 " + key)
      if (isMap(rule)) validateInput(item, rule, label + "." + key, depth + 1)
    }
  }
  if (Array.isArray(value) && isMap(schema.items))
    for (const item of value) validateInput(item, schema.items, label + "[]", depth + 1)
}
async function pages(server: Server, kind: "tools" | "resources", signal: AbortSignal) {
  const result: Args[] = [],
    seen = new Set<string>()
  let cursor: unknown
  do {
    const page = settingsMap(
      await server.rpc.request(kind + "/list", cursor ? { cursor } : {}, signal),
      "服务清单"
    )
    const items = page[kind]
    if (!Array.isArray(items) || items.some((item) => !isMap(item)))
      throw Error("MCP 清单格式不正确")
    result.push(...items)
    cursor = page.nextCursor
    if (
      result.length > 2000 ||
      seen.size > 50 ||
      (cursor && (typeof cursor !== "string" || seen.has(cursor)))
    )
      throw Error("MCP 清单分页过多或重复")
    if (typeof cursor === "string") seen.add(cursor)
  } while (cursor)
  return result
}
function supportsTasks(caps: Args) {
  if (!isMap(caps.tasks) || !isMap(caps.tasks.requests)) return false
  const tools = caps.tasks.requests.tools
  return isMap(tools) && isMap(tools.call)
}
function toolResult(response: unknown) {
  const result = settingsMap(response, "MCP 结果")
  if (result.isError)
    throw Error("外部工具执行失败 " + JSON.stringify(result.content ?? []).slice(0, 1000))
  return result
}
export class MCP {
  private servers = new Map<string, Server>()
  private entries = new Map<string, Entry>()
  private owners = new Map<string, Set<string>>()
  private errors = new Map<string, string>()
  private statusChanged: (name: string, error: string) => void
  constructor(report: (name: string, error: string) => void) {
    this.statusChanged = report
  }
  get definitions() {
    return [...this.entries.values()].map((e) => e.definition)
  }
  list() {
    return [
      ...[...this.servers.values()].map((s) => ({
        name: s.name,
        status: "connected",
        protocol: s.version,
        tools: [...this.entries.values()].filter((v) => v.server === s).length,
        resources: !!s.capabilities.resources,
        tasks: s.tasks,
      })),
      ...[...this.errors.entries()].map(([name, error]) => ({ name, status: "error", error })),
    ]
  }
  async start(specs: Args, root: string, signal: AbortSignal) {
    const names = Object.keys(specs)
    if (names.length > 32) throw Error("当前最多连接 32 个 MCP 服务")
    if (names.some((n) => !/^[a-zA-Z0-9_-]{1,32}$/.test(n)))
      throw Error("MCP 服务名须使用 1 至 32 位字母、数字、下划线或短横线")
    await Promise.all(
      names.map(async (name) => {
        let rpc: Connection | undefined
        try {
          const spec = settingsMap(specs[name], "MCP 服务")
          if (spec.disabled === true) return
          const event = (method: string) => {
            const srv = this.servers.get(name)
            if (srv && method === "notifications/tools/list_changed") srv.refresh = true
          }
          if (spec.url && spec.command) throw Error("不能同时设置 url 和 command")
          if (spec.type && !["stdio", "http", "streamable-http"].includes(String(spec.type)))
            throw Error("只支持 stdio 和 Streamable HTTP")
          rpc = spec.url
            ? new HttpConnection(spec, event)
            : new ProcessConnection(spec, root, false, event)
          const info = settingsMap(
            await rpc.request(
              "initialize",
              {
                protocolVersion: latest,
                capabilities: {},
                clientInfo: { name: "ZScode", version: VERSION },
              },
              signal
            ),
            "初始化结果"
          )
          const version = requiredText(info, "protocolVersion")
          if (!supported.includes(version)) throw Error("不兼容的协议版本 " + version)
          rpc.protocol = version
          const capabilities = settingsMap(info.capabilities, "服务能力")
          await rpc.notify("notifications/initialized", {})
          const server: Server = {
            name,
            rpc,
            capabilities,
            refresh: false,
            tasks: supportsTasks(capabilities),
            version,
          }
          if (capabilities.tools) await this.discover(server, signal)
          this.servers.set(name, server)
        } catch (e) {
          await rpc?.close()
          const reason = (e instanceof Error ? e.message : String(e)).slice(0, 500)
          this.errors.set(name, reason)
          this.statusChanged(name, reason)
        }
      })
    )
    signal.throwIfAborted()
  }
  private async discover(server: Server, signal: AbortSignal) {
    const found = await pages(server, "tools", signal)
    const additions = new Map<string, Entry>()
    for (const item of found) {
      const original = requiredText(item, "name")
      const name = ("mcp__" + server.name + "__" + slug(original)).slice(0, 64)
      if (
        (this.entries.has(name) && this.entries.get(name)?.server !== server) ||
        additions.has(name)
      )
        throw Error("MCP 工具名称重复 " + name)
      const schema = settingsMap(item.inputSchema, "工具 inputSchema")
      if (schema.type !== "object") throw Error("MCP 工具参数应为对象")
      const support = isMap(item.execution) ? item.execution.taskSupport : undefined
      if (support === "required" && !server.tasks)
        throw Error("工具要求任务执行，但服务未声明任务能力")
      const definition: ToolDefinition = {
        type: "function",
        function: {
          name,
          description: (
            "外部服务 " +
            server.name +
            " · " +
            String(item.description ?? original)
          ).slice(0, 1400),
          parameters: {
            type: "object",
            properties: {},
            required: [],
            additionalProperties: false,
            ...schema,
          } as ToolDefinition["function"]["parameters"],
        },
      }
      additions.set(name, {
        server,
        original,
        definition,
        schema,
        task: support === "required" || (support === "optional" && server.tasks),
      })
    }
    for (const [name, entry] of this.entries) if (entry.server === server) this.entries.delete(name)
    for (const [name, entry] of additions) this.entries.set(name, entry)
    server.refresh = false
  }
  async refresh(signal: AbortSignal) {
    for (const s of this.servers.values()) {
      if (!s.refresh) continue
      try {
        await this.discover(s, signal)
      } catch (error) {
        signal.throwIfAborted()
        // 不沿用可能已失效的旧定义。单个服务出错时，其余工具和对话仍能继续。
        const message = (error instanceof Error ? error.message : String(error)).slice(0, 500)
        for (const [name, entry] of this.entries) if (entry.server === s) this.entries.delete(name)
        this.servers.delete(s.name)
        this.errors.set(s.name, message)
        this.statusChanged(s.name, message)
        await s.rpc.close()
      }
    }
  }
  validate(name: string, args: unknown) {
    const entry = this.entries.get(name)
    if (!entry) throw Error("找不到外部工具 " + name)
    validateInput(args, entry.schema, name)
    return settingsMap(args, "MCP 参数")
  }
  async call(name: string, args: Args, signal: AbortSignal) {
    const entry = this.entries.get(name)
    if (!entry) throw Error("找不到外部工具 " + name)
    const { server, original } = entry
    const response = toolResult(
      await server.rpc.request(
        "tools/call",
        { name: original, arguments: args, ...(entry.task ? { task: {} } : {}) },
        signal
      )
    )
    if (isMap(response.task)) {
      const id = requiredText(response.task, "taskId")
      const owners = this.owners.get(id) ?? new Set<string>()
      owners.add(server.name)
      this.owners.set(id, owners)
      return { server: server.name, task_id: id, task: response.task }
    }
    return response
  }
  private service(name: string) {
    const server = this.servers.get(name)
    if (!server) throw Error("没有已连接的 MCP 服务 " + name)
    return server
  }
  async task(a: Args, signal: AbortSignal) {
    const taskId = requiredText(a, "task_id")
    const owners = [...(this.owners.get(taskId) ?? [])]
    const candidates = owners.length
      ? owners
      : [...this.servers.values()].filter((s) => s.tasks).map((s) => s.name)
    const server = this.service(
      typeof a.server === "string"
        ? a.server
        : candidates.length === 1
          ? candidates[0]!
          : "（请指定 server）"
    )
    if (!server.tasks) throw Error("此服务没有声明异步工具能力")
    if (a.cancel && (!isMap(server.capabilities.tasks) || !server.capabilities.tasks.cancel))
      throw Error("服务不支持取消任务")
    const result = settingsMap(
      await server.rpc.request(a.cancel ? "tasks/cancel" : "tasks/get", { taskId }, signal),
      "任务状态"
    )
    if (result.taskId !== taskId) throw Error("任务编号与请求不匹配")
    if (result.status === "completed")
      return {
        ...result,
        result: toolResult(await server.rpc.request("tasks/result", { taskId }, signal)),
      }
    return result
  }
  async listResources(a: Args, signal: AbortSignal) {
    const servers =
      typeof a.server === "string" ? [this.service(a.server)] : [...this.servers.values()]
    return (
      await Promise.all(
        servers
          .filter((s) => s.capabilities.resources)
          .map(async (s) =>
            (await pages(s, "resources", signal)).map((r) => ({ ...r, server: s.name }))
          )
      )
    ).flat()
  }
  async readResource(a: Args, signal: AbortSignal) {
    const server = this.service(requiredText(a, "server"))
    if (!server.capabilities.resources) throw Error("服务没有声明资源能力")
    return await server.rpc.request("resources/read", { uri: requiredText(a, "uri") }, signal)
  }
  async close() {
    await Promise.allSettled([...this.servers.values()].map((s) => s.rpc.close()))
    this.servers.clear()
    this.entries.clear()
    this.owners.clear()
    this.errors.clear()
  }
}
