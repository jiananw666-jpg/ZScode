import { randomUUID } from "node:crypto"
import type { ChatMessage } from "./api.ts"

export interface Worker {
  id: string
  name: string
  kind: "command" | "assistant"
  role: string
  root: string
  status: "busy" | "done" | "stopped" | "error"
  controller: AbortController
  output: string
  messages: ChatMessage[]
  done?: Promise<string>
}
export class Tasks {
  private records = new Map<string, Worker>()
  get(id: string) {
    const rec = this.records.get(id) ?? [...this.records.values()].find((t) => t.name === id)
    if (!rec) throw Error("没有找到当前会话中的任务 " + id)
    return rec
  }
  list() {
    return [...this.records.values()].map(({ id, name, role, status, output, kind }) => ({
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
    rec.controller = new AbortController()
    rec.status = "busy"
    rec.output = ""
    const signal = rec.controller.signal
    rec.done = Promise.resolve()
      .then(() => run(signal))
      .then((text) => {
        signal.throwIfAborted()
        rec.status = "done"
        rec.output = text
        return text
      })
      .catch((ex: unknown) => {
        rec.status = signal.aborted ? "stopped" : "error"
        rec.output = signal.aborted ? "已停止" : ex instanceof Error ? ex.message : String(ex)
        throw Error(rec.output)
      })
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
