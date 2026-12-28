import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { Engine } from "../src/engine.ts"
import { Scheduler } from "../src/scheduler.ts"
import { ROOT } from "../src/config.ts"
import { fresh, localConfig, call, reply, fixture } from "./helpers.mjs"

function setup(t, opts = {}, f = fresh()) {
  const cfg = localConfig(f.dir, undefined, "bypassPermissions")
  const events = []
  const app = new Engine(cfg, f.project, {
    interactive: true,
    events: { event: (e) => events.push(e) },
    complete: async () => reply("ok"),
    ...opts,
  })
  t.after(() => app.close())
  return { cfg, app, events, f }
}

test("执行后服务中断，结果和检查点可恢复，不重放修改", async (t) => {
  let n = 0
  const { app, f } = setup(t, {
    complete: async () => {
      if (n++ === 0)
        return reply(null, [call("Write", { file_path: "created.txt", content: "written" })])
      throw Error("connection lost")
    },
  })
  await assert.rejects(app.turn("创建一个文件"), /connection lost/)
  assert.equal(readFileSync(join(f.project, "created.txt"), "utf8"), "written")
  const next = setup(t, {}, f).app
  await next.reset(app.record.id)
  const msg = next.record.messages.at(-1)
  assert.equal(msg.role, "tool")
  assert.equal(JSON.parse(msg.content).changed, true)
  assert.equal(next.record.turns.at(-1).status, "interrupted")
  const points = next.checkpoints.list(next.root)
  assert.equal(points.length, 1)
  assert.deepEqual(next.rewind(points[0].id), ["created.txt"])
  assert.ok(!existsSync(join(f.project, "created.txt")))
  await next.turn("继续")
  assert.ok(!existsSync(join(f.project, "created.txt")))
})

test("一轮多文件修改保留最早版本，后续外部修改阻止整组误回退", async (t) => {
  const { app, f } = setup(t, {
    complete: async ({ messages }) =>
      messages.at(-1).role === "tool"
        ? reply("done")
        : reply(null, [
            call("Read", { file_path: "a" }),
            call("Edit", { file_path: "a", old_string: "before", new_string: "part" }),
            call("Edit", { file_path: "a", old_string: "part", new_string: "after" }),
            call("Write", { file_path: "b", content: "new" }),
          ]),
  })
  writeFileSync(join(f.project, "a"), "before")
  await app.turn("改两个文件")
  const [point] = app.checkpoints.list(app.root)
  assert.deepEqual(point.files, ["a", "b"])
  writeFileSync(join(f.project, "b"), "outside")
  assert.throws(() => app.rewind(point.id), /已被修改/)
  assert.equal(readFileSync(join(f.project, "a"), "utf8"), "after")
  writeFileSync(join(f.project, "b"), "new")
  assert.deepEqual(app.rewind(point.id), ["a", "b"])
  assert.equal(readFileSync(join(f.project, "a"), "utf8"), "before")
  assert.throws(() => app.rewind(point.id), /不可用/)
})

