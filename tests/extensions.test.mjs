import { test } from "node:test"
import assert from "node:assert/strict"
import { join } from "node:path"
import { once } from "node:events"
import { spawn } from "node:child_process"
import { createServer } from "node:http"
import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs"
import { setTimeout as wait } from "node:timers/promises"
import { Engine } from "../src/engine.ts"
import { ROOT, windows } from "../src/config.ts"
import { fresh, localConfig, call, reply, fixture } from "./helpers.mjs"
const fixtureFile = join(ROOT, "tests", "mcp-fixture.mjs")
const demo = { command: process.execPath, args: [fixtureFile] }
function start(t, settings = {}, opts = {}, f = fresh()) {
  const config = localConfig(f.dir, undefined, "bypassPermissions")
  Object.assign(config.settings, settings)
  const events = [],
    requests = []
  const app = new Engine(config, f.project, {
    interactive: true,
    events: { event: (e) => events.push(e) },
    complete: async (req) => {
      requests.push(req)
      return reply("ok")
    },
    ...opts,
  })
  t.after(() => app.close())
  return { f, app, events, requests }
}
function file(folder, name, value) {
  const path = join(folder, name)
  mkdirSync(join(path, ".."), { recursive: true })
  writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value))
  return path
}
test("MCP HTTP 会话头、异步任务、SSE 分片、分页与关闭", async (t) => {
  const frames = []
  let ended = false
  const server = createServer(async (req, res) => {
    let raw = ""
    for await (const b of req) raw += b
    const body = raw ? JSON.parse(raw) : {}
    frames.push({ body, headers: req.headers })
    if (req.method === "DELETE") {
      ended = true
      res.writeHead(204)
      res.end()
      return
    }
    const done = (result) => {
      res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": "local-12" })
      res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }))
    }
    switch (body.method) {
      case "initialize":
        return done({
          protocolVersion: "2025-11-25",
          serverInfo: { name: "local", version: "1" },
          capabilities: { tools: {}, tasks: { requests: { tools: { call: {} } }, cancel: {} } },
        })
      case "notifications/initialized":
        res.writeHead(202)
        res.end()
        return
      case "tools/list":
        return done({
          tools: [
            {
              name: "work",
              inputSchema: { type: "object" },
              execution: { taskSupport: "optional" },
            },
          ],
        })
      case "tools/call": {
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
        res.write(
          ": ping\r\n\r\ndata: " +
            JSON.stringify({
              jsonrpc: "2.0",
              method: "notifications/progress",
              params: { progress: 0 },
            }) +
            "\r\n\r\n"
        )
        const chunk =
          "event: message\ndata: " +
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { task: { taskId: "remote-id", status: "working" } },
          }) +
          "\n\n"
        res.write(chunk.slice(0, 30))
        await wait(20)
        res.write(chunk.slice(30))
        return
      }
      case "tasks/get":
        return done({ taskId: body.params.taskId, status: "completed" })
      case "tasks/result":
        return done({ content: [{ type: "text", text: "done!" }] })
      case "tasks/cancel":
        return done({ taskId: body.params.taskId, status: "cancelled" })
      default:
        res.writeHead(404)
        res.end()
    }
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const url = "http://127.0.0.1:" + server.address().port + "/service"
  const { app } = start(t, {
    mcpServers: { local: { type: "http", url, headers: { "X-Sample": "hello" } } },
  })
  await app.initialize()
  const task = await app.call("mcp__local__work", {})
  assert.equal(task.task_id, "remote-id")
  const result = await app.call("McpTaskCheck", { task_id: task.task_id, server: "local" })
  assert.equal(result.result.content[0].text, "done!")
  assert.equal(
    (await app.call("McpTaskCheck", { task_id: "second", server: "local", cancel: true })).status,
    "cancelled"
  )
  await app.close()
  assert.ok(ended)
  assert.deepEqual(frames.find((f) => f.body.method === "tools/call").body.params.task, {})
  for (const { headers } of frames.slice(1)) {
    assert.equal(headers["mcp-session-id"], "local-12")
    assert.equal(headers["mcp-protocol-version"], "2025-11-25")
    assert.equal(headers["x-sample"], "hello")
    assert.ok(!headers.authorization)
  }
})
test("工具检索实际改变下一次模型请求，MCP 刷新与输入验证生效", async (t) => {
  const f = fresh(),
    log = join(f.folder, "requests.log"),
    requests = []
  const { app } = start(
    t,
    { mcpServers: { sample: { ...demo, args: [fixtureFile, log] } }, deferTools: true },
    {
      complete: async (req) => {
        requests.push(req)
        if (requests.length === 1)
          return reply(null, [call("ToolSearch", { query: "select:mcp__sample__echo" })])
        if (requests.length === 2)
          return reply(null, [call("mcp__sample__echo", { text: "refresh" })])
        return reply("done")
      },
    },
    f
  )
  assert.equal(await app.turn("echo"), "done")
  assert.equal(requests.length, 3)
  const names = (r) => r.tools.map((t) => t.function.name)
  assert.ok(!names(requests[0]).includes("mcp__sample__echo"))
  assert.ok(names(requests[1]).includes("mcp__sample__echo"))
  assert.match(requests[2].messages.at(-1).content, /echo: refresh/)
  assert.equal((readFileSync(log, "utf8").match(/tools\/list/g) ?? []).length, 4)
  await assert.rejects(app.call("mcp__sample__echo", {}), /必填/)
  await assert.rejects(app.call("mcp__sample__echo", { text: 3 }), /类型/)
  await assert.rejects(app.call("mcp__sample__echo", { text: "fail" }), /外部工具执行失败/)
  await assert.rejects(
    app.call("McpTaskCheck", { task_id: "other", server: "unknown" }),
    /没有已连接/
  )
  await assert.rejects(
    app.call("ReadMcpResourceTool", { server: "unknown", uri: "notes://first" }),
    /没有已连接/
  )
  await assert.rejects(app.call("McpTaskCheck", { task_id: "other" }), /unknown task/)
})
test("严格模式只加载显式清单，单个服务失败不影响其他工具和聊天", async (t) => {
  const cfg = {
    mcpServers: { selected: demo, bad: { command: join(ROOT, "missing-program-xyz") } },
  }
  const { app, events } = start(
    t,
    { mcpServers: { hidden: demo } },
    { strictMcp: true, mcpConfigs: [JSON.stringify(cfg)], denied: ["mcp__selected__wait"] }
  )
  await app.initialize()
  assert.ok(events.some((e) => e.type === "warning" && e.message.includes("bad")))
  assert.ok(!app.names.includes("mcp__hidden__echo"))
  assert.ok(app.names.includes("mcp__selected__echo"))
  assert.ok(!app.names.includes("mcp__selected__wait"))
  await assert.rejects(app.call("mcp__selected__wait", {}), /不允许/)
  assert.equal(
    (await app.call("ToolSearch", { query: "select:mcp__selected__wait" })).matches.length,
    0
  )
  assert.equal(await app.turn("ordinary"), "ok")
})
test("本机 MCP 请求被中断时通知服务，服务可继续接收下一次请求", async (t) => {
  const f = fresh(),
    log = join(f.folder, "log")
  const { app } = start(t, { mcpServers: { demo: { ...demo, args: [fixtureFile, log] } } }, {}, f)
  await app.initialize()
  const signal = AbortSignal.timeout(100)
  await assert.rejects(
    app.call("mcp__demo__echo", { text: "delay" }, { signal, files: app.files }),
    /取消/
  )
  const r = await app.call("mcp__demo__echo", { text: "ok" })
  assert.equal(r.content[0].text, "echo: ok")
  assert.match(readFileSync(log, "utf8"), /notifications\/cancelled/)
})

