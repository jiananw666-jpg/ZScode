import { randomUUID, createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs"
import { join } from "node:path"
import { atomicWrite, readJSON } from "./config.ts"
import type { ChatMessage } from "./api.ts"

export interface RecordData {
  id: string
  created: string
  updated: string
  root: string
  title: string
  messages: ChatMessage[]
  input: number
  output: number
}
function valid(id: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
}
export class History {
  readonly folder: string
  readonly root: string
  private old: string
  private enabled: boolean
  constructor(dir: string, root: string, enabled = true) {
    this.root = realpathSync.native(root)
    this.folder = join(
      dir,
      "conversations",
      createHash("sha256").update(this.root).digest("hex").slice(0, 20)
    )
    this.old = join(dir, "projects")
    this.enabled = enabled
  }
  fresh(): RecordData {
    const now = new Date().toISOString()
    return {
      id: randomUUID(),
      created: now,
      updated: now,
      root: this.root,
      title: "",
      messages: [],
      input: 0,
      output: 0,
    }
  }
  save(record: RecordData) {
    if (!this.enabled || !record.messages.length) return
    if (!valid(record.id) || record.root !== this.root) throw Error("会话标识错误")
    mkdirSync(this.folder, { recursive: true, mode: 0o700 })
    record.updated = new Date().toISOString()
    record.title ||=
      record.messages
        .find((m) => m.role === "user")
        ?.content?.slice(0, 66)
        .replace(/\s+/g, " ") ?? "对话"
    atomicWrite(join(this.folder, record.id + ".json"), JSON.stringify(record) + "\n")
  }
  list() {
    if (!existsSync(this.folder)) return []
    const entries = readdirSync(this.folder)
      .filter((n) => n.endsWith(".json") && valid(n.slice(0, -5)))
      .map((n) => ({ id: n.slice(0, -5), date: statSync(join(this.folder, n)).mtimeMs }))
      .sort((a, b) => b.date - a.date)
    return entries.slice(0, 24).map(({ id }) => {
      const h = readJSON<RecordData | null>(join(this.folder, id + ".json"), null)
      return { id, title: h?.title, updated: h?.updated }
    })
  }
  load(id: string | true) {
    const key = id === true ? this.list()[0]?.id : id
    if (!key || !valid(key)) throw Error("当前目录没有对应的会话")
    const obj = readJSON<RecordData | null>(join(this.folder, key + ".json"), null)
    if (!obj) return this.legacy(key)
    if (
      obj.root !== this.root ||
      obj.id !== key ||
      !Array.isArray(obj.messages) ||
      obj.messages.some((m) => !["tool", "assistant", "user"].includes(m.role))
    )
      throw Error("无法安全恢复此会话")
    return obj
  }
  // 只按明确的编号读旧版恣肆的文本对话，工具、系统指令和环境均不重放。
  private legacy(id: string) {
    const entry =
      existsSync(this.old) &&
      readdirSync(this.old, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.isSymbolicLink())
        .map((d) => join(this.old, d.name, id + ".jsonl"))
        .find((p) => existsSync(p))
    if (!entry || statSync(entry).size > 50 * 1024 * 1024) throw Error("没有匹配的本地会话")
    const rec = this.fresh()
    for (const line of readFileSync(entry, "utf8").split(/\r?\n/)) {
      if (!line) continue
      let d
      try {
        d = JSON.parse(line)
      } catch {
        continue
      }
      if (d.isMeta || d.isSidechain || d.cwd !== this.root || !["user", "assistant"].includes(d.type))
        continue
      const content = d.message?.content
      const text =
        typeof content === "string"
          ? content
          : Array.isArray(content)
            ? content
                .filter((c) => c.type === "text")
                .map((c) => c.text)
                .join("\n")
            : ""
      if (text?.trim()) rec.messages.push({ role: d.type, content: text })
    }
    if (!rec.messages.length) throw Error("没有匹配当前项目的历史文本")
    return rec
  }
}