function childRun(f, id, task, code) {
  const src = [
    'import {Engine} from "./src/engine.ts"',
    'import {loadConfig} from "./src/config.ts"',
    'import {reply,call} from "./tests/helpers.mjs"',
    'import {setTimeout as pause} from "node:timers/promises"',
    "const [root,id,name]=process.argv.slice(1)",
    "const app=new Engine(loadConfig(),root,{complete:async({messages})=>{" + code + "}})",
    "await app.reset(id)",
    "await app.turn(name)",
    "await app.close()",
  ].join("\n")
  const child = spawn(process.execPath, ["--input-type=module", "-e", src, f.project, id, task], {
    cwd: ROOT,
    windowsHide: true,
    env: f.env,
  })
  let err = ""
  child.stderr.on("data", (v) => (err += v.toString()))
  return once(child, "close").then(([status]) => ({ status, err }))
}
test("四个独立进程同时续聊同一会话，所有轮次、工具配对和用量都保留", async (t) => {
  const { app, f } = setup(t)
  await app.turn("seed")
  const items = ["alpha", "beta", "gamma", "delta"]
  const results = await Promise.all(
    items.map((name) =>
      childRun(
        f,
        app.record.id,
        name,
        'await pause(150);return messages.at(-1).role==="tool"?reply("finish "+name):reply(null,[call("Write",{file_path:name,content:name})])'
      )
    )
  )
  for (const r of results) assert.equal(r.status, 0, r.err)
  await app.reset(app.record.id)
  assert.equal(app.record.turns.length, 5)
  assert.equal(app.record.input, 7 * 9)
  for (const name of items) {
    const start = app.record.messages.findIndex((m) => m.role === "user" && m.content === name)
    assert.ok(start > 0)
    const [ask, tool, last] = app.record.messages.slice(start + 1, start + 4)
    assert.equal(ask.tool_calls[0].id, tool.tool_call_id)
    assert.equal(JSON.parse(tool.content).path, name)
    assert.equal(last.content, "finish " + name)
    assert.equal(readFileSync(join(f.project, name), "utf8"), name)
  }
})
test("程序异常退出后恢复未完成轮次，落盘工具结果仍在", async (t) => {
  const { app, f } = setup(t)
  await app.turn("seed")
  const r = await childRun(
    f,
    app.record.id,
    "lost",
    'if(messages.at(-1).role==="tool")process.exit(32);return reply(null,[call("Write",{file_path:"lost",content:"persisted"})])'
  )
  assert.equal(r.status, 32, r.err)
  await app.reset(app.record.id)
  assert.equal(app.record.turns.at(-1).status, "interrupted")
  assert.equal(JSON.parse(app.record.messages.at(-1).content).changed, true)
  assert.equal(readFileSync(join(f.project, "lost"), "utf8"), "persisted")
  await app.turn("验证")
  assert.equal(app.record.turns.length, 3)
})
test("按用户、项目和子助手隔离记忆，可更新、关闭、删除和加载关联文件", async (t) => {
  const { app, f } = setup(t)
  await app.turn("我偏好两空格缩进")
  await app.turn("当前项目记住 打包前使用 build-runner")
  await app.turn("记住 密码 invalid-example")
  assert.equal(app.memory.list("user").length, 1)
  assert.equal(app.memory.list().length, 1)
  const same = setup(t, {}, f).app,
    other = setup(t, {}, { ...f, project: mkdtempSync(join(f.folder, "other-")) }).app
  assert.match(same.memory.context(), /build-runner/)
  assert.doesNotMatch(other.memory.context(), /build-runner/)
  assert.match(other.memory.context(), /两空格/)
  await same.call("Memory", { scope: "agent", agent: "tester", action: "add", text: "执行检查甲" })
  assert.doesNotMatch(app.memory.context("", "others"), /检查甲/)
  assert.match(app.memory.context("", "tester"), /检查甲/)
  await same.call("Memory", { action: "replace", id: 1, text: "参见 runner.md" })
  const custom = join(f.dir, "topics")
  mkdirSync(custom)
  app.config.settings.autoMemoryDirectory = custom
  writeFileSync(join(custom, "MEMORY.md"), "构建说明见 runner.md")
  writeFileSync(join(custom, "runner.md"), "extra-information")
  assert.match(app.memory.context("runner"), /extra-information/)
  assert.equal((await same.call("Memory", { action: "list" }))[0].text, "参见 runner.md")
  await same.call("Memory", { action: "forget", id: 1 })
  assert.deepEqual(same.memory.list(), [])
  same.memory.enabled = false
  assert.equal(same.memory.context(), "")
  await assert.rejects(same.call("Memory", { action: "add", text: "test" }), /关闭/)
  await assert.rejects(app.call("Memory", { action: "add", text: "secret: x" }), /非敏感/)
})
test("不持久化时不创建会话、持久任务、记忆和检查点", async (t) => {
  const { app, f } = setup(t, { persist: false })
  await app.turn("我偏好简单回答")
  await app.call("Write", { file_path: "doc.txt", content: "written" })
  await app.call("TaskCreate", { subject: "one", description: "temp" })
  await assert.rejects(app.call("Memory", { action: "add", text: "不要落盘" }), /持久化/)
  await assert.rejects(app.call("ScheduleWakeup", { delaySeconds: 3, durable: true }), /持久化/)
  for (const key of ["memory", "checkpoints", "sessions", "conversations"])
    assert.ok(!existsSync(join(f.dir, key)))
})
test("自动滚动摘要保留原始历史、重点和最新问题，失败可恢复", async (t) => {
  const prompts = []
  let ok = true
  const { app, events } = setup(t, {
    complete: async (req) => {
      prompts.push(req)
      if (!req.tools.length) return reply(ok ? "summary_marker" : "")
      return reply("reply")
    },
  })
  app.config.settings.autoCompactChars = 4000
  for (let i = 0; i < 7; i++) await app.turn("ask" + i + "A".repeat(900))
  assert.ok(events.some((e) => e.type === "compact"))
  assert.ok(app.record.summary.through > 2)
  assert.equal(app.record.messages.length, 14)
  assert.match(prompts.at(-1).messages[1].content, /summary_marker/)
  assert.match(prompts.at(-1).messages.at(-1).content, /ask6/)
  await app.reset(app.record.id)
  assert.equal(app.record.messages[0].content.slice(0, 4), "ask0")
  ok = false
  await assert.rejects(app.turn("oversize" + "b".repeat(2600)), /自动摘要无效/)
  assert.ok(app.record.messages.at(-1).content.includes("oversize"))
  ok = true
  await app.turn("继续")
  assert.ok(app.record.messages[0].content.startsWith("ask0"))
})

