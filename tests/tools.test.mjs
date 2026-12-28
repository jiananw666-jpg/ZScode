import { test } from "node:test"
import assert from "node:assert/strict"
import {
  existsSync,
  writeFileSync,
  readFileSync,
  renameSync,
  mkdirSync,
  symlinkSync,
  unlinkSync,
  lstatSync,
} from "node:fs"
import { join, resolve } from "node:path"
import { randomUUID } from "node:crypto"
import { setTimeout as pause } from "node:timers/promises"
import { Engine } from "../src/engine.ts"
import { bin, ROOT } from "../src/config.ts"
import { definitions } from "../src/schema.ts"
import { fresh, localConfig, fixture, call, reply, gitTestRepo } from "./helpers.mjs"
const worktreeRoot = process.env.ZSCODE_TEST_WORKTREE_ROOT
const coverage = new Set()
const originalTools =
  "Agent AskUserQuestion CronCreate CronDelete CronList Edit EnterPlanMode EnterWorktree ExitPlanMode ExitWorktree Glob Grep ListAgents NotebookEdit PowerShell Read ReportFindings ScheduleWakeup SendMessage Skill TaskStop WebFetch WebSearch Workflow Write".split(
    " "
  )
const expected = [
  ...originalTools,
  ..."Bash Monitor TaskCreate TaskGet TaskList TaskUpdate TodoWrite ToolSearch McpTaskCheck Memory ListMcpResourcesTool ReadMcpResourceTool LSP".split(
    " "
  ),
].sort()
const events = {
  confirm: async () => true,
  ask: async () => "测试用的选项",
  event: (e) => {
    if (e.type === "tool_end" && e.ok) coverage.add(e.name)
  },
}
function engine(t, opts = {}) {
  const fs = fresh()
  const cfg = localConfig(fs.dir)
  const app = new Engine(cfg, fs.project, { interactive: true, events, ...opts })
  t.after(() => app.close())
  return { ...fs, app, cfg }
}
test("工具注册表与 38 项验收清单一一对应", (t) => {
  const { app } = engine(t)
  assert.deepEqual(app.names.slice().sort(), expected)
  assert.equal(definitions.length, 38)
})
test("Read, Write, Edit · 实际创建并回读中文与换行，拒绝并发覆盖", async (t) => {
  const { app, project } = engine(t)
  const file_path = "资料/中文.txt"
  const disk = join(project, file_path)
  await app.call("Write", { file_path, content: "前行\r\n123\r\n" })
  const r = await app.call("Read", { file_path, offset: 2, limit: 1 })
  assert.equal(r.content, "2\t123")
  await app.call("Edit", { file_path, old_string: "123", new_string: "更新" })
  assert.equal(readFileSync(disk, "utf8"), "前行\r\n更新\r\n")
  writeFileSync(disk, "别人刚写入的内容")
  await assert.rejects(
    app.call("Edit", { file_path, old_string: "内容", new_string: "内容2" }),
    /最新内容/
  )
  await assert.rejects(app.call("Write", { file_path, content: "不该写" }), /最新内容/)
  assert.equal(readFileSync(disk, "utf8"), "别人刚写入的内容")
})
test("NotebookEdit · 增改删单元，移除失效输出并保留元数据", async (t) => {
  const { app, project } = engine(t)
  const notebook_path = "case.ipynb",
    path = join(project, notebook_path)
  writeFileSync(
    path,
    JSON.stringify({
      nbformat: 4,
      nbformat_minor: 5,
      cells: [
        {
          id: "aaa",
          cell_type: "code",
          execution_count: 9,
          source: ["1"],
          outputs: ["x"],
          metadata: { z: 1 },
        },
      ],
    })
  )
  await app.call("Read", { file_path: notebook_path })
  await app.call("NotebookEdit", { notebook_path, cell_id: "aaa", new_source: "print(42)" })
  await app.call("NotebookEdit", {
    notebook_path,
    edit_mode: "insert",
    cell_index: 1,
    new_source: "# 文档",
    cell_type: "markdown",
  })
  const nb = JSON.parse(readFileSync(path, "utf8"))
  assert.equal(nb.cells[0].source.join(""), "print(42)")
  assert.deepEqual(nb.cells[0].metadata, { z: 1 })
  assert.deepEqual(nb.cells[0].outputs, [])
  assert.equal(nb.cells[1].cell_type, "markdown")
  await app.call("NotebookEdit", { notebook_path, edit_mode: "delete", cell_id: nb.cells[1].id })
  assert.equal(JSON.parse(readFileSync(path, "utf8")).cells.length, 1)
})
test("Glob, Grep · 实际调用包内 rg，命中中文文件和行号，排除私密文件", async (t) => {
  const { app, project } = engine(t)
  mkdirSync(join(project, "子目录"))
  writeFileSync(join(project, "子目录", "a.ts"), "第一行\nconst tokenTest = 17")
  for (const name of [".env", ".env.local", "data.pem", "x.dpapi"])
    writeFileSync(join(project, name), "tokenTest")
  const glob = await app.call("Glob", { pattern: "**/*.ts" })
  assert.equal(glob.matches.length, 1)
  assert.match(glob.matches[0], /子目录[\\/]a\.ts/)
  const hits = await app.call("Grep", { pattern: "tokentest", "-i": true })
  assert.equal(hits.matches.length, 1)
  assert.match(hits.matches[0], /a\.ts:2:const tokenTest/)
  assert.deepEqual((await app.call("Grep", { pattern: "no_such_word" })).matches, [])
  assert.equal((await app.call("Glob", { pattern: "**/*" })).matches.length, 1)
  assert.ok(bin.rg.endsWith("rg.exe") || bin.rg === "rg")
})
test("PowerShell · 执行本机命令及非零退出，不向子进程传递服务凭证", async (t) => {
  const { app, project } = engine(t)
  const names = ["ZSCODE_API_KEY", "DEEPSEEK_API_KEY", "FOREIGN_BASE_URL", "FOREIGN_AUTH_TOKEN"]
  const original = names.map((name) => process.env[name])
  t.after(() =>
    names.forEach((name, i) => {
      if (original[i] === undefined) delete process.env[name]
      else process.env[name] = original[i]
    })
  )
  names.forEach((name) => (process.env[name] = "isolated-test-value"))
  const reply = await app.call("PowerShell", {
    command:
      "if($env:ZSCODE_API_KEY -or $env:DEEPSEEK_API_KEY -or $env:FOREIGN_BASE_URL -or $env:FOREIGN_AUTH_TOKEN){throw 'leaked'}; [IO.File]::WriteAllText((Join-Path (Get-Location) 'proof.txt'),'written'); Write-Output '恣肆_OK'",
  })
  assert.match(reply.stdout, /恣肆_OK/)
  assert.equal(readFileSync(join(project, "proof.txt"), "utf8"), "written")
  await assert.rejects(app.call("PowerShell", { command: "exit 7" }), /退出码 7/)
})
test("TaskStop · 终止仍在运行的 PowerShell，延迟标志不会写入", async (t) => {
  const { app, project } = engine(t)
  const bg = await app.call("PowerShell", {
    command:
      "Set-Content -Path 'started.txt' -Value OK; Start-Sleep -Milliseconds 2100; Set-Content -Path 'late.txt' -Value no",
    run_in_background: true,
  })
  for (let i = 0; i < 100 && !existsSync(join(project, "started.txt")); i++) await pause(100)
  assert.equal(existsSync(join(project, "started.txt")), true)
  assert.equal((await app.call("TaskStop", { task_id: bg.id })).status, "stopped")
  await pause(2350)
  assert.equal(existsSync(join(project, "late.txt")), false)
})
test("AskUserQuestion, EnterPlanMode, ExitPlanMode · 询问、拒绝与确认后恢复", async (t) => {
  let ok = false
  const { app } = engine(t, { events: { ...events, confirm: async () => ok } })
  const a = await app.call("AskUserQuestion", {
    questions: [{ question: "选择", options: [{ label: "选项一" }] }],
  })
  assert.equal(a.answers[0].answer, "测试用的选项")
  assert.equal((await app.call("EnterPlanMode", {})).mode, "plan")
  await assert.rejects(app.call("Write", { file_path: "disabled", content: "test" }), /不允许/)
  await assert.rejects(app.call("ExitPlanMode", { plan: "计划完成" }), /未授权/)
  assert.equal(app.plan, true)
  ok = true
  assert.equal((await app.call("ExitPlanMode", { plan: "计划完成" })).approved, true)
  assert.equal(app.plan, false)
})
test(
  "EnterWorktree, ExitWorktree · 真 Git 隔离工作树，拒绝清理脏目录，再清理本人生成的干净副本",
  { skip: !worktreeRoot },
  async (t) => {
    const { app, project, cfg } = engine(t)
    const root = resolve(worktreeRoot)
    cfg.worktreeRoot = root
    const git = await gitTestRepo(project, root)
    const name = "proof-" + randomUUID().slice(0, 12)
    const result = await app.call("EnterWorktree", { name })
    assert.equal(result.path, join(root, name))
    assert.match(await git("worktree", "list", "--porcelain"), new RegExp(name))
    assert.equal(
      (await app.call("Read", { file_path: "hello.txt" })).content,
      "1\texample for isolated worktree"
    )
    writeFileSync(join(result.path, "untracked.txt"), "keep it")
    await assert.rejects(app.call("ExitWorktree", { action: "remove" }), /已保留/)
    assert.equal(readFileSync(join(result.path, "untracked.txt"), "utf8"), "keep it")
    renameSync(join(result.path, "untracked.txt"), join(project, "preserved.txt"))
    const back = await app.call("ExitWorktree", { action: "remove" })
    assert.equal(back.path, project)
    assert.equal(existsSync(result.path), false)
    assert.doesNotMatch(await git("worktree", "list", "--porcelain"), new RegExp(name))
  }
)
test("Agent, SendMessage, ListAgents · 独立子会话实际调用 Read 并按编号追问", async (t) => {
  let turn = 0
  const { app, project, cfg } = engine(t, {
    complete: async ({ messages, tools }) => {
      ++turn
      assert.ok(messages[0].content.includes(cfg.rules))
      assert.ok(!tools.some((d) => d.function.name === "Write"))
      if (turn === 1) return reply(null, [call("Read", { file_path: "team.txt" })])
      assert.ok(messages.some((m) => m.role === "tool" && m.content.includes("真实文件 871")))
      if (turn === 2) return reply("读到了 871")
      assert.ok(messages.some((m) => m.content === "读到了 871"))
      assert.equal(messages.at(-1).content, "请再次报告")
      return reply("接续成功")
    },
  })
  writeFileSync(join(project, "team.txt"), "真实文件 871")
  const agent = await app.call("Agent", {
    name: "探查",
    subagent_type: "Explore",
    prompt: "读取文件",
  })
  assert.equal(agent.reply, "读到了 871")
  const status = await app.call("ListAgents", {})
  assert.equal(status[0].status, "done")
  assert.equal(status[0].id, agent.id)
  assert.equal(
    (await app.call("SendMessage", { to: agent.id, message: "请再次报告" })).reply,
    "接续成功"
  )
  assert.equal(turn, 3)
})
test("Skill · 载入并执行三种独立的流程，指令能传给模型", async (t) => {
  const seen = []
  const { app } = engine(t, {
    complete: async ({ messages }) => {
      seen.push(messages[0].content)
      return reply("技能完成")
    },
  })
  for (const skill of ["code-review", "verify", "simplify"]) {
    const result = await app.call("Skill", { skill })
    assert.equal(
      result.instructions,
      readFileSync(join(ROOT, "rules", skill + ".md"), "utf8").trim()
    )
    await app.turn("检查", skill)
    assert.ok(seen.at(-1).includes(result.instructions))
  }
  await assert.rejects(app.call("Skill", { skill: "../../x" }))
})
test("Workflow, ReportFindings · 串行执行、遇错停止、落盘回读", async (t) => {
  const { app, project } = engine(t)
  const step = (tool, input) => ({ tool, args: JSON.stringify(input) })
  const responses = await app.call("Workflow", {
    steps: [step("Write", { file_path: "f", content: "yes" }), step("Read", { file_path: "f" })],
  })
  assert.equal(responses[1].result.content, "1\tyes")
  await assert.rejects(
    app.call("Workflow", {
      steps: [
        step("Read", { file_path: "not-found" }),
        step("Write", { file_path: "skip", content: "no" }),
      ],
    }),
    /第 1 步/
  )
  assert.equal(existsSync(join(project, "skip")), false)
  const report = await app.call("ReportFindings", { findings: ["验证了 f"] })
  assert.deepEqual(JSON.parse(readFileSync(report.path, "utf8")).findings, ["验证了 f"])
})
test("CronCreate, CronList, CronDelete, ScheduleWakeup · 时钟推进、触发去重、取消和到期", async (t) => {
  const fixed = new Date(2026, 9, 6, 8, 0, 0).getTime()
  const { app } = engine(t, { now: () => fixed })
  const a = await app.call("CronCreate", { cron: "*/2 8-9 * * 1-5", prompt: "test job" })
  const b = await app.call("ScheduleWakeup", { delay_seconds: 2, reason: "test wake" })
  assert.equal((await app.call("CronList", {})).length, 2)
  assert.deepEqual(app.scheduler.due(fixed + 1000), [])
  assert.equal(app.scheduler.due(fixed + 2000)[0].id, b.id)
  assert.deepEqual(app.scheduler.due(fixed + 60000), [])
  assert.equal(app.scheduler.due(fixed + 120000)[0].id, a.id)
  assert.deepEqual(app.scheduler.due(fixed + 121000), [])
  assert.equal((await app.call("CronDelete", { id: a.id })).cancelled, a.id)
  assert.equal(app.scheduler.due(fixed + 240000).length, 0)
  assert.deepEqual(await app.call("CronList", {}), [])
})
test("WebSearch · HTTP 实际发收隔离测试服务和域名过滤", async (t) => {
  const server = await fixture()
  t.after(() => server.close())
  const { project, dir } = fresh(),
    cfg = localConfig(dir, server.url)
  const app = new Engine(cfg, project, { interactive: true, events })
  t.after(() => app.close())
  const r = await app.call("WebSearch", { query: "test query", allowed_domains: ["example.org"] })
  assert.equal(server.requests[0].valid, true)
  assert.equal(r.results[0].summary, "test query site:example.org")
})
test("WebFetch · 拒绝本机、明文和私网地址", async (t) => {
  const { app } = engine(t)
  for (const url of [
    "http://example.org/",
    "https://127.0.0.1/",
    "https://[::1]/",
    "https://laptop.local/",
    "https://test:secret@example.org/",
  ]) {
    await assert.rejects(app.call("WebFetch", { url }))
  }
})
test("拒绝路径越界、冒名覆盖和被禁工具，包括工作流内的调用", async (t) => {
  const { app, folder, project } = engine(t, { denied: ["Write"] })
  const sibling = join(folder, "sibling")
  mkdirSync(sibling)
  writeFileSync(join(sibling, "private.txt"), "private")
  await assert.rejects(app.call("Read", { file_path: "../sibling/private.txt" }))
  await assert.rejects(app.call("Read", { file_path: ".zscode/settings.json" }))
  await assert.rejects(
    app.call("Workflow", {
      steps: [{ tool: "Write", args: JSON.stringify({ file_path: "denied.txt", content: "x" }) }],
    })
  )
  assert.ok(!existsSync(join(project, "denied.txt")))
  const link = join(project, "outside")
  symlinkSync(sibling, link, "junction")
  t.after(() => {
    if (lstatSync(link).isSymbolicLink()) unlinkSync(link)
  })
  await assert.rejects(app.call("Read", { file_path: "outside/private.txt" }))
})
test("公开网页实测 · WebFetch", { skip: process.env.ZSCODE_TEST_WEB !== "1" }, async (t) => {
  const { app } = engine(t)
  const response = await app.call("WebFetch", { url: "https://example.com/" })
  assert.match(response.untrustedText, /Example Domain/)
})
test("Bash、Monitor、清单、记忆和动态加载直接执行", async (t) => {
  const { app } = engine(t)
  const bash = await app.call("Bash", { command: "echo runtime-ok" })
  assert.equal(bash.stdout, "runtime-ok")
  const monitor = await app.call("Monitor", {
    command: "echo monitor-output",
    timeout_ms: 10000,
    description: "后台测试",
  })
  await app.tasks.get(monitor.id).done
  assert.equal(app.tasks.get(monitor.id).output, "monitor-output")
  const item = await app.call("TaskCreate", { subject: "sample", description: "verify" })
  await app.call("TaskUpdate", { taskId: item.id, owner: "review", status: "completed" })
  assert.equal((await app.call("TaskGet", { taskId: item.id })).owner, "review")
  const todos = [{ content: "检查", activeForm: "正在检查", status: "pending" }]
  await app.call("TodoWrite", { todos })
  assert.deepEqual((await app.call("TaskList", {})).todos, todos)
  const search = await app.call("ToolSearch", { query: "select:TaskGet,Read" })
  assert.deepEqual(search.matches.map((m) => m.name).sort(), ["Read", "TaskGet"])
  await app.call("Memory", { action: "add", scope: "project", text: "使用明确类型" })
  assert.equal((await app.call("Memory", { action: "list" }))[0].text, "使用明确类型")
})
test("MCP 子进程握手、服务分页、资源读取、异步调用和取回结果", async (t) => {
  const { app, cfg } = engine(t)
  cfg.settings.mcpServers = {
    demo: { command: process.execPath, args: [join(ROOT, "tests", "mcp-fixture.mjs")] },
  }
  await app.initialize()
  assert.ok(app.names.includes("mcp__demo__wait"))
  const list = await app.call("ListMcpResourcesTool", {})
  const read = await app.call("ReadMcpResourceTool", { uri: list[0].uri, server: "demo" })
  assert.equal(read.contents[0].text, "first-note")
  assert.equal((await app.call("mcp__demo__echo", { text: "test" })).content[0].text, "echo: test")
  const task = await app.call("mcp__demo__wait", {})
  const status = await app.call("McpTaskCheck", { task_id: task.task_id })
  assert.equal(status.result.content[0].text, "wait completed")
})
test("真实 TypeScript 服务查找函数定义、引用、诊断与更新", async (t) => {
  const { app, project } = engine(t)
  const filePath = "语言测试.ts"
  writeFileSync(
    join(project, filePath),
    "function triple(x:number){return x*3}\nconst a = triple(4)\nconst b: string = 123\n"
  )
  const pos = { filePath, line: 2, character: 13 }
  const definition = await app.call("LSP", { ...pos, operation: "goToDefinition" })
  assert.equal(definition[0].range.start.line, 0)
  const refs = await app.call("LSP", { ...pos, operation: "findReferences" })
  assert.ok(refs.some((r) => r.range.start.line === 1))
  assert.match(JSON.stringify(await app.call("LSP", { ...pos, operation: "hover" })), /triple/)
  assert.match(
    JSON.stringify(await app.call("LSP", { filePath, operation: "documentSymbol" })),
    /triple/
  )
  const errors = await app.call("LSP", { filePath, operation: "diagnostics" })
  assert.ok(
    errors.items.some((x) => x.code === 2322),
    JSON.stringify(errors)
  )
  writeFileSync(
    join(project, filePath),
    "function triple(x:number){return x*3}\nconst a = triple(4)\nconst b: number = 123\n"
  )
  const fixed = await app.call("LSP", { filePath, operation: "diagnostics" })
  assert.ok(!fixed.items.some((x) => x.code === 2322))
})
test("核对成功执行清单", () => {
  const missing = expected.filter((name) => !coverage.has(name))
  console.log(JSON.stringify({ successful: [...coverage].sort(), notIncluded: missing }))
  assert.deepEqual(
    missing,
    expected.filter(
      (n) =>
        (!worktreeRoot && n.endsWith("Worktree")) ||
        (n === "WebFetch" && process.env.ZSCODE_TEST_WEB !== "1")
    )
  )
})
