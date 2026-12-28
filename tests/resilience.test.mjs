import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { createServer } from "node:http"
import {
  existsSync,
  writeFileSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  lstatSync,
  utimesSync,
} from "node:fs"
import { dirname, join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { Engine, openSession, query } from "zscode"
import { ROOT } from "../src/config.ts"
import { locked } from "../src/state.ts"
import { fresh, reply, call, localConfig, gitTestRepo } from "./helpers.mjs"

function setup(t, opts = {}, f = fresh(), url) {
  const cfg = localConfig(f.dir, url, "bypassPermissions")
  const events = []
  const app = new Engine(cfg, f.project, {
    interactive: true,
    events: { event: (e) => events.push(e) },
    ...(!url ? { complete: async () => reply("ok") } : {}),
    ...opts,
  })
  t.after(() => app.close())
  return { f, app, events, cfg }
}

test("同一批读取交叠、写入后再读，以请求编号跟踪并按模型顺序配对", async (t) => {
  const calls = [
    call("Read", { file_path: "a" }),
    call("Read", { file_path: "b" }),
    call("Edit", { file_path: "a", old_string: "one", new_string: "three" }),
    call("Read", { file_path: "a" }),
    call("Glob", { pattern: "*" }),
  ]
  const { f, app, events } = setup(t, {
    complete: async ({ messages }) => {
      if (messages.at(-1).role !== "tool") return reply(null, calls)
      const results = messages.filter((m) => m.role === "tool")
      assert.deepEqual(
        results.map((r) => r.tool_call_id),
        calls.map((c) => c.id)
      )
      assert.match(results[0].content, /one/)
      assert.match(results[3].content, /three/)
      return reply("完成")
    },
  })
  writeFileSync(join(f.project, "a"), "one")
  writeFileSync(join(f.project, "b"), "two")
  await app.turn("按顺序检查和修改")
  const order = events.filter((e) => e.type.startsWith("tool_"))
  assert.equal(order.length, 10)
  assert.deepEqual(
    order.slice(0, 2).map((e) => e.type),
    ["tool_start", "tool_start"]
  )
  assert.equal(order[4].name, "Edit")
  assert.equal(order[5].type, "tool_end")
  for (const request of calls) {
    assert.deepEqual(
      order.filter((e) => e.requestId === request.id).map((e) => e.type),
      ["tool_start", "tool_end"]
    )
  }
})

test("长输出保存全文、恢复可查、分支独立且不持久化时不写入", async (t) => {
  const options = {
    complete: async ({ messages }) =>
      messages.at(-1).role === "tool"
        ? reply("done")
        : reply(null, [call("Bash", { command: "printf '%070000d' 7" })]),
  }
  const { f, app, events } = setup(t, options)
  await app.turn("生成测试输出")
  const id = events.find((e) => e.type === "long_output")?.id
  assert.ok(id)
  const old = app.record.id,
    full = app.output(id)
  assert.equal(JSON.parse(full).stdout.length, 70000)
  assert.match(app.record.messages.at(-2).content, new RegExp(id))
  assert.throws(() => app.output("../other"))
  const next = setup(t, {}, f).app
  await next.reset(old)
  assert.equal(next.output(id), full)
  const branch = await next.fork()
  assert.notEqual(branch, old)
  assert.equal(next.record.parent.id, old)
  await next.turn("新分支工作")
  assert.ok(!app.history.load(old).messages.some((m) => m.content === "新分支工作"))
  assert.ok(app.history.load(branch).messages.some((m) => m.content === "新分支工作"))
  assert.throws(() => next.output(id), /本会话/)
  const ephemeral = setup(t, { ...options, persist: false })
  await ephemeral.app.turn("一次性测试")
  assert.equal(
    ephemeral.events.some((e) => e.type === "long_output"),
    false
  )
  assert.equal(existsSync(join(ephemeral.f.dir, "sessions")), false)
})

test("默认预算下超过 36 万字自动分批压缩，摘要跨终端续用，早期原文保留", async (t) => {
  let summaries = 0
  const original = "EARLY-MARKER " + "旧记录".repeat(72000)
  const options = {
    complete: async ({ messages, tools }) => {
      if (!tools.length) {
        summaries++
        assert.match(messages.at(-1).content, /EARLY-MARKER/)
        assert.ok(messages.at(-1).content.length < 245000)
        return reply("摘要 EARLY-MARKER 已完成需求一")
      }
      assert.match(messages[1].content, /摘要 EARLY-MARKER/)
      assert.ok(JSON.stringify(messages).length < 220000)
      return reply("继续")
    },
  }
  const { f, app } = setup(t, options)
  app.record.messages = [
    { role: "user", content: original },
    { role: "assistant", content: "甲".repeat(150000) },
    { role: "user", content: "近期用户问题" },
    { role: "assistant", content: "近况" },
  ]
  app.history.save(app.record)
  await app.turn("完成任务")
  assert.equal(summaries, 2)
  const next = setup(t, options, f).app
  await next.reset(app.record.id)
  await next.turn("继续上一次任务")
  assert.equal(summaries, 2)
  assert.equal(next.record.messages[0].content, original)
})

async function service(t, handle) {
  let count = 0
  const server = createServer(async (req, res) => {
    let data = ""
    for await (const part of req) data += part
    handle(res, ++count, JSON.parse(data))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  return { url: "http://127.0.0.1:" + server.address().port, count: () => count }
}
test("HTTP 503 仅重试模型请求，写文件只执行一次，400 不重试", async (t) => {
  const received = []
  const remote = await service(t, (res, i, body) => {
    received.push(body)
    if (i === 2 || i === 4) {
      res.writeHead(i === 2 ? 503 : 400, { "Retry-After": "0" })
      res.end()
      return
    }
    const action = call("Write", { file_path: "result.txt", content: "one" })
    res.writeHead(200, { "Content-Type": "application/json" })
    res.end(
      JSON.stringify({
        choices: [
          {
            finish_reason: i === 1 ? "tool_calls" : "stop",
            message: i === 1 ? reply(null, [action]).message : reply("done").message,
          },
        ],
      })
    )
  })
  const { app, events, f } = setup(t, {}, fresh(), remote.url)
  assert.equal(await app.turn("创建文件"), "done")
  assert.equal(remote.count(), 3)
  assert.deepEqual(received[1], received[2])
  assert.equal(events.filter((e) => e.name === "Write" && e.type === "tool_start").length, 1)
  assert.equal(readFileSync(join(f.project, "result.txt"), "utf8"), "one")
  await assert.rejects(app.turn("无效请求"), /HTTP 400/)
  assert.equal(remote.count(), 4)
})
test("流式响应取消或半途断线不触发未完成的工具调用，之后可以继续", async (t) => {
  let start
  const first = new Promise((r) => (start = r))
  const remote = await service(t, (res, i) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" })
    if (i === 3) {
      res.end(
        'data: {"choices":[{"delta":{"content":"已恢复"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
      )
      return
    }
    const delta = {
      content: "传输中",
      tool_calls: [call("Write", { file_path: "missing", content: "no" })],
    }
    res.write("data: " + JSON.stringify({ choices: [{ delta }] }) + "\n\n")
    if (i === 2) res.end()
  })
  const { app, f } = setup(t, { events: { text: () => start() } }, fresh(), remote.url)
  const pending = app.turn("测试取消")
  await first
  app.cancel()
  await assert.rejects(pending)
  await assert.rejects(app.turn("测试断线"), /中断/)
  assert.equal(remote.count(), 2)
  const prior = app.history.load(app.record.id)
  assert.equal(
    prior.messages.filter((m) => m.content?.includes("回复未完成") && m.content.includes("传输中"))
      .length,
    2
  )
  assert.equal(
    prior.messages.some((m) => m.tool_calls?.length),
    false
  )
  assert.equal(existsSync(join(f.project, "missing")), false)
  assert.equal(await app.turn("测试恢复"), "已恢复")
  assert.deepEqual(
    app.record.turns.map((t) => t.status),
    ["interrupted", "interrupted", "completed"]
  )
})

test("续聊旧副本不能覆盖另一终端已完成的子任务", async (t) => {
  const { f, app } = setup(t)
  await app.turn("初始化")
  await app.call("Agent", { name: "甲", prompt: "第一个问题" })
  const other = setup(t, {}, f).app
  await other.reset(app.record.id)
  await app.call("SendMessage", { to: "甲", message: "最新问题" })
  await assert.rejects(other.call("SendMessage", { to: "甲", message: "过时问题" }), /其他终端更新/)
  await other.reset(app.record.id)
  assert.equal(other.tasks.get("甲").messages.at(-2).content, "最新问题")
  await other.call("SendMessage", { to: "甲", message: "新的追问" })
  assert.equal(other.tasks.get("甲").messages.at(-2).content, "新的追问")
})

test("后台助手有序接收追加消息，前台可查、可取消，消息不能扩大权限", async (t) => {
  let allow
  const hold = new Promise((resolve) => (allow = resolve))
  const { app } = setup(t, {
    complete: async ({ messages, tools }) => {
      assert.ok(!tools.some((d) => d.function.name === "Write"))
      if (messages.length === 2) await hold
      return reply("处理 " + messages.at(-1).content)
    },
  })
  const rec = await app.call("Agent", { prompt: "第一条", run_in_background: true })
  const worker = app.tasks.get(rec.id)
  await assert.rejects(app.call("SendMessage", { to: rec.id, message: "冲突" }), /空闲/)
  for (const message of ["第二条", "第三条"]) {
    const queued = await app.call("SendMessage", { to: rec.id, message, notify_when_idle: true })
    assert.equal(queued.status, "queued")
  }
  allow()
  assert.equal(await worker.done, "处理 第三条")
  assert.deepEqual(
    worker.messages.filter((m) => m.role === "user").map((m) => m.content),
    ["第一条", "第二条", "第三条"]
  )
  assert.ok(app.pending().join("").includes("第三条"))
})

test("未命名的自定义子助手按角色跨会话学习，其他角色与禁用记忆的请求不读取", async (t) => {
  const f = fresh()
  mkdirSync(join(f.dir, "agents"))
  writeFileSync(
    join(f.dir, "agents", "keeper.md"),
    "---\nname: keeper\nmemory: project\ntools: Read,Memory\n---\n维护本项目的约定"
  )
  const first = setup(
    t,
    {
      complete: async ({ messages }) =>
        messages.at(-1).role === "tool"
          ? reply("ok")
          : reply(null, [call("Memory", { action: "add", text: "交付前执行 verify-omega" })]),
    },
    f
  )
  await first.app.call("Agent", { prompt: "记录约定", subagent_type: "keeper" })
  let system = ""
  const inspect = {
    complete: async (req) => {
      system = req.messages[0].content
      return reply("ok")
    },
  }
  const next = setup(t, inspect, f).app
  await next.call("Agent", { prompt: "回想约定", subagent_type: "keeper" })
  assert.match(system, /verify-omega/)
  await next.call("Agent", { prompt: "回想约定", subagent_type: "Explore" })
  assert.doesNotMatch(system, /verify-omega/)
  await next.turn("我偏好回答用词简洁")
  const blocked = setup(t, { ...inspect, denied: ["Memory"] }, f).app
  await blocked.turn("我偏好用两空格")
  assert.doesNotMatch(system, /回答用词简洁/)
  assert.equal(blocked.memory.list("user").length, 1)
})

test("模型在一轮中调用只读技能，后面的写入立即受限，下一轮权限复原", async (t) => {
  let turns = 0
  const { app, f } = setup(t, {
    complete: async (req) => {
      if (!turns++)
        return reply(null, [
          call("Skill", { skill: "code-review" }),
          call("Write", { file_path: "blocked.txt", content: "no" }),
        ])
      if (turns === 2) {
        assert.match(req.messages.at(-1).content, /不允许 Write/)
        assert.ok(!req.tools.some((d) => d.function.name === "Write"))
      }
      return reply("ok")
    },
  })
  await app.turn("检查变更")
  assert.equal(existsSync(join(f.project, "blocked.txt")), false)
  await app.call("Write", { file_path: "allowed", content: "yes" })
  assert.equal(readFileSync(join(f.project, "allowed"), "utf8"), "yes")
})

test("多个进程从相同版本同时编辑同一文件，只有一个成功写入且可回退", async (t) => {
  const { f } = setup(t)
  writeFileSync(join(f.project, "shared.txt"), "base")
  const children = [1, 2, 3].map((i) => {
    const code = [
      'import {Engine} from "./src/engine.ts"',
      'import {loadConfig} from "./src/config.ts"',
      "const [root,content]=process.argv.slice(1)",
      'const app=new Engine(loadConfig({permissionMode:"default"}),root,{events:{confirm:async()=>{process.stdout.write("ready\\n");await new Promise(r=>process.stdin.once("data",r));return true}}})',
      'await app.call("Read",{file_path:"shared.txt"})',
      'try{await app.call("Write",{file_path:"shared.txt",content});console.log("written",app.record.id)}catch(e){console.log("conflict",e.message)}',
      "await app.close();process.stdin.pause()",
    ].join("\n")
    const child = spawn(
      process.execPath,
      ["--input-type=module", "-e", code, f.project, "new " + i],
      { env: f.env, cwd: ROOT, windowsHide: true }
    )
    t.after(() => {
      if (child.exitCode === null) child.kill()
    })
    let out = ""
    child.stdout.on("data", (part) => (out += part))
    child.stderr.on("data", (part) => (out += part))
    const closed = once(child, "close").then(() => out)
    return {
      child,
      ready: Promise.race([
        once(child.stdout, "data"),
        closed.then((s) => {
          throw Error(s)
        }),
      ]),
      closed,
    }
  })
  await Promise.all(children.map((c) => c.ready))
  for (const c of children) c.child.stdin.end("go")
  const results = await Promise.all(children.map((c) => c.closed))
  const success = results.filter((s) => s.includes("written"))
  assert.equal(success.length, 1, results.join("\n"))
  assert.equal(
    results.filter((s) => s.includes("冲突") || s.includes("需") || s.includes("变化")).length,
    2
  )
  assert.match(readFileSync(join(f.project, "shared.txt"), "utf8"), /^new [1-3]$/)
  const app = setup(t, {}, f).app
  const { Checkpoints } = await import("../src/checkpoints.ts")
  const points = new Checkpoints(f.dir, success[0].trim().split(" ").at(-1), true)
  const [checkpoint] = points.list(app.root)
  points.rewind(app.files, checkpoint.id)
  assert.equal(readFileSync(join(f.project, "shared.txt"), "utf8"), "base")
})

test("意外终止时已过期的独占锁可恢复，异常执行会释放锁", () => {
  const f = fresh(),
    path = join(f.dir, "state")
  writeFileSync(path + ".lock", "0 abandoned")
  const time = new Date(Date.now() - 5000)
  utimesSync(path + ".lock", time, time)
  assert.equal(
    locked(path, () => 42),
    42
  )
  assert.throws(
    () =>
      locked(path, () => {
        throw Error("fixture")
      }),
    /fixture/
  )
  assert.equal(existsSync(path + ".lock"), false)
})

const worktreeRoot = process.env.ZSCODE_TEST_WORKTREE_ROOT
test(
  "隔离子助手切换到登记的 Git 工作树，续聊重新核验，拒绝移除外部工作树",
  { skip: !worktreeRoot },
  async (t) => {
    const f = fresh(),
      git = await gitTestRepo(f.project, worktreeRoot)
    let received = ""
    const options = {
      complete: async ({ messages }) => {
        received = messages[0].content
        return reply("隔离完成")
      },
    }
    const { app } = setup(t, options, f)
    await app.turn("建立会话")
    const child = await app.call("Agent", { isolation: "worktree", prompt: "检查文件" })
    const target = child.worktree
    assert.ok(target)
    assert.equal(dirname(realpathSync.native(target)), resolve(worktreeRoot))
    assert.equal(realpathSync.native(target), target)
    assert.equal(lstatSync(target).isSymbolicLink(), false)
    assert.equal(target, join(worktreeRoot, "agent-" + child.id))
    try {
      assert.ok(received.includes(target))
      assert.notEqual(app.root, target)
      const next = setup(t, options, f).app
      await next.reset(app.record.id)
      await next.call("SendMessage", { to: child.id, message: "继续" })
      assert.ok(received.includes(target))
      await app.call("EnterWorktree", { path: target })
      await assert.rejects(app.call("ExitWorktree", { action: "remove" }))
      assert.ok(existsSync(target))
      await app.call("ExitWorktree", { action: "keep" })
    } finally {
      assert.equal(realpathSync.native(target), join(resolve(worktreeRoot), "agent-" + child.id))
      assert.equal((await git("-C", target, "status", "--porcelain", "--ignored")).trim(), "")
      await git("worktree", "remove", "--", target)
    }
    await assert.rejects(app.call("SendMessage", { to: child.id, message: "不应重建" }))
    assert.equal(existsSync(target), false)
  }
)

test("SDK 单次请求、接续多轮、禁用项与取消信号", async (t) => {
  const f = fresh(),
    config = localConfig(f.dir)
  const options = { cwd: f.project, config, tools: ["Read"], complete: async () => reply("第一次") }
  const result = await query("起点", options)
  assert.equal(result.text, "第一次")
  assert.equal(result.usage.input, 7)
  const app = await openSession({ ...options, resume: result.sessionId })
  t.after(() => app.close())
  assert.equal(app.record.messages[0].content, "起点")
  await assert.rejects(app.call("Write", { file_path: "a", content: "b" }), /不允许/)
  await app.turn("第二次")
  assert.equal(app.record.input, 14)
  await assert.rejects(query("取消", { ...options, signal: AbortSignal.abort() }), {
    name: "AbortError",
  })
  await assert.rejects(openSession({ ...options, model: "duplicate" }), /传入 config/)
})

test("直接启动工作流也保存可恢复会话，串行可写子助手异常禁止自动重放", async (t) => {
  const { f, app } = setup(t, {
    complete: async () => {
      throw Error("助手中断")
    },
  })
  writeFileSync(
    join(f.project, "工程 步骤.json"),
    JSON.stringify({ steps: [{ tool: "Write", args: { file_path: "summary", content: "one" } }] })
  )
  const result = await app.runWorkflow({ scriptPath: "工程 步骤.json" })
  assert.equal(readFileSync(join(f.project, "summary"), "utf8"), "one")
  assert.equal(app.history.load(app.record.id).turns.at(-1).status, "completed")
  const next = setup(t, {}, f).app
  await next.reset(app.record.id)
  assert.equal((await next.resumeWorkflow(result[0].runId))[0].result.changed, true)
  await assert.rejects(
    app.runWorkflow({ steps: [{ tool: "Agent", args: JSON.stringify({ prompt: "写入前中断" }) }] }),
    /助手中断/
  )
  const broken = app.workflows.list(app.root).find((t) => t.status === "interrupted")
  assert.ok(broken)
  await assert.rejects(app.resumeWorkflow(broken.id), /不自动重放/)
  assert.equal(app.record.turns.at(-1).status, "interrupted")
  assert.equal(app.calls, 0)
})

test("后台助手结束后用量合入最新会话，另一终端新增的对话及缓存用量不丢失", async (t) => {
  const gate = Promise.withResolvers()
  const { app, f, cfg } = setup(t, {
    complete: async ({ model }) => {
      if (model === "helper") await gate.promise
      return { ...reply("完成"), cached: 3 }
    },
  })
  cfg.settings.pricing = {
    currency: "CNY",
    models: {
      fixture: { input: 4, cachedInput: 1, output: 8 },
      helper: { input: 2, cachedInput: 1, output: 10 },
    },
  }
  await app.turn("第一项")
  const rec = await app.call("Agent", {
    model: "helper",
    run_in_background: true,
    prompt: "延迟完成",
  })
  const second = setup(t, {}, f).app
  await second.reset(app.record.id)
  await second.turn("另一终端新增")
  gate.resolve()
  await app.tasks.get(rec.id).done
  await app.reset(app.record.id)
  assert.equal(app.record.input, 21)
  assert.equal(app.record.output, 3)
  assert.match(JSON.stringify(app.record.messages), /另一终端新增/)
  assert.deepEqual(app.record.meters, [
    { model: "fixture", input: 14, output: 2, cached: 3 },
    { model: "helper", input: 7, output: 1, cached: 3 },
  ])
  assert.equal(app.estimatedCost.currency, "CNY")
  assert.ok(Math.abs(app.estimatedCost.amount - 84e-6) < 1e-10)
  delete cfg.settings.pricing.models.helper
  assert.equal(app.estimatedCost, undefined)
})
test("按响应读取命中缓存的输入，不计入两次，也不伪造未定价的成本", async (t) => {
  const remote = await service(t, (res, i) => {
    res.writeHead(200, { "Content-Type": "application/json" })
    res.end(
      JSON.stringify({
        usage: {
          prompt_tokens: 30,
          completion_tokens: 2,
          ...(i === 1
            ? { prompt_cache_hit_tokens: 20 }
            : { prompt_tokens_details: { cached_tokens: 8 } }),
        },
        choices: [{ finish_reason: "stop", message: reply("ok").message }],
      })
    )
  })
  const { app, cfg } = setup(t, {}, fresh(), remote.url)
  await app.turn("测试命中")
  await app.turn("测试明细")
  assert.equal(app.estimatedCost, undefined)
  assert.deepEqual(app.record.meters, [{ model: "fixture", cached: 28, input: 60, output: 4 }])
  cfg.settings.pricing = {
    currency: "USD",
    models: { fixture: { input: 2, output: 5, cachedInput: 1 } },
  }
  assert.equal(app.estimatedCost.amount, 112e-6)
})
test("子助手可选复制父对话文本，但不复制工具与图片，主题资料按子任务检索", async (t) => {
  const seen = []
  const { app } = setup(t, {
    complete: async ({ messages }) => {
      seen.push(messages)
      return reply("ok")
    },
  })
  app.memory.edit("project", "add", "保存条目 topic-42.md")
  writeFileSync(join(dirname(app.memory.index("project")), "topic-42.md"), "子助手主题资料已命中")
  await app.turn("项目代号月亮")
  app.record.messages.push(reply(null, [call("Read", { file_path: "a" })]).message)
  app.record.messages.push({ role: "tool", tool_call_id: "last", content: "不复制的内容" })
  const agent = await app.call("Agent", {
    prompt: "查询 topic-42",
    context: "fork",
    subagent_type: "Explore",
  })
  assert.match(seen.at(-1)[0].content, /子助手主题资料已命中/)
  assert.equal(seen.at(-1)[1].content, "项目代号月亮")
  assert.equal(app.tasks.get(agent.id).parent.id, app.record.id)
  assert.doesNotMatch(JSON.stringify(seen.at(-1)), /不复制的内容|tool_call_id/)
  await app.call("Agent", { prompt: "独立处理" })
  assert.doesNotMatch(JSON.stringify(seen.at(-1)), /项目代号月亮|子助手主题资料已命中/)
})

test("写入后持续 HTTP 500，重启仍保留结果和检查点，拒绝异常终止的工具响应", async (t) => {
  const remote = await service(t, (res, i) => {
    if (i > 1 && i <= 4) {
      res.writeHead(500, { "Retry-After": "0" })
      res.end()
      return
    }
    const action = call("Write", {
      file_path: i === 1 ? "keep.txt" : "not-created",
      content: "once",
    })
    res.writeHead(200, { "Content-Type": "application/json" })
    res.end(
      JSON.stringify({
        choices: [
          {
            finish_reason: i === 1 ? "tool_calls" : "content_filter",
            message: reply(null, [action]).message,
          },
        ],
      })
    )
  })
  const { app, f, events } = setup(t, {}, fresh(), remote.url)
  await assert.rejects(app.turn("写文件并确认"), /HTTP 500/)
  assert.equal(remote.count(), 4)
  assert.equal(events.filter((e) => e.type === "tool_end" && e.ok && e.name === "Write").length, 1)
  const restored = setup(t, {}, f, remote.url).app
  await restored.reset(app.record.id)
  assert.equal(restored.record.turns.at(-1).status, "interrupted")
  assert.equal(JSON.parse(restored.record.messages.at(-1).content).path, "keep.txt")
  assert.equal(readFileSync(join(f.project, "keep.txt"), "utf8"), "once")
  assert.equal(restored.checkpoints.list(restored.root).length, 1)
  await assert.rejects(restored.turn("检查"), /未正常结束/)
  assert.ok(!existsSync(join(f.project, "not-created")))
})

test("后台与并行助手改由前台追问或恢复会话后，不能获得写入与命令工具", async (t) => {
  const { app, f } = setup(t)
  await app.turn("准备")
  const background = await app.call("Agent", {
    prompt: "只读整理",
    name: "past",
    run_in_background: true,
  })
  await app.tasks.get(background.id).done
  await app.runWorkflow({
    steps: [{ tool: "Agent", parallel: true, args: { name: "graph", prompt: "只读分析" } }],
  })
  assert.equal(app.tasks.get("past").readOnly, true)
  assert.equal(app.tasks.get("graph").readOnly, true)
  const seen = []
  const other = setup(
    t,
    {
      complete: async ({ tools }) => {
        seen.push(tools.map((t) => t.function.name))
        return reply("ok")
      },
    },
    f
  ).app
  await other.reset(app.record.id)
  for (const to of ["past", "graph"]) await other.call("SendMessage", { to, message: "继续分析" })
  assert.equal(seen.length, 2)
  for (const list of seen) {
    assert.ok(list.includes("Read"))
    assert.ok(!list.some((n) => ["Write", "Edit", "PowerShell", "Bash", "Memory"].includes(n)))
  }
  await other.call("Agent", { prompt: "常规任务" })
  assert.ok(seen.at(-1).includes("Write"))
})

test("子助手自动摘要保持该角色的模型与用量归属，主会话用量单独统计", async (t) => {
  const seen = []
  const { app, cfg } = setup(t, {
    complete: async (req) => {
      seen.push({ model: req.model, summary: !req.tools.length })
      return reply(req.tools.length ? "普通回答" : "摘要")
    },
  })
  cfg.settings.autoCompactChars = 4000
  await app.turn("开始")
  const rec = await app.call("Agent", { prompt: "早先资料".repeat(830), model: "alternate-model" })
  await app.call("SendMessage", { to: rec.id, message: "再继续" })
  assert.ok(seen.some((s) => s.summary))
  assert.ok(seen.slice(1).every((s) => s.model === "alternate-model"))
  const meter = app.history.load(app.record.id).meters
  assert.equal(meter.find((x) => x.model === "alternate-model").input, (seen.length - 1) * 7)
  assert.equal(meter.find((x) => x.model === "fixture").input, 7)
})

test("完整 JSON 里缺少结束标识的工具不会执行，也拒绝只声明调用但无工具的响应", async (t) => {
  const remote = await service(t, (res, i) => {
    const item = call("Write", { file_path: "unwanted", content: "refuse" })
    res.writeHead(200, { "Content-Type": "application/json" })
    res.end(
      JSON.stringify({
        choices: [
          i === 1
            ? { message: reply(null, [item]).message }
            : { finish_reason: "tool_calls", message: reply("not done").message },
        ],
      })
    )
  })
  const { app, f } = setup(t, {}, fresh(), remote.url)
  await assert.rejects(app.turn("第一次"), /中断/)
  await assert.rejects(app.turn("第二次"), /工具请求/)
  assert.ok(!existsSync(join(f.project, "unwanted")))
})