test("清单增删、依赖、负责人、非法环、跨进程状态刷新", async (t) => {
  const { app, f } = setup(t)
  await app.turn("todo")
  const other = setup(t, {}, f).app
  await other.reset(app.record.id)
  const a = await app.call("TaskCreate", {
    subject: "a",
    description: "step a",
    metadata: { ticket: 1 },
  })
  const b = await other.call("TaskCreate", { subject: "b", description: "step b" })
  await other.call("TaskUpdate", { taskId: a.id, addBlocks: [b.id], owner: "dev" })
  assert.deepEqual((await app.call("TaskGet", { taskId: b.id })).blockedBy, [a.id])
  await assert.rejects(app.call("TaskUpdate", { taskId: b.id, status: "completed" }), /前置/)
  await assert.rejects(app.call("TaskUpdate", { taskId: a.id, addBlockedBy: [b.id] }), /环/)
  await app.call("TaskUpdate", { taskId: a.id, status: "completed", metadata: { ticket: null } })
  await other.call("TaskUpdate", { taskId: b.id, status: "in_progress" })
  assert.equal((await app.call("TaskList", {})).tasks[1].status, "in_progress")
  const todos = [{ content: "检查", activeForm: "检查中", status: "in_progress" }]
  await app.call("TodoWrite", { todos })
  assert.deepEqual((await other.call("TaskList", {})).todos, todos)
  await assert.rejects(app.call("TodoWrite", { todos: [...todos, ...todos] }), /只能/)
  await app.call("TaskUpdate", { taskId: a.id, status: "deleted" })
  assert.deepEqual((await other.call("TaskGet", { taskId: b.id })).blockedBy, [])
})
test("持久 cron 与延迟唤醒只被一个终端领取，进程内任务不随其他终端恢复", async (t) => {
  const fixed = Date.UTC(2026, 7, 8, 9, 0, 0)
  const { app, f } = setup(t, { now: () => fixed })
  await app.turn("timer")
  const a = await app.call("CronCreate", { cron: "* * * * *", prompt: "wake", durable: true })
  await app.call("ScheduleWakeup", { delaySeconds: 3, reason: "check", durable: true })
  await app.call("ScheduleWakeup", { delaySeconds: 4, prompt: "only here" })
  const other = setup(t, {}, f).app
  await other.reset(app.record.id)
  assert.equal(other.scheduler.list().length, 2)
  assert.equal(other.scheduler.due(fixed + 4000)[0].prompt, "check")
  assert.equal(app.scheduler.due(fixed + 5000)[0].prompt, "only here")
  assert.equal(app.scheduler.due(fixed + 60000)[0].id, a.id)
  assert.deepEqual(other.scheduler.due(fixed + 60000), [])
  await app.call("CronDelete", { id: a.id })
  assert.deepEqual(other.scheduler.list(), [])
  assert.throws(() => new Scheduler().add("invalid", { delay: NaN }), /延迟/)
  await assert.rejects(app.call("ScheduleWakeup", {}))
})
test("工作流按依赖执行、失败后恢复，跳过已经成功的写入", async (t) => {
  const { app, f, events } = setup(t)
  await app.turn("workflow")
  const graph = [
    { id: "write", tool: "Write", args: { file_path: "a", content: "{{args.word}}" } },
    { id: "read", tool: "Read", args: { file_path: "missing" }, dependsOn: ["write"] },
    {
      id: "last",
      tool: "Write",
      args: { file_path: "b", content: "{{read.content}}" },
      dependsOn: ["read"],
    },
  ]
  writeFileSync(join(f.project, "run.json"), JSON.stringify({ steps: graph }))
  await assert.rejects(
    app.call("Workflow", { scriptPath: "run.json", args: { word: "hello" } }),
    /第 2 步/
  )
  const id = events.find((e) => e.type === "workflow").runId
  assert.equal(readFileSync(join(f.project, "a"), "utf8"), "hello")
  assert.ok(!existsSync(join(f.project, "b")))
  writeFileSync(join(f.project, "a"), "changed")
  writeFileSync(join(f.project, "missing"), "now here")
  const next = setup(t, {}, f).app
  await next.reset(app.record.id)
  const completed = await next.call("Workflow", { resumeFromRunId: id })
  assert.equal(completed[2].result.path, "b")
  assert.equal(readFileSync(join(f.project, "b"), "utf8"), "1\tnow here")
  assert.equal(readFileSync(join(f.project, "a"), "utf8"), "changed")
  await assert.rejects(
    next.call("Workflow", { script: JSON.stringify([{ ...graph[0], dependsOn: ["write"] }]) }),
    /成环/
  )
  await assert.rejects(next.call("Workflow", { script: "process.exit()" }), /process/)
})
test("并行子助手受只读约束，独立记忆和历史在续聊后保留", async (t) => {
  let busy = 0,
    max = 0
  const { app, f } = setup(t, {
    complete: async (req) => {
      if (req.messages[0].content.includes("子助手 item")) {
        assert.ok(
          !req.tools.some((d) =>
            ["Write", "PowerShell", "Bash", "Workflow", "Agent"].includes(d.function.name)
          )
        )
        busy++
        max = Math.max(max, busy)
        await delay(60)
        busy--
      }
      return reply("record")
    },
  })
  await app.turn("workers")
  const steps = [1, 2, 3].map((i) => ({
    parallel: true,
    tool: "Agent",
    args: JSON.stringify({ name: "item" + i, prompt: "scan " + i, subagent_type: "Explore" }),
  }))
  await app.call("Workflow", { steps })
  assert.equal(max, 3)
  const worker = app.tasks.get("item1")
  assert.ok(worker.messages.length)
  const next = setup(
    t,
    {
      complete: async (req) => {
        assert.ok(req.messages.some((m) => m.content === "scan 1"))
        return reply("resume-ok")
      },
    },
    f
  ).app
  await next.reset(app.record.id)
  assert.equal(
    (await next.call("SendMessage", { to: "item1", message: "continue" })).reply,
    "resume-ok"
  )
  assert.equal((await next.call("ListAgents", { q: "item1" })).length, 1)
})
test("Bash 数组、失败、取消与 Monitor 实时消息、命令白名单", async (t) => {
  const { app } = setup(t)
  const result = await app.call("Bash", {
    command: 'items=(one two); printf "%s" "$' + '{items[1]}"',
  })
  assert.equal(result.stdout, "two")
  await assert.rejects(app.call("Bash", { command: "exit 4" }), /退出码 4/)
  const bg = await app.call("Bash", { command: "sleep 25", run_in_background: true })
  assert.equal((await app.call("TaskStop", { shell_id: bg.id })).status, "stopped")
  const m = await app.call("Monitor", {
    description: "test",
    command: "echo sample-line; sleep 12",
    timeout_ms: 15000,
  })
  for (let i = 0; i < 40 && !app.tasks.get(m.id).output; i++) await delay(100)
  assert.match(app.tasks.get(m.id).output, /sample-line/)
  assert.equal((await app.call("TaskStop", { task_id: m.id })).status, "stopped")
  assert.match(app.pending().join("\n"), /sample-line/)
  await assert.rejects(app.call("Monitor", { ws: { url: "ws://example.org" } }), /WSS/)
  const limited = setup(t, { denied: ["Bash"] }).app
  await assert.rejects(limited.call("Monitor", { command: "echo no" }), /禁用/)
})