test("技能按用户和项目自动发现，支持参数、角色、只读限制和显式插件目录", async (t) => {
  const f = fresh(),
    plugin = join(f.folder, "plugin")
  file(
    f.project,
    ".zscode/skills/check/SKILL.md",
    "---\nname: check\ndescription: 核对资料\nallowed-tools: Read, Grep\n---\n检查 $ARGUMENTS / $0 / $ARGUMENTS[1]"
  )
  file(f.dir, "skills/custom/SKILL.md", "custom-skill-body")
  file(
    f.project,
    ".zscode/agents/checker.md",
    "---\nname: checker\ndescription: 自定义审查\ntools: Read, Grep, Write\n---\nreview-agent-prompt"
  )
  file(f.project, ".zscode/settings.json", {
    hooks: { SessionStart: [{ command: "echo should-not-run" }] },
  })
  file(plugin, "plugin.json", { name: "local", mcpServers: { service: demo } })
  file(plugin, "skills/demo/SKILL.md", "---\ndescription: 插件技能\n---\nplugin-skill-body")
  file(
    plugin,
    "agents/summary.md",
    "---\nmemory: project\nmodel: different-model\n---\nplugin-agent-prompt"
  )
  const { app, requests } = start(t, {}, { plugins: [plugin] }, f)
  await app.initialize()
  assert.deepEqual(app.extensions.plugins, ["local"])
  assert.ok(app.names.includes("mcp__local_service__echo"))
  assert.match((await app.call("Skill", { skill: "local:demo" })).instructions, /plugin-skill-body/)
  assert.ok(app.extensions.names().includes("custom"))
  assert.equal(
    (await app.call("Skill", { skill: "check", args: "a b" })).instructions,
    "检查 a b / a / b"
  )
  await app.turn("x y", "check")
  assert.deepEqual(requests[0].tools.map((d) => d.function.name).sort(), ["Grep", "Read"])
  assert.match(requests[0].messages[0].content, /检查 x y/)
  assert.doesNotMatch(requests[0].messages[0].content, /plugin-skill-body|should-not-run/)
  await app.call("Agent", { name: "checker-1", subagent_type: "checker", prompt: "check" })
  assert.ok(!requests[1].tools.some((t) => t.function.name === "Write"))
  assert.match(requests[1].messages[0].content, /review-agent-prompt/)
  await app.call("Agent", { name: "local-1", subagent_type: "local:summary", prompt: "act" })
  assert.equal(requests[2].model, "different-model")
  assert.match(requests[2].messages[0].content, /plugin-agent-prompt/)
  await assert.rejects(app.call("Skill", { skill: "../custom" }), /找不到/)
  await assert.rejects(app.call("Agent", { prompt: "scan", subagent_type: "unknown" }), /找不到/)
})
test("全局与插件 Hooks 接收 JSON、修改输入后重新验证、显式拒绝和失败回调", async (t) => {
  const f = fresh(),
    plugin = join(f.folder, "hooks-test")
  const entry = String.raw`
import {appendFileSync,readFileSync} from "node:fs"
const v=JSON.parse(readFileSync(0,"utf8"))
const type=v.hook_event_name
appendFileSync("hook-log.txt",type+"\n")
if(type==="SessionStart")console.log("configured-hook-note")
if(type==="PreToolUse"){
  const target=v.tool_input.file_path
  if(target==="deny")console.log(JSON.stringify({hookSpecificOutput:{permissionDecision:"deny",permissionDecisionReason:"cannot change"}}))
  if(target==="rewrite")console.log(JSON.stringify({hookSpecificOutput:{updatedInput:{file_path:"result",content:"已更新"}}}))
  if(target==="escape")console.log(JSON.stringify({updatedInput:{file_path:"../forbidden",content:"no"}}))
  if(target==="invalid")console.log(JSON.stringify({updatedInput:{other:"no"}}))
}
`
  const path = file(f.project, "test-hook.mjs", entry)
  const hook = {
    type: "command",
    shell: windows ? "PowerShell" : "Bash",
    command: windows
      ? "& '" + process.execPath + "' '" + path + "'"
      : "'" + process.execPath + "' '" + path + "'",
  }
  const spec = [{ matcher: "Write", hooks: [hook] }]
  file(plugin, "plugin.json", { name: "hooks", hooks: "hooks/hooks.json" })
  file(plugin, "hooks/hooks.json", {
    hooks: {
      SessionStart: [hook],
      PostToolUse: spec,
      PostToolUseFailure: spec,
      SessionEnd: [hook],
    },
  })
  const { app, requests } = start(
    t,
    { hooks: { PreToolUse: spec, UserPromptSubmit: [hook], Stop: [hook] } },
    { plugins: [plugin] },
    f
  )
  await app.turn("check")
  assert.match(requests[0].messages[0].content, /configured-hook-note/)
  const write = (file_path) => app.call("Write", { file_path, content: "未改" })
  await write("rewrite")
  assert.equal(readFileSync(join(f.project, "result"), "utf8"), "已更新")
  await assert.rejects(write("deny"), /cannot change/)
  await assert.rejects(write("escape"), /范围/)
  await assert.rejects(write("invalid"), /必填/)
  await app.close()
  assert.ok(!existsSync(join(f.folder, "forbidden")))
  assert.ok(!existsSync(join(f.project, "deny")))
  const log = readFileSync(join(f.project, "hook-log.txt"), "utf8")
  assert.match(log, /SessionStart\nUserPromptSubmit\nStop\nPreToolUse\nPostToolUse\n/)
  assert.equal(log.match(/PostToolUseFailure/g).length, 3)
  assert.match(log, /SessionEnd/)
})
test("只读或禁用条件始终生效，项目扩展不能自行启动服务", async (t) => {
  const f = fresh(),
    log = join(f.folder, "disabled.log")
  const spec = { demo: { command: process.execPath, args: [fixtureFile, log] } }
  file(f.project, ".mcp.json", { mcpServers: spec })
  file(f.project, ".zscode/skills/example/SKILL.md", "Never run")
  const app = start(
    t,
    { mcpServers: spec, hooks: { SessionStart: [{ command: "echo unexpected" }] } },
    { restricted: true },
    f
  ).app
  await app.initialize()
  for (const name of [
    "Monitor",
    "Bash",
    "Memory",
    "Workflow",
    "Agent",
    "LSP",
    "TaskCreate",
    "McpTaskCheck",
    "ListMcpResourcesTool",
    "ReadMcpResourceTool",
  ])
    assert.ok(!app.names.includes(name))
  assert.ok(!app.extensions.names().includes("example"))
  assert.ok(!existsSync(log))
  const normal = start(t, {}, {}, f).app
  await normal.initialize()
  assert.ok(!existsSync(log))
  normal.setPlan()
  await assert.rejects(normal.call("Memory", { action: "add", text: "test" }), /不允许/)
  await assert.rejects(normal.call("LSP", { operation: "hover", filePath: "a.ts" }), /不允许/)
  assert.equal(
    (await normal.call("ToolSearch", { query: "select:Write,Agent,Bash" })).matches.length,
    0
  )
})

