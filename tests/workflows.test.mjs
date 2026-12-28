import test from "node:test"
import assert from "node:assert/strict"
import { writeFileSync, readFileSync, existsSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as wait } from "node:timers/promises"
import { Engine } from "../src/engine.ts"
import { fresh, reply, call, localConfig } from "./helpers.mjs"
function setup(t, complete, options = {}, f = fresh()) {
  const cfg = localConfig(f.dir, undefined, "bypassPermissions"),
    events = []
  const app = new Engine(cfg, f.project, {
    interactive: true,
    complete,
    events: { event: (e) => events.push(e) },
    ...options,
  })
  t.after(() => app.close())
  return { f, app, events }
}

test("脚本工作流动态发现项目项，控制并发、传递结构化数据、保留顺序和结果", async (t) => {
  let calls = 0,
    busy = 0,
    peak = 0
  const { app, events, f } = setup(t, async ({ messages, tools }) => {
    ++calls
    assert.ok(
      !tools.some((d) => ["PowerShell", "Write", "Workflow", "Agent"].includes(d.function.name))
    )
    const question = messages.at(-1).content
    if (question.includes("发现")) return reply(JSON.stringify({ entries: [1, 2, 3, 4, 5, 6, 7] }))
    busy++
    peak = Math.max(peak, busy)
    await wait((8 - Number(question)) * 10)
    busy--
    return reply("value-" + question)
  })
  const script = [
    'export const meta={name:"collect",description:"流程样例"}',
    'phase("收集")',
    'const {entries}=await agent("发现"+args.file,{schema:{type:"object",required:["entries"],properties:{entries:{type:"array",items:{type:"integer"}}}}})',
    'phase("执行")',
    'const values=await pipeline(entries,item=>agent(String(item),{label:"检查 "+item}),v=>v.toUpperCase())',
    'log("完成",values.length)',
    "return {values, count:values.length}",
  ].join("\n")
  writeFileSync(join(f.project, "review.js"), script)
  const output = await app.call("Workflow", { scriptPath: "review.js", args: { file: "example" } })
  assert.equal(output.completed, 8)
  assert.equal(peak, 4)
  assert.deepEqual(
    output.result.values,
    [1, 2, 3, 4, 5, 6, 7].map((n) => "VALUE-" + n)
  )
  assert.equal(events.filter((e) => e.type === "workflow_phase").length, 2)
  assert.ok(events.some((e) => e.type === "workflow_log" && e.text === "完成 7"))
  const again = await app.call("Workflow", { resumeFromRunId: output.runId })
  assert.ok(again.cached)
  assert.equal(calls, 8)
  assert.equal(app.workflows.list(app.root)[0].status, "completed")
})
test("脚本工作流失败后重启，复用已完成的助手结果，保持上下文隔离", async (t) => {
  let allow = false
  const prompts = []
  const complete = async ({ messages }) => {
    const prompt = messages.at(-1).content
    prompts.push(prompt)
    if (prompt === "b" && !allow) throw Error("agent disconnected")
    return reply(prompt.toUpperCase())
  }
  const { app, f, events } = setup(t, complete)
  await app.turn("start")
  const script =
    'const values=await parallel([()=>agent("a"),()=>agent("b")]);return values.join(",")'
  await assert.rejects(app.call("Workflow", { script }), /agent disconnected/)
  const runId = events.find((e) => e.type === "workflow").runId
  const next = setup(t, complete, {}, f).app
  await next.reset(app.record.id)
  allow = true
  const result = await next.call("Workflow", { resumeFromRunId: runId })
  assert.equal(result.result, "A,B")
  assert.equal(prompts.filter((p) => p === "a").length, 1)
  assert.equal(prompts.filter((p) => p === "b").length, 2)
})
test("脚本没有宿主进程、文件、网络和模块访问权限，可中止耗时脚本", async (t) => {
  const { app } = setup(t, async () => reply("noop"))
  const testScript = (script) => app.call("Workflow", { script })
  const result = await testScript(
    "return [typeof process,typeof require,typeof fetch,typeof WebSocket,typeof Buffer,typeof std,typeof os]"
  )
  assert.deepEqual(result.result, Array(7).fill("undefined"))
  await assert.rejects(testScript('return import("node:fs")'), /禁止/)
  await assert.rejects(testScript("return new Date()"), /时间/)
  await assert.rejects(testScript("return Math.random()"), /随机/)
  await assert.rejects(testScript("while (true) {}"), /interrupted|计算时限/i)
  await assert.rejects(testScript("await new Promise(()=>{})"), /Promise/)
  await assert.rejects(
    testScript('return await agent("hello",{schema:{type:"object"}})'),
    /JSON|token|unexpected/i
  )
  assert.equal((await testScript('return "alive"')).result, "alive")
})
test("脚本可写步骤服从相同审批，禁用工具和只读分派不放行", async (t) => {
  const complete = async ({ messages }) => {
    const last = messages.at(-1)
    if (last.role === "tool") return reply(last.content)
    return reply(null, [call("Write", { file_path: "check.txt", content: "from task" })])
  }
  const { app, f } = setup(t, complete)
  const ask = (mode) =>
    app.call("Workflow", { script: 'return await agent("task",{mode:"' + mode + '"})' })
  const output = await ask("read")
  assert.match(output.result, /不允许/)
  assert.ok(!existsSync(join(f.project, "check.txt")))
  assert.match((await ask("edit")).result, /changed/)
  assert.equal(readFileSync(join(f.project, "check.txt"), "utf8"), "from task")
  const denied = setup(t, complete, { denied: ["Agent"] }).app
  await assert.rejects(denied.call("Workflow", { script: 'return await agent("text")' }), /不允许/)
  await assert.rejects(
    app.call("Workflow", {
      script: 'return await parallel([agent("a",{mode:"edit"}),agent("b")])',
    }),
    /串行/
  )
})