test("PNG 实际解码、视觉开关与真实 HTTP 消息形状", async (t) => {
  const srv = await fixture((_, list) =>
    list.length === 1 ? reply(null, [call("Read", { file_path: "demo.png" })]) : reply("ok")
  )
  t.after(() => srv.close())
  const f = fresh(),
    cfg = localConfig(f.dir, srv.url)
  cfg.settings.vision = true
  const app = new Engine(cfg, f.project)
  t.after(() => app.close())
  writeFileSync(
    join(f.project, "demo.png"),
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+sL30AAAAASUVORK5CYII=",
      "base64"
    )
  )
  const info = await app.call("Read", { file_path: "demo.png" })
  assert.equal(info.width, 1)
  assert.match(info.image, /^data:image/)
  await app.turn("image")
  assert.match(srv.requests[1].body.messages.at(-1).content[0].image_url.url, /^data:image/)
  writeFileSync(join(f.project, "fake.png"), "not an image")
  await assert.rejects(app.call("Read", { file_path: "fake.png" }))
})
test("PDF 只读取所选页、Grep 上下文和分页", async (t) => {
  const { app, f } = setup(t)
  let pdf = "%PDF-1.4\n"
  const offsets = []
  function add(s) {
    offsets.push(pdf.length)
    pdf += offsets.length + " 0 obj\n" + s + "\nendobj\n"
  }
  add("<< /Type /Catalog /Pages 2 0 R >>")
  add("<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>")
  for (const id of [6, 7])
    add(
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 5 0 R >> >> /Contents " +
        id +
        " 0 R >>"
    )
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
  for (const str of ["Alpha", "Beta"]) {
    const s = "BT /F1 12 Tf 10 100 Td (" + str + ") Tj ET\n"
    add("<< /Length " + s.length + " >>\nstream\n" + s + "endstream")
  }
  const start = pdf.length
  pdf +=
    "xref\n0 8\n0000000000 65535 f \n" +
    offsets.map((n) => String(n).padStart(10, "0") + " 00000 n \n").join("") +
    "trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n" +
    start +
    "\n%%EOF\n"
  writeFileSync(join(f.project, "x.pdf"), pdf)
  const info = await app.call("Read", { file_path: "x.pdf", pages: "2" })
  assert.match(info.content, /Beta/)
  assert.doesNotMatch(info.content, /Alpha/)
  assert.equal(info.pageCount, 2)
  await assert.rejects(app.call("Read", { file_path: "x.pdf", pages: "3-4" }), /页码/)
  writeFileSync(join(f.project, "foo.ts"), "before\nneedle\nafter\nend")
  const hits = await app.call("Grep", { pattern: "needle", type: "ts", "-A": 1, "-B": 1 })
  assert.match(hits.matches[2], /after/)
  assert.doesNotMatch(hits.matches.join(""), /end/)
  assert.match(
    (
      await app.call("Grep", {
        pattern: "NEEDLE",
        "-i": true,
        context: 1,
        offset: 1,
        head_limit: 1,
      })
    ).matches[0],
    /needle/
  )
})

test("只看到片段时可局部修改，但不能借此覆盖整份文件，分段读完同一版本后才可重写", async (t) => {
  const { app, f } = setup(t)
  const file_path = "partial.txt"
  const actual = join(f.project, file_path)
  writeFileSync(actual, "one\r\ntwo\r\nthree")
  await app.call("Read", { file_path, offset: 2, limit: 1 })
  const replace = () => app.call("Write", { file_path, content: "new" })
  await assert.rejects(replace(), /部分内容/)
  await app.call("Edit", { file_path, old_string: "two", new_string: "second" })
  await assert.rejects(replace(), /部分内容/)
  assert.equal(readFileSync(actual, "utf8"), "one\r\nsecond\r\nthree")
  await app.call("Read", { file_path, limit: 2 })
  writeFileSync(actual, "one\r\nsecond\r\nfresh")
  await app.call("Read", { file_path, offset: 3 })
  await assert.rejects(replace(), /部分内容/)
  await app.call("Read", { file_path, offset: 1, limit: 2 })
  await replace()
  assert.equal(readFileSync(actual, "utf8"), "new")
})