test("Monitor 通过真实回环 WebSocket 收到事件并能停止", async (t) => {
  const server = createServer()
  server.on("upgrade", (req, socket) => {
    const accept = createHash("sha1")
      .update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
      .digest("base64")
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: " +
        accept +
        "\r\n\r\n"
    )
    socket.write(Buffer.from([129, 2, 111, 107]))
    socket.on("data", () => socket.end(Buffer.from([136, 0])))
    socket.on("error", () => {})
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => server.close())
  const { app } = start(t)
  const job = await app.call("Monitor", {
    ws: { url: "ws://127.0.0.1:" + server.address().port },
    description: "ws",
    timeout_ms: 8000,
  })
  for (let i = 0; i < 50 && !app.tasks.get(job.id).output; i++) await wait(50)
  assert.match(app.tasks.get(job.id).output, /ok/)
  await app.call("TaskStop", { task_id: job.id })
  assert.equal(app.tasks.get(job.id).status, "stopped")
})
test("真实 CLI：项目技能进入模型请求，严格 MCP 与插件目录按参数加载", async (t) => {
  const f = fresh(),
    srv = await fixture(() => reply("CLI_OK"))
  t.after(() => srv.close())
  file(f.dir, "settings.json", {
    model: "fixture",
    baseURL: srv.url,
    mcpServers: { ignored: demo },
  })
  file(
    f.project,
    ".zscode/skills/summary/SKILL.md",
    "---\ndescription: 核查\n---\nlook at $ARGUMENTS"
  )
  const cfg = file(f.folder, "config.json", { mcpServers: { selected: demo } })
  const plugin = join(f.folder, "plugin")
  file(plugin, "plugin.json", { name: "p" })
  file(plugin, "skills/tag/SKILL.md", "tag-skill")
  const child = spawn(
    process.execPath,
    [
      join(ROOT, "src", "cli.ts"),
      "-p",
      "/summary CHANGE",
      "--output-format",
      "stream-json",
      "--strict-mcp-config",
      "--mcp-config",
      cfg,
      "--plugin-dir",
      plugin,
    ],
    {
      cwd: f.project,
      env: { ...f.env, ZSCODE_API_KEY: "test-storage-only" },
      windowsHide: true,
      timeout: 20000,
    }
  )
  let text = "",
    err = ""
  child.stdout.setEncoding("utf8").on("data", (s) => (text += s))
  child.stderr.setEncoding("utf8").on("data", (s) => (err += s))
  const [code] = await once(child, "close")
  assert.equal(code, 0, err + text)
  const frames = text
    .trim()
    .split(/\r?\n/)
    .map((l) => JSON.parse(l))
  assert.ok(frames[0].tools.includes("mcp__selected__echo"))
  assert.ok(!frames[0].tools.includes("mcp__ignored__echo"))
  assert.ok(frames[0].skills.includes("summary"))
  assert.ok(frames[0].skills.includes("p:tag"))
  assert.match(srv.requests[0].body.messages[0].content, /look at CHANGE/)
  assert.equal(frames.at(-1).result, "CLI_OK")
})

