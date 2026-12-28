import { readJSON } from "./config.ts"
import { changeJSON } from "./state.ts"
import { requiredText, type Args } from "./schema.ts"

type Status = "pending" | "in_progress" | "completed"
interface Item {
  id: string
  subject: string
  description: string
  activeForm?: string
  owner?: string
  metadata: Args
  status: Status
  blockedBy: string[]
}
interface Todo {
  content: string
  activeForm: string
  status: Status
}
interface Data {
  next: number
  tasks: Item[]
  todos: Todo[]
}

function lookup(data: Data, id: string) {
  const item = data.tasks.find((t) => t.id === id)
  if (!item) throw Error("没有工作项 " + id)
  return item
}
function view(data: Data, item: Item) {
  const blocks = data.tasks.filter((t) => t.blockedBy.includes(item.id)).map((t) => t.id)
  return { ...item, blocks }
}
function validateGraph(data: Data) {
  const visiting = new Set<string>(),
    visited = new Set<string>()
  const items = new Map(data.tasks.map((t) => [t.id, t]))
  function visit(item: Item) {
    if (visited.has(item.id)) return
    if (visiting.has(item.id)) throw Error("任务依赖形成了环")
    visiting.add(item.id)
    for (const id of item.blockedBy) {
      const dep = items.get(id)
      if (!dep) throw Error("没有工作项 " + id)
      visit(dep)
      if (item.status !== "pending" && dep.status !== "completed")
        throw Error("前置任务 " + id + " 尚未完成，无法开始或完成 " + item.id)
    }
    visiting.delete(item.id)
    visited.add(item.id)
  }
  for (const item of data.tasks) visit(item)
}

export class Board {
  private path?: string
  private state: Data = { next: 1, tasks: [], todos: [] }
  constructor(path?: string) {
    this.path = path
  }
  private read() {
    return this.path ? readJSON(this.path, this.state) : structuredClone(this.state)
  }
  private update(fn: (data: Data) => void) {
    if (this.path) return changeJSON(this.path, structuredClone(this.state), fn)
    const data = structuredClone(this.state)
    fn(data)
    this.state = data
    return structuredClone(data)
  }
  list() {
    const data = this.read()
    return { tasks: data.tasks.map((t) => view(data, t)), todos: data.todos }
  }
  run(name: string, a: Args) {
    if (name === "TaskList") return this.list()
    if (name === "TaskGet") {
      const data = this.read()
      return view(data, lookup(data, requiredText(a, "taskId")))
    }
    if (name === "TodoWrite") {
      const todos = (a.todos as Args[]).map((t) => {
        const status = t.status
        if (status !== "pending" && status !== "in_progress" && status !== "completed")
          throw Error("待办状态应为 pending、in_progress 或 completed")
        return {
          content: requiredText(t, "content"),
          activeForm: requiredText(t, "activeForm"),
          status,
        } satisfies Todo
      })
      if (todos.filter((t) => t.status === "in_progress").length > 1)
        throw Error("简明待办同时只能进行一项，多人并行请使用 TaskCreate")
      return {
        todos: this.update((data) => {
          data.todos = todos
        }).todos,
      }
    }
    let id = ""
    const data = this.update((data) => {
      if (name === "TaskCreate") {
        if (data.tasks.length >= 1000) throw Error("任务超过 1000 项，请先整理")
        id = String(data.next++)
        data.tasks.push({
          id,
          subject: requiredText(a, "subject"),
          description: requiredText(a, "description"),
          status: "pending",
          blockedBy: [],
          metadata: {},
        })
      } else id = requiredText(a, "taskId")
      const item = lookup(data, id)
      if (a.status === "deleted") {
        data.tasks = data.tasks.filter((t) => t.id !== id)
        for (const t of data.tasks) t.blockedBy = t.blockedBy.filter((n) => n !== id)
        return
      }
      if (a.subject !== undefined) item.subject = requiredText(a, "subject")
      if (a.description !== undefined) item.description = requiredText(a, "description")
      if (typeof a.activeForm === "string") item.activeForm = a.activeForm
      if (typeof a.owner === "string") item.owner = a.owner
      if (a.status) item.status = a.status as Status
      for (const [k, v] of Object.entries((a.metadata ?? {}) as Args)) {
        if (["__proto__", "prototype", "constructor"].includes(k)) throw Error("不支持的属性名")
        if (v === null) delete item.metadata[k]
        else item.metadata[k] = v
      }
      for (const target of (a.addBlocks ?? []) as string[]) {
        const t = lookup(data, target)
        if (!t.blockedBy.includes(id)) t.blockedBy.push(id)
      }
      item.blockedBy = [...new Set([...item.blockedBy, ...((a.addBlockedBy ?? []) as string[])])]
      validateGraph(data)
    })
    return a.status === "deleted" ? { deleted: id } : view(data, lookup(data, id))
  }
}
