import { basename, extname, join } from "node:path"
import { readFileSync, statSync } from "node:fs"
import { pathToFileURL, fileURLToPath } from "node:url"
import { setTimeout as wait } from "node:timers/promises"
import { ROOT, VERSION, windows } from "./config.ts"
import { ProcessConnection, settingsMap, isMap } from "./rpc.ts"
import { requiredText, type Args } from "./schema.ts"
import type { ProjectFiles } from "./files.ts"

const languages: Record<string, string> = {
  ts: "typescript",
  tsx: "typescriptreact",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascriptreact",
  mjs: "javascript",
  cjs: "javascript",
}
const builtin: Args = {
  command: process.execPath,
  args: [join(ROOT, "node_modules", "typescript-language-server", "lib", "cli.mjs"), "--stdio"],
  initializationOptions: {
    tsserver: { path: join(ROOT, "node_modules", "typescript", "lib", "tsserver.js") },
    disableAutomaticTypingAcquisition: true,
  },
}
const methods: Record<string, string> = {
  hover: "textDocument/hover",
  goToDefinition: "textDocument/definition",
  findReferences: "textDocument/references",
  goToImplementation: "textDocument/implementation",
  documentSymbol: "textDocument/documentSymbol",
  workspaceSymbol: "workspace/symbol",
  prepareCallHierarchy: "textDocument/prepareCallHierarchy",
  incomingCalls: "callHierarchy/incomingCalls",
  outgoingCalls: "callHierarchy/outgoingCalls",
}

export class Languages {
  private specs: Args
  private clients = new Map<string, Promise<Client>>()
  constructor(settings: Args = {}) {
    this.specs = settings
  }
  async run(a: Args, files: ProjectFiles, signal: AbortSignal) {
    const file = files.path(requiredText(a, "filePath"))
    const ext = extname(file).toLowerCase().slice(1)
    const lang = languages[ext] ?? ext
    const key = [ext, "." + ext, lang].find((k) => Object.hasOwn(this.specs, k))
    if (!key && !Object.hasOwn(languages, ext)) throw Error("需要为该文件类型配置 languageServers")
    const spec = key ? settingsMap(this.specs[key], "语言服务") : builtin
    const group = files.root + "\n" + (key ?? "built-in")
    let pending = this.clients.get(group)
    if (!pending) {
      pending = Client.create(files.root, spec, signal)
      this.clients.set(group, pending)
    }
    let client: Client
    try {
      client = await pending
    } catch (e) {
      this.clients.delete(group)
      throw e
    }
    return client.run(a, file, String(spec.languageId ?? lang), signal)
  }
  async close() {
    await Promise.allSettled([...this.clients.values()].map(async (p) => (await p).close()))
    this.clients.clear()
  }
}
// 同一 Windows 路径的盘符大小写和冒号编码可能不同。按本机文件路径匹配诊断。
function uriKey(uri: string) {
  try {
    const path = fileURLToPath(uri)
    return windows ? path.toLowerCase() : path
  } catch {
    return uri
  }
}
class Client {
  private rpc: ProcessConnection
  private docs = new Map<string, { uri: string; version: number; text: string }>()
  private diagnostics = new Map<string, { time: number; data: unknown[] }>()
  private pull = false
  private constructor(root: string, spec: Args) {
    this.rpc = new ProcessConnection(spec, root, true, (m, params) => {
      if (
        m !== "textDocument/publishDiagnostics" ||
        !Array.isArray(params.diagnostics) ||
        typeof params.uri !== "string"
      )
        return
      const key = uriKey(params.uri)
      const doc = this.docs.get(key)
      if (doc && (params.version == null || params.version === doc.version))
        this.diagnostics.set(key, { data: params.diagnostics, time: Date.now() })
    })
  }
  static async create(root: string, spec: Args, signal: AbortSignal) {
    const client = new Client(root, spec)
    const uri = pathToFileURL(root).href
    try {
      const init = settingsMap(
        await client.rpc.request(
          "initialize",
          {
            processId: process.pid,
            rootUri: uri,
            workspaceFolders: [{ uri, name: basename(root) }],
            clientInfo: { name: "ZScode", version: VERSION },
            initializationOptions: spec.initializationOptions,
            capabilities: {
              workspace: { workspaceFolders: true },
              textDocument: {
                synchronization: { didSave: false },
                hover: { contentFormat: ["plaintext", "markdown"] },
                documentSymbol: { hierarchicalDocumentSymbolSupport: true },
                publishDiagnostics: { versionSupport: true },
              },
            },
          },
          signal
        ),
        "语言服务响应"
      )
      client.pull = !!(isMap(init.capabilities) && init.capabilities.diagnosticProvider)
      await client.rpc.notify("initialized", {})
      return client
    } catch (e) {
      await client.rpc.close()
      throw e
    }
  }
  async run(a: Args, file: string, languageId: string, signal: AbortSignal) {
    const stat = statSync(file)
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024)
      throw Error("语言服务仅支持 4 MiB 内的普通文本文件")
    const text = readFileSync(file, "utf8")
    if (text.includes("\0")) throw Error("二进制文件不可用于语言服务")
    const uri = pathToFileURL(file).href,
      key = uriKey(uri),
      previous = this.docs.get(key)
    if (!previous || previous.text !== text) {
      this.diagnostics.delete(key)
      const doc = { uri, text, version: (previous?.version ?? 0) + 1 }
      this.docs.set(key, doc)
      if (previous)
        await this.rpc.notify("textDocument/didChange", {
          textDocument: { uri, version: doc.version },
          contentChanges: [{ text }],
        })
      else await this.rpc.notify("textDocument/didOpen", { textDocument: { languageId, ...doc } })
    }
    const operation = requiredText(a, "operation")
    const line = Number(a.line ?? 1) - 1,
      character = Number(a.character ?? 1) - 1
    const row = text.split(/\r?\n/)[line]
    if (row === undefined || character > row.length)
      throw Error("语言服务行列超出文件范围，行列从 1 开始")
    const textDocument = { uri },
      position = { line, character }
    if (operation === "diagnostics") {
      if (this.pull) return this.rpc.request("textDocument/diagnostic", { textDocument }, signal)
      const until = Date.now() + 12000
      while (Date.now() < until) {
        const info = this.diagnostics.get(key)
        if (info && Date.now() - info.time >= 350) return { uri, items: info.data }
        await wait(90, undefined, { signal })
      }
      throw Error("没有收到诊断通知，无法确认是否存在问题")
    }
    const method = methods[operation]!
    if (operation === "documentSymbol") return this.rpc.request(method, { textDocument }, signal)
    if (operation === "workspaceSymbol")
      return this.rpc.request(method, { query: a.query ?? "" }, signal)
    if (operation === "incomingCalls" || operation === "outgoingCalls") {
      const items = await this.rpc.request(
        "textDocument/prepareCallHierarchy",
        { textDocument, position },
        signal
      )
      if (!Array.isArray(items) || !items.length) return []
      return this.rpc.request(method, { item: items[0] }, signal)
    }
    return this.rpc.request(
      method,
      {
        textDocument,
        position,
        ...(operation === "findReferences" ? { context: { includeDeclaration: true } } : {}),
      },
      signal
    )
  }
  async close() {
    try {
      for (const { uri } of this.docs.values())
        await this.rpc.notify("textDocument/didClose", { textDocument: { uri } })
      await this.rpc.request("shutdown", {}, AbortSignal.timeout(1500))
      await this.rpc.notify("exit", {})
    } catch {
    } finally {
      await this.rpc.close()
    }
  }
}