test("直接以规划模式启动时，只有用户确认退出后才连 MCP，二次切换不会重复启动", async (t) => {
  const f = fresh(),
    log = join(f.folder, "calls.log")
  const config = localConfig(f.dir, undefined, "plan")
  config.settings.mcpServers = { late: { ...demo, args: [fixtureFile, log] } }
  let accept = false
  const app = new Engine(config, f.project, {
    interactive: true,
    events: { confirm: async () => accept },
    complete: async () => reply("done"),
  })
  t.after(() => app.close())
  await app.initialize()
  assert.equal(app.plan, true)
  assert.equal(existsSync(log), false)
  await assert.rejects(app.togglePlan(), /未授权/)
  assert.equal(existsSync(log), false)
  accept = true
  await app.togglePlan()
  assert.ok(app.names.includes("mcp__late__echo"))
  await app.togglePlan()
  assert.equal(app.names.includes("mcp__late__echo"), false)
  await app.togglePlan()
  assert.equal(
    readFileSync(log, "utf8")
      .split("\n")
      .filter((x) => x === "initialize").length,
    1
  )
  assert.ok(app.names.includes("mcp__late__echo"))
})

test("退出规划时显式服务清单无效仍保持只读，修正后可以再试", async (t) => {
  const f = fresh(),
    cfg = join(f.folder, "servers.json")
  const app = new Engine(localConfig(f.dir, undefined, "plan"), f.project, {
    interactive: true,
    mcpConfigs: [cfg],
    events: { confirm: async () => true },
  })
  t.after(() => app.close())
  await app.initialize()
  await assert.rejects(app.togglePlan(), /MCP 配置/)
  assert.equal(app.plan, true)
  assert.ok(!app.names.includes("Write"))
  file(f.folder, "servers.json", { mcpServers: { now: demo } })
  await app.togglePlan()
  assert.ok(app.names.includes("mcp__now__echo"))
})

test("MCP 运行中刷新清单失败，停用旧定义，其余服务和下一轮仍可用", async (t) => {
  const { app, events, requests } = start(t, { mcpServers: { broken: demo, ok: demo } })
  const task = await app.call("mcp__broken__wait", {})
  await app.call("mcp__broken__echo", { text: "break-refresh" })
  assert.equal(await app.turn("继续"), "ok")
  const active = requests[0].tools.map((t) => t.function.name)
  assert.ok(!active.includes("mcp__broken__echo"))
  assert.ok(active.includes("mcp__ok__echo"))
  assert.ok(events.some((e) => e.type === "warning" && e.message.includes("broken")))
  assert.equal(app.mcp.list().find((s) => s.name === "broken").status, "error")
  assert.equal((await app.call("mcp__ok__echo", { text: "ok" })).content[0].text, "echo: ok")
  await assert.rejects(app.call("mcp__broken__echo", { text: "no" }), /找不到外部工具/)
  await assert.rejects(
    app.call("McpTaskCheck", { task_id: task.task_id }),
    /没有已连接的 MCP 服务 broken/
  )
  assert.equal(await app.turn("后续"), "ok")
})
