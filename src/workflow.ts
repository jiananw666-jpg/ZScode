import { randomUUID } from "node:crypto"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { readJSON } from "./config.ts"
import { evaluateScript, type AgentJob } from "./script.ts"
import { alive, changeJSON, fingerprint } from "./state.ts"
import { requiredText, type Args } from "./schema.ts"
import type { ProjectFiles } from "./files.ts"

interface Step {
  id: string
  tool: string
  args: Args
  dependsOn: string[]
  concurrent: boolean
}
interface Run {
  id: string
  title: string
  root: string
  params: Args
  script?: string
  profiles?: Record<string, string>
  final?: unknown
  steps: Step[]
  completed: Record<string, unknown>
  owner?: string
  pid?: number
  active: string[]
  lastError?: string
  serial?: number
}
interface Runtime {
  files: ProjectFiles
  signal: AbortSignal
  validate: (name: string, v: unknown) => Args
  invoke: (name: string, args: Args, readOnly: boolean) => Promise<unknown>
  event: (e: Args) => void
}
const concurrentTools = new Set([
  "Read",
  "Glob",
  "Grep",
  "TaskGet",
  "TaskList",
  "Skill",
  "ListAgents",
  "Agent",
  "ToolSearch",
])
const forbidden = new Set([
  "Workflow",
  "EnterWorktree",
  "ExitWorktree",
  "EnterPlanMode",
  "ExitPlanMode",
  "Monitor",
  "TaskStop",
  "ScheduleWakeup",
  "CronCreate",
  "CronDelete",
  "SendMessage",
])
function object(value: unknown): value is Args {
  return !!value && typeof value === "object" && !Array.isArray(value)
}
function validId(id: string) {
  return /^[a-zA-Z0-9_-]{1,60}$/.test(id) && !Object.hasOwn(Object.prototype, id)
}
// 对于能写入项目的串行子助手，异常退出时必须先人工核对。不能把它当成只读的并行助手重放。
function repeatable(step?: Step) {
  return !!step && concurrentTools.has(step.tool) && (step.tool !== "Agent" || step.concurrent)
}
// JSON 任务图只解析入参和已完成步骤中的自有属性。脚本使用独立解释器。
function expand(value: unknown, run: Run, depth = 0): unknown {
  if (depth > 32) throw Error("工作流输入嵌套过深")
  if (typeof value === "string") {
    const result = /^\{\{([a-zA-Z0-9_.-]+)\}\}$/.exec(value)
    function reference(path: string) {
      const [name, ...parts] = path.split(".")
      if (name !== "args" && (!name || !validId(name) || !Object.hasOwn(run.completed, name)))
        throw Error("工作流引用还没有结果 " + path)
      let target = name === "args" ? run.params : run.completed[name!]
      for (const key of parts) {
        if (target === null || typeof target !== "object" || !Object.hasOwn(target, key))
          throw Error("无法读取工作流引用 " + path)
        target = (target as Args)[key]
      }
      if (target === undefined) throw Error("工作流引用还没有结果 " + path)
      return target
    }
    return result
      ? reference(result[1]!)
      : value.replace(/\{\{([a-zA-Z0-9_.-]+)\}\}/g, (_, path: string) => {
          const v = reference(path)
          return typeof v === "string" ? v : JSON.stringify(v)
        })
  }
  if (Array.isArray(value)) return value.map((v) => expand(v, run, depth + 1))
  if (object(value))
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expand(v, run, depth + 1)]))
  return value
}
function plan(input: Args, rt: Runtime): { steps: Step[]; script?: string } {
  let raw = input.steps
  if (input.scriptPath !== undefined || input.script !== undefined) {
    let script = String(input.script ?? "")
    if (input.scriptPath !== undefined) {
      const file = rt.files.path(requiredText(input, "scriptPath"))
      const stat = statSync(file)
      if (!stat.isFile() || stat.size > 256 * 1024) throw Error("工作流脚本超过 256 KiB")
      script = readFileSync(file, "utf8")
    }
    script = script.replace(/^\uFEFF/, "").trim()
    if (!script || Buffer.byteLength(script) > 256 * 1024) throw Error("工作流脚本为空或过长")
    if (!/^[\[{]/.test(script)) return { script, steps: [] }
    try {
      raw = JSON.parse(script)
    } catch {
      throw Error("工作流 JSON 任务图语法无效")
    }
    if (object(raw)) raw = raw.steps
  }
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 60)
    throw Error("工作流需要 1 至 60 步")
  const steps: Step[] = []
  for (const [index, step] of raw.entries()) {
    if (!object(step)) throw Error("步骤格式无效")
    const id = String(step.id ?? index + 1),
      tool = requiredText(step, "tool")
    if (!validId(id) || id === "args" || steps.some((s) => s.id === id))
      throw Error("工作流步骤编号非法或重复")
    if (forbidden.has(tool)) throw Error("工作流不允许嵌套、后台任务或切换模式")
    const concurrent = step.parallel === true || Array.isArray(step.dependsOn)
    if (step.parallel === true && !concurrentTools.has(tool))
      throw Error("并行操作仅支持只读工具和只读子助手")
    const args = typeof step.args === "string" ? JSON.parse(step.args) : step.args
    if (!object(args) || args.run_in_background || args.isolation)
      throw Error("工作流参数必须为对象，不可启动后台任务或切换工作树")
    if (!JSON.stringify(args).includes("{{")) rt.validate(tool, args)
    const dependsOn = step.dependsOn ?? (step.parallel === true ? [] : steps.map((s) => s.id))
    if (!Array.isArray(dependsOn) || dependsOn.some((v) => typeof v !== "string" || !validId(v)))
      throw Error("依赖应为步骤编号列表")
    steps.push({ id, tool, args, dependsOn, concurrent: concurrent && concurrentTools.has(tool) })
  }
  const seen = new Set<string>()
  while (seen.size < steps.length) {
    const available = steps.filter((s) => !seen.has(s.id) && s.dependsOn.every((n) => seen.has(n)))
    if (!available.length) throw Error("任务图依赖成环或引用了不存在的步骤")
    for (const s of available) seen.add(s.id)
  }
  return { steps }
}
function checkStructured(v: unknown, spec: unknown, depth = 0) {
  if (!object(spec) || depth > 32) throw Error("子任务结构定义无效")
  const type = spec.type
  if (
    (type === "object" && !object(v)) ||
    (type === "array" && !Array.isArray(v)) ||
    (type === "integer" && !Number.isSafeInteger(v)) ||
    (["string", "number", "boolean"].includes(String(type)) && typeof v !== type)
  )
    throw Error("子任务结果不符合指定结构")
  if (Array.isArray(spec.enum) && !spec.enum.includes(v)) throw Error("子任务结果取值不符合结构")
  if (object(v)) {
    if (Array.isArray(spec.required) && spec.required.some((key) => !Object.hasOwn(v, key)))
      throw Error("子任务结果缺少必填字段")
    if (object(spec.properties))
      for (const [name, field] of Object.entries(spec.properties))
        if (Object.hasOwn(v, name)) checkStructured(v[name], field, depth + 1)
  }
  if (Array.isArray(v) && spec.items)
    for (const item of v) checkStructured(item, spec.items, depth + 1)
}
function resultForStorage(v: unknown) {
  if (v === undefined) return null
  if (object(v) && typeof v.image === "string") {
    const { image, ...info } = v
    return info
  }
  if (JSON.stringify(v).length > 512000) throw Error("步骤输出超过 512000 字符，请缩小查询范围")
  return v
}
export class Workflows {
  private dir?: string
  private cache = new Map<string, Run>()
  constructor(dir?: string) {
    this.dir = dir
  }
  private read(id: string) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw Error("工作流编号无效")
    return this.dir ? readJSON<Run | null>(join(this.dir, id + ".json"), null) : this.cache.get(id)
  }
  private update(run: Run, owner: string, opening = false) {
    const prior = this.cache.get(run.id)
    function save(old: Run) {
      if (opening && old.owner && old.pid && alive(old.pid)) throw Error("已有终端正在执行此工作流")
      if (opening && old.serial !== run.serial) throw Error("工作流刚被其他终端更新，请重新读取")
      if (!opening && old.owner !== owner) throw Error("当前终端已失去工作流所有权")
      run.serial = (run.serial ?? 0) + 1
      Object.assign(old, structuredClone(run), {
        owner: run.owner,
        pid: run.pid,
        lastError: run.lastError,
      })
    }
    if (this.dir)
      changeJSON(join(this.dir, run.id + ".json"), { ...run, owner: undefined } as Run, save)
    else {
      const old = prior ?? { ...run, owner: undefined }
      save(old)
      this.cache.set(run.id, old)
    }
  }
  list(root: string) {
    const ids = this.dir
      ? existsSync(this.dir)
        ? readdirSync(this.dir)
            .filter((n) => /^[a-f0-9-]{36}\.json$/.test(n))
            .map((n) => n.slice(0, -5))
        : []
      : [...this.cache.keys()]
    return ids.flatMap((id) => {
      const r = this.read(id)
      if (!r || r.root !== root) return []
      const running = r.pid && alive(r.pid)
      const finished = r.script
        ? Object.hasOwn(r, "final")
        : r.steps.every((s) => Object.hasOwn(r.completed, s.id))
      const completed = Object.keys(r.completed).length
      return [
        {
          id: r.id,
          title: r.title,
          completed,
          total: r.script ? undefined : r.steps.length,
          status: running
            ? "running"
            : r.lastError || r.active.length || !finished
              ? "interrupted"
              : "completed",
        },
      ]
    })
  }
  private async dynamic(run: Run, owner: string, rt: Runtime) {
    if (Object.hasOwn(run, "final")) return { runId: run.id, result: run.final, cached: true }
    const profiles = (run.profiles ??= {})
    const schedule = async (job: AgentJob) => {
      const { options } = job,
        id = "job-" + job.id,
        key = fingerprint(JSON.stringify([job.prompt, options]))
      if (profiles[id] && profiles[id] !== key) throw Error("工作流运行方式变化，原记录未重放")
      if (Object.hasOwn(run.completed, id)) return run.completed[id]
      if (typeof options.mode !== "undefined" && !["read", "edit"].includes(String(options.mode)))
        throw Error("子任务模式应为 read 或 edit")
      const structured =
        options.schema === undefined
          ? ""
          : "\n请只输出符合以下 JSON Schema 的 JSON，不要添加其他文字。\n" +
            JSON.stringify(options.schema)
      const args = rt.validate("Agent", {
        prompt: job.prompt + structured,
        description: String(options.label ?? id),
        subagent_type: String(options.subagent_type ?? options.type ?? "general-purpose"),
        ...(options.model ? { model: options.model } : {}),
        ...(options.effort ? { effort: options.effort } : {}),
      })
      profiles[id] = key
      const marker = options.mode === "edit" ? id : "read-" + id
      run.active.push(marker)
      this.update(run, owner)
      try {
        const reply = await rt.invoke("Agent", args, options.mode !== "edit")
        if (!object(reply) || typeof reply.reply !== "string") throw Error("子任务未返回文本")
        let value: unknown = reply.reply
        if (options.schema !== undefined) {
          value = JSON.parse(reply.reply.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""))
          checkStructured(value, options.schema)
        }
        run.completed[id] = resultForStorage(value)
        rt.event({ type: "workflow_step", runId: run.id, step: id, tool: "Agent", actor: reply.id })
        return value
      } finally {
        if (Object.hasOwn(run.completed, id) || options.mode !== "edit")
          run.active = run.active.filter((n) => n !== marker)
        this.update(run, owner)
      }
    }
    const result = await evaluateScript(
      run.script!,
      run.params,
      rt.signal,
      (type, text) => rt.event({ type: "workflow_" + type, runId: run.id, text }),
      schedule
    )
    run.final = resultForStorage(result)
    return { runId: run.id, result: run.final, completed: Object.keys(run.completed).length }
  }
  async run(a: Args, rt: Runtime) {
    if (
      [a.steps, a.script, a.scriptPath, a.resumeFromRunId].filter((v) => v !== undefined).length !==
      1
    )
      throw Error("请选择一个 steps、script、scriptPath 或 resumeFromRunId")
    const run: Run | null | undefined = a.resumeFromRunId
      ? structuredClone(this.read(requiredText(a, "resumeFromRunId")))
      : {
          id: randomUUID(),
          root: rt.files.root,
          title: String(a.title ?? a.name ?? a.description ?? "工作流"),
          params: (a.args ?? {}) as Args,
          ...plan(a, rt),
          completed: {},
          active: [],
        }
    if (!run || run.root !== rt.files.root) throw Error("本会话没有该工作流")
    if (
      run.active.some((id) =>
        run.script ? !id.startsWith("read-") : !repeatable(run.steps.find((s) => s.id === id))
      )
    )
      throw Error(
        "上次执行在可能发生写入的步骤中断，请核实实际结果，不自动重放 " + run.active.join(",")
      )
    const owner = randomUUID()
    run.owner = owner
    run.pid = process.pid
    run.active = []
    delete run.lastError
    this.update(run, owner, true)
    rt.event({ type: "workflow", runId: run.id, title: run.title, steps: run.steps.length })
    try {
      if (run.script) return await this.dynamic(run, owner, rt)
      while (true) {
        rt.signal.throwIfAborted()
        const ready = run.steps.filter(
          (s) =>
            !Object.hasOwn(run.completed, s.id) &&
            s.dependsOn.every((id) => Object.hasOwn(run.completed, id))
        )
        if (!ready.length) break
        const group = ready[0]!.concurrent
          ? ready.filter((s) => s.concurrent).slice(0, 4)
          : [ready[0]!]
        const work = group.map((s) => {
          const args = rt.validate(s.tool, expand(s.args, run))
          if (forbidden.has(s.tool) || args.run_in_background || args.isolation)
            throw Error("工作流步骤类型不受支持")
          return { s, args }
        })
        run.active = work.map((w) => w.s.id)
        this.update(run, owner)
        const results = await Promise.allSettled(
          work.map(async ({ s, args }) => {
            const v = await rt.invoke(s.tool, args, s.concurrent && s.tool === "Agent")
            run.completed[s.id] = resultForStorage(v)
            run.active = run.active.filter((n) => n !== s.id)
            this.update(run, owner)
            rt.event({ type: "workflow_step", runId: run.id, step: s.id, tool: s.tool })
          })
        )
        const failed = results.findIndex((t) => t.status === "rejected")
        if (failed >= 0) {
          const step = group[failed]!
          const reason = (results[failed] as PromiseRejectedResult).reason
          run.active = run.active.filter((id) => !repeatable(run.steps.find((s) => s.id === id)))
          throw Error(
            "工作流第 " +
              (run.steps.indexOf(step) + 1) +
              " 步失败，已完成步骤将保留。" +
              (reason instanceof Error ? reason.message : String(reason))
          )
        }
      }
      return run.steps.map((s) => ({
        id: s.id,
        runId: run.id,
        tool: s.tool,
        result: run.completed[s.id],
      }))
    } catch (error) {
      run.lastError = String(error)
      throw Error(run.lastError + " · 运行编号 " + run.id)
    } finally {
      run.owner = undefined
      run.pid = undefined
      this.update(run, owner)
    }
  }
}
