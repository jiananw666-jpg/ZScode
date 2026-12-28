import { randomUUID, createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs"
import { join } from "node:path"
import { atomicWrite, readJSON } from "./config.ts"
import { mergeMeters, type Meter } from "./usage.ts"
import { alive, locked, fingerprint } from "./state.ts"
import type { ChatMessage } from "./api.ts"

export interface TurnSpan {
  id: string
  start: number
  count: number
  owner: number
  status: "running" | "completed" | "interrupted"
  input: number
  output: number
}
export interface TurnState {
  pending?: Meter[]
  previous?: Meter[]
  id: string
  start: number
  input: number
  output: number
}
export interface ContextSummary {
  through: number
  text: string
  prefix: string
}
export interface RecordData {
  meters?: Meter[]
  turns?: TurnSpan[]
  summary?: ContextSummary
  parent?: { id: string; through: number }
  id: string
  created: string
  updated: string
  root: string
  title: string
  messages: ChatMessage[]
  input: number
  output: number
}
export function beginTurn(record: RecordData): TurnState {
  return {
    id: randomUUID(),
    start: record.messages.length,
    input: record.input,
    output: record.output,
    previous: record.meters,
  }
}
// 缺结果的工具可能已产生副作用，不自动重试。补齐配对后再交给模型判断。
export function repairPairs(messages: ChatMessage[]) {
  const out: ChatMessage[] = []
  const pending = new Set<string>()
  function seal() {
    for (const id of pending)
      out.push({
        role: "tool",
        tool_call_id: id,
        content: JSON.stringify({
          interrupted: true,
          note: "操作已中断，结果未知。先核对实际状态，禁止直接重放。",
        }),
      })
    pending.clear()
  }
  for (const m of messages) {
    if (m.role === "tool") {
      if (m.tool_call_id && pending.delete(m.tool_call_id)) out.push(m)
      continue
    }
    seal()
    out.push(m)
    if (m.role === "assistant") for (const call of m.tool_calls ?? []) pending.add(call.id)
  }
  seal()
  return out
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
  // 后台任务可在主请求结束后返回。只合并本次新增用量，不回写旧的会话正文。
  addUsage(record: RecordData, reading: Meter) {
    if (!this.enabled || !record.messages.length) return
    if (!valid(record.id) || record.root !== this.root) throw Error("会话标识错误")
    const path = join(this.folder, record.id + ".json")
    locked(path, () => {
      const current = readJSON<RecordData | null>(path, null)
      if (!current) return
      if (current.id !== record.id || current.root !== this.root) throw Error("无法保存到其他项目")
      current.input += reading.input
      current.output += reading.output
      current.meters = mergeMeters(current.meters, [reading])
      this.save(current)
      record.input = current.input
      record.output = current.output
      record.meters = current.meters
    })
  }
  // 仅替换本轮的连续片段。并发恢复同一 ID 的进程各有独立的轮次标识。
  persistTurn(record: RecordData, turn: TurnState, status: TurnSpan["status"]) {
    if (!this.enabled) return
    if (!valid(record.id) || record.root !== this.root) throw Error("会话标识错误")
    const path = join(this.folder, record.id + ".json")
    locked(path, () => {
      const current = readJSON<RecordData | null>(path, null) ?? {
        ...record,
        input: turn.input,
        output: turn.output,
        meters: turn.previous,
        messages: record.messages.slice(0, turn.start),
        turns: record.turns?.map((x) => ({ ...x })) ?? [],
      }
      if (
        current.id !== record.id ||
        current.root !== this.root ||
        !Array.isArray(current.messages)
      )
        throw Error("无法保存到其他项目")
      const spans = (current.turns ??= [])
      let span = spans.find((t) => t.id === turn.id)
      if (!span) {
        span = {
          id: turn.id,
          start: current.messages.length,
          count: 0,
          owner: process.pid,
          status,
          input: 0,
          output: 0,
        }
        spans.push(span)
      }
      const next = record.messages.slice(turn.start)
      const delta = next.length - span.count
      if (!next.length || span.start + span.count > current.messages.length)
        throw Error("会话轮次不一致")
      current.messages.splice(span.start, span.count, ...next)
      for (const s of spans) if (s.start > span.start) s.start += delta
      const input = record.input - turn.input,
        output = record.output - turn.output
      current.input += input - span.input
      current.output += output - span.output
      if (turn.pending?.length) current.meters = mergeMeters(current.meters, turn.pending)
      Object.assign(span, { input, output, status, count: next.length })
      const summary = record.summary
      if (
        summary &&
        summary.prefix === fingerprint(JSON.stringify(current.messages.slice(0, summary.through)))
      )
        current.summary = summary
      else if (current.summary && span.start < current.summary.through) delete current.summary
      this.save(current)
      turn.pending = []
      if (status !== "running") Object.assign(record, this.recover(current))
    })
  }
  private recover(obj: RecordData) {
    // 活跃的其他进程未完成本轮时不把不完整内容发给模型。
    const turns = obj.turns ?? []
    if (!turns.length) return obj
    const out = obj.messages.slice(0, turns[0]!.start)
    const kept: TurnSpan[] = []
    for (const t of turns) {
      if (t.status === "running" && alive(t.owner)) continue
      const part = repairPairs(obj.messages.slice(t.start, t.start + t.count))
      kept.push({
        ...t,
        start: out.length,
        count: part.length,
        status: t.status === "running" ? "interrupted" : t.status,
      })
      out.push(...part)
    }
    return { ...obj, messages: out, turns: kept }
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
    return this.recover(obj)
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
      if (
        d.isMeta ||
        d.isSidechain ||
        d.cwd !== this.root ||
        !["user", "assistant"].includes(d.type)
      )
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
