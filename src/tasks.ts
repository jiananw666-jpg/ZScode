import { randomUUID } from "node:crypto"
import { readJSON } from "./config.ts"
import { alive, changeJSON } from "./state.ts"
import { repairPairs } from "./history.ts"
import type { ChatMessage } from "./api.ts"

export interface Worker {
  id: string
  name: string
  kind: "command" | "assistant" | "monitor"
  role: string
  root: string
  status: "busy" | "done" | "stopped" | "error"
  controller: AbortController
  output: string
  messages: ChatMessage[]
  summary?: import("./history.ts").ContextSummary
  model?: string
  description?: string
  workspace?: string
  readOnly?: boolean
  tools?: string[]
  memoryKey?: string
  parent?: { id: string; through: number }
  background?: boolean
  inbox?: string[]
  attempt?: string
  effort?: string
  done?: Promise<string>
}
type Snapshot = Omit<Worker, "controller" | "done"> & { pid: number }
export class Tasks {
  private path?: string
  constructor(path?: string, root?: string) {
    this.path = path
    if (!path) return
    for (const s of readJSON<Snapshot[]>(path, [])) {
      if (s.root !== root || !Array.isArray(s.messages) || !s.id || !s.name) continue
      if (s.status === "busy" && alive(s.pid)) continue
      if (s.status === "busy") {
        s.output = "上次执行中断，未自动重跑"
        s.status = "stopped"
        s.inbox = []
      }
      this.records.set(s.id, {
        ...s,
        messages: repairPairs(s.messages),
        controller: new AbortController(),
      })
    }
  }
  save(rec: Worker, opening?: { previous?: string }) {
    if (!this.path) return
    const { controller, done, ...snapshot } = rec
    changeJSON<Snapshot[]>(this.path, [], (data) => {
      const i = data.findIndex((t) => t.id === rec.id),
        old = data[i]
      if (old?.status === "busy" && alive(old.pid) && (opening || old.attempt !== rec.attempt))
        throw Error("另一个终端正在执行该任务")
      if (old && old.attempt !== (opening ? opening.previous : rec.attempt))
        throw Error("子助手已由其他终端更新，请重新恢复会话后继续")
      if (data.some((t) => t.name === rec.name && t.id !== rec.id))
        throw Error("其他终端已使用该名称，请换一个名称")
      const entry = { ...snapshot, pid: process.pid }
      if (i < 0) data.push(entry)
      else data[i] = entry
    })
  }
  private records = new Map<string, Worker>()
  get(id: string) {
    const rec = this.records.get(id) ?? [...this.records.values()].find((t) => t.name === id)
    if (!rec) throw Error("没有找到当前会话中的任务 " + id)
    return rec
  }
  list(query = "", channel = "", cursor = "") {
    const items = [...this.records.values()].filter(
      (t) =>
        (!channel || channel === t.kind || channel === t.name || channel === t.role) &&
        (!query ||
          [t.name, t.role, t.description, t.output, t.id]
            .join(" ")
            .toLowerCase()
            .includes(query.toLowerCase()))
    )
    const offset = cursor ? items.findIndex((t) => t.id === cursor) + 1 : 0
    if (cursor && !offset) throw Error("未找到分页游标")
    return items
      .slice(offset)
      .map(({ id, name, role, status, output, kind, description, workspace, model }) => ({
        description,
        workspace,
        model,
        id,
        name,
        kind,
        role,
        status,
        output: output.slice(-4000),
      }))
  }
  create(kind: Worker["kind"], root: string, role: string, alias?: string) {
    if ([...this.records.values()].filter((t) => t.status === "busy").length >= 5)
      throw Error("当前会话同时最多运行五个任务")
    const id = randomUUID().slice(0, 12)
    const name = alias?.trim() || kind + "-" + id.slice(0, 5)
    if (
      name.length > 72 ||
      /[\x00-\x1f\x7f]/.test(name) ||
      this.records.has(name) ||
      [...this.records.values()].some((t) => t.name === name)
    )
      throw Error("名称已存在或过长")
    const rec: Worker = {
      id,
      name,
      kind,
      role,
      root,
      status: "busy",
      controller: new AbortController(),
      output: "",
      messages: [],
    }
    this.records.set(id, rec)
    return rec
  }
  start(rec: Worker, run: (signal: AbortSignal) => Promise<string>) {
    if (
      [...this.records.values()].filter((t) => t.id !== rec.id && t.status === "busy").length >= 5
    )
      throw Error("当前会话同时最多运行五个任务")
    rec.controller = new AbortController()
    const previous = rec.attempt
    rec.attempt = randomUUID()
    rec.status = "busy"
    rec.output = ""
    const signal = rec.controller.signal
    try {
      this.save(rec, { previous })
    } catch (e) {
      rec.status = "error"
      rec.attempt = previous
      throw e
    }
    rec.done = Promise.resolve()
      .then(() => run(signal))
      .then((text) => {
        signal.throwIfAborted()
        rec.status = "done"
        rec.output = text
        return text
      })
      .catch((ex: unknown) => {
        rec.inbox = []
        rec.status = signal.aborted ? "stopped" : "error"
        rec.output = signal.aborted ? "已停止" : ex instanceof Error ? ex.message : String(ex)
        throw Error(rec.output)
      })
      .finally(() => this.save(rec))
    // 后台任务的异常保留在状态和 done 中，交由查询方或取消方处理。
    rec.done.catch(() => {})
    return rec.done
  }
  async stop(id: string) {
    const rec = this.get(id)
    if (rec.status !== "busy") throw Error("该任务已经结束")
    rec.controller.abort()
    await rec.done?.catch(() => {})
    return { id: rec.id, status: rec.status }
  }
  async close() {
    const active = [...this.records.values()].filter((t) => t.status === "busy")
    for (const rec of active) rec.controller.abort()
    await Promise.allSettled(active.map((t) => t.done))
  }
}
