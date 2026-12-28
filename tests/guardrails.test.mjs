import { test } from "node:test"
import assert from "node:assert/strict"
import { join } from "node:path"
import { existsSync, writeFileSync, mkdirSync, readFileSync } from "node:fs"
import { Engine } from "../src/engine.ts"
import { fresh, localConfig, call, reply } from "./helpers.mjs"

test("从上级启动时排除用户配置及私人目录，公开项目仍可搜索", async (t) => {
  const f = fresh()
  const privateDir = join(f.project, "我的设置[1]")
  mkdirSync(privateDir)
  const cfg = localConfig(privateDir)
  const app = new Engine(cfg, f.project, { interactive: true })
  t.after(() => app.close())
  for (const d of [".aws", ".ssh", ".other-app", ".zscode", ".kube", ".azure"]) {
    mkdirSync(join(f.project, d))
    writeFileSync(join(f.project, d, "check.txt"), "ZS_PRIVATE_VALUE")
    await assert.rejects(app.call("Read", { file_path: join(d, "check.txt") }), /项目范围/)
  }
  writeFileSync(join(privateDir, "note.txt"), "ZS_PRIVATE_VALUE")
  writeFileSync(join(f.project, ".other-app.json"), "ZS_PRIVATE_VALUE")
  await assert.rejects(app.call("Read", { file_path: "我的设置[1]/note.txt" }), /项目范围/)
  writeFileSync(join(f.project, "public.txt"), "Public notes")
  assert.deepEqual((await app.call("Grep", { pattern: "ZS_PRIVATE_VALUE", glob: "**/*" })).matches, [])
  const files = await app.call("Glob", { pattern: "**/*" })
  assert.equal(files.matches.length, 1)
  assert.match(files.matches[0], /public\.txt/)
})
test("摘要只收文字，模型返回工具请求也不会执行，旧会话与规划权限不变", async (t) => {
  const f = fresh(),
    cfg = localConfig(f.dir, "http://127.0.0.1:1", "auto")
  let n = 0
  const engine = new Engine(cfg, f.project, {
    interactive: true,
    complete: async ({ messages, tools }) => {
      assert.ok(messages[0].content.includes(cfg.rules))
      if (!n++) return reply("初次作答")
      assert.deepEqual(tools, [])
      if (n === 2)
        return reply(null, [call("Write", { file_path: "should-not-exist", content: "bad" })])
      return reply("摘要就绪")
    },
  })
  t.after(() => engine.close())
  await engine.turn("任务一")
  const id = engine.record.id
  const file = join(engine.history.folder, id + ".json")
  const before = readFileSync(file, "utf8")
  await assert.rejects(engine.summarize(), /文字摘要/)
  assert.equal(engine.record.id, id)
  assert.equal(existsSync(join(f.project, "should-not-exist")), false)
  engine.setPlan()
  await engine.summarize()
  assert.notEqual(engine.record.id, id)
  assert.equal(engine.record.messages.at(-1).content, "摘要就绪")
  assert.equal(engine.plan, true)
  assert.equal(readFileSync(file, "utf8"), before)
})
test("确认期间内容变化时停止，不覆盖外部写入", async (t) => {
  const f = fresh(),
    cfg = localConfig(f.dir),
    target = join(f.project, "case.txt")
  writeFileSync(target, "first")
  const engine = new Engine(cfg, f.project, {
    interactive: true,
    events: {
      confirm: async () => {
        writeFileSync(target, "keep this version")
        return true
      },
    },
  })
  t.after(() => engine.close())
  await engine.call("Read", { file_path: "case.txt" })
  await assert.rejects(engine.call("Write", { file_path: "case.txt", content: "next" }), /变化/)
  assert.equal(readFileSync(target, "utf8"), "keep this version")
})
test("后台子助手只读，运行中拒绝重复派发，支持停止和状态查询", async (t) => {
  const f = fresh(),
    cfg = localConfig(f.dir, "http://127.0.0.1:1", "auto")
  let entered
  const ready = new Promise((resolve) => (entered = resolve))
  const engine = new Engine(cfg, f.project, {
    interactive: true,
    complete: async ({ tools, signal }) => {
      assert.equal(
        tools.some((tool) => ["Write", "PowerShell", "Workflow", "Agent"].includes(tool.function.name)),
        false
      )
      entered()
      return new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), { once: true })
      )
    },
  })
  t.after(() => engine.close())
  const job = await engine.call("Agent", { name: "测试中断", prompt: "等待", run_in_background: true })
  await ready
  await assert.rejects(engine.call("SendMessage", { to: job.id, message: "冲突" }), /空闲/)
  assert.equal((await engine.call("TaskStop", { task_id: job.id })).status, "stopped")
  assert.equal((await engine.call("ListAgents", {}))[0].status, "stopped")
  await assert.rejects(engine.call("TaskStop", { task_id: job.id }), /已经结束/)
})
test("退出切换会话时清空会话内的计时记录，切换工作树前拦截未完任务", async (t) => {
  const f = fresh(),
    cfg = localConfig(f.dir)
  const engine = new Engine(cfg, f.project, {
    interactive: true,
    events: { confirm: async () => true },
    now: () => 100,
  })
  t.after(() => engine.close())
  await engine.call("ScheduleWakeup", { delay_seconds: 2, prompt: "测试回调" })
  await assert.rejects(engine.call("EnterWorktree", { name: "notcreated" }), /定时任务/)
  await engine.reset()
  assert.deepEqual(engine.scheduler.due(2500), [])
})
test("审查时真实拦截写请求，正常任务恢复原来的工具集", async (t) => {
  const f = fresh(),
    cfg = localConfig(f.dir, "http://127.0.0.1:1", "auto")
  let turns = 0
  const engine = new Engine(cfg, f.project, {
    interactive: true,
    complete: async ({ messages, tools }) => {
      const available = tools.map((d) => d.function.name)
      if (++turns <= 2) {
        assert.ok(
          !available.includes("Write") &&
            !available.includes("PowerShell") &&
            !available.includes("Agent")
        )
        if (turns === 1)
          return reply(null, [call("Write", { file_path: "forbidden.txt", content: "bad" })])
        assert.match(messages.at(-1).content, /不允许/)
        return reply("只读完成")
      }
      assert.ok(available.includes("Write") && available.includes("PowerShell"))
      return reply("权限恢复")
    },
  })
  t.after(() => engine.close())
  assert.equal(await engine.turn("请审查", "code-review"), "只读完成")
  assert.equal(existsSync(join(f.project, "forbidden.txt")), false)
  assert.equal(await engine.turn("继续"), "权限恢复")
})
