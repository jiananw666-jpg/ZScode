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
  assert.deepEqual(
    (await app.call("Grep", { pattern: "ZS_PRIVATE_VALUE", glob: "**/*" })).matches,
    []
  )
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
        tools.some((tool) =>
          ["Write", "PowerShell", "Workflow", "Agent"].includes(tool.function.name)
        ),
        false
      )
      entered()
      return new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), { once: true })
      )
    },
  })
  t.after(() => engine.close())
  const job = await engine.call("Agent", {
    name: "测试中断",
    prompt: "等待",
    run_in_background: true,
  })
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

test("自动审批执行项目编辑、实际 Git 查询、只读命令和显式 Node 单测，未弹确认", async (t) => {
  const f = fresh(),
    cfg = localConfig(f.dir, "http://127.0.0.1:1", "auto")
  const requests = []
  const app = new Engine(cfg, f.project, {
    interactive: true,
    events: {
      confirm: async (kind, detail) => {
        requests.push([kind, detail])
        return false
      },
    },
  })
  t.after(() => app.close())
  const { bin } = await import("../src/config.ts")
  const { execute } = await import("../src/process.ts")
  const init = await execute(bin.git, ["init", "-b", "main"], f.project, AbortSignal.timeout(15000))
  assert.equal(init.exitCode, 0, init.stderr)
  const value = "含空格的资料 hello.txt"
  await app.call("Write", { file_path: value, content: "试读数据" })
  await app.call("Read", { file_path: value })
  await app.call("Edit", { file_path: value, old_string: "数据", new_string: "成功" })
  const run = async (command) => (await app.call("PowerShell", { command })).stdout
  assert.equal(await run('Get-Content -LiteralPath "' + value + '" -Raw'), "试读成功")
  assert.equal(await run("Test-Path -Path '" + value + "'"), "True")
  assert.match(await run("Get-ChildItem -File -Name"), /hello.txt/)
  assert.match(await run("git status --short"), /\?\? /)
  assert.equal(await run("git diff --stat"), "")
  assert.match(await run("node --version"), /^v\d+/)
  writeFileSync(
    join(f.project, "check.test.mjs"),
    'import test from "node:test"\nimport assert from "node:assert/strict"\ntest("AUTO_OK",()=>assert.equal(2+2,4))'
  )
  assert.equal(await run("node --check check.test.mjs"), "")
  assert.match(await run("node --test check.test.mjs"), /AUTO_OK/)
  assert.deepEqual(requests, [])
})
test("目录列表允许 -Force 和属性投影，脚本、额外管道与越界路径仍需审批", async (t) => {
  const f = fresh()
  const cfg = localConfig(f.dir, "http://127.0.0.1:1", "auto")
  let prompts = 0
  const app = new Engine(cfg, f.project, {
    interactive: true,
    events: {
      confirm: async () => {
        prompts++
        return false
      },
    },
  })
  t.after(() => app.close())
  writeFileSync(join(f.project, "项目说明.txt"), "仅列文件名，不输出内容")
  const run = (command) => app.call("PowerShell", { command })
  for (const command of [
    "Get-ChildItem -Force | Select-Object Mode,Name",
    "get-childitem . -force|select-object -Property Name, Length, LastWriteTime",
    "Get-ChildItem -Name -Force",
  ]) {
    const { stdout } = await run(command)
    assert.match(stdout, /项目说明\.txt/)
    assert.doesNotMatch(stdout, /仅列文件名/)
  }
  assert.equal(prompts, 0)
  const blocked = [
    "Get-ChildItem ../ | Select-Object Name",
    "Get-ChildItem -Force | Select-Object Mode,Name | Out-File bad.txt",
    "Get-ChildItem -Force | Select-Object Name; Get-Date",
    "Get-ChildItem -Force | Select-Object @{Name='X';Expression={Get-Date}}",
    "Get-ChildItem -Force | Select-Object Name\nGet-Date",
    "Get-ChildItem -Force | Select-Object -ExpandProperty Target",
    "Get-ChildItem -Force | Select-Object Name,Secret",
    "Get-Content 项目说明.txt | Select-Object Name",
  ]
  for (const command of blocked) await assert.rejects(run(command), /未授权/, command)
  assert.equal(prompts, blocked.length)
  assert.equal(existsSync(join(f.project, "bad.txt")), false)
})
test("免确认适用脚本、文件和会话任务，显式禁用、路径检查与只读模式仍有效", async (t) => {
  const f = fresh()
  const cfg = localConfig(f.dir, "http://127.0.0.1:1", "bypassPermissions")
  let prompts = 0
  const app = new Engine(cfg, f.project, {
    interactive: true,
    denied: ["WebSearch"],
    events: {
      confirm: async () => {
        prompts++
        return false
      },
      ask: async () => "中文",
    },
  })
  t.after(() => app.close())
  const run = (command) => app.call("PowerShell", { command })
  await app.call("Write", { file_path: "one.txt", content: "test" })
  assert.match((await run("Get-ChildItem -Force | Select-Object Mode,Name")).stdout, /one\.txt/)
  await run("Set-Content -LiteralPath two.txt -Value ok; Remove-Item -LiteralPath one.txt")
  assert.equal(existsSync(join(f.project, "one.txt")), false)
  assert.equal(readFileSync(join(f.project, "two.txt"), "utf8").trim(), "ok")
  await assert.rejects(app.call("Read", { file_path: "../denied.txt" }), /项目范围/)
  await assert.rejects(app.call("WebSearch", { query: "test" }), /不允许/)
  const a = await app.call("ScheduleWakeup", { delay_seconds: 60, reason: "test" })
  await app.call("CronDelete", { id: a.id })
  assert.equal(
    (await app.call("AskUserQuestion", { question: "用什么语言？" })).answers[0].answer,
    "中文"
  )
  await app.togglePlan()
  await assert.rejects(run("Get-Location"), /不允许/)
  await assert.rejects(app.call("ExitPlanMode", { plan: "完成" }), /只读规划/)
  await app.togglePlan()
  assert.equal(app.mode, "bypassPermissions")
  await app.reset()
  assert.equal(app.mode, "bypassPermissions")
  assert.equal(prompts, 0)
})
test("自动审批遇到越界读、删除、联网、写重定向、拼接和未知脚本仍需确认", async (t) => {
  const f = fresh(),
    cfg = localConfig(f.dir, "http://127.0.0.1:1", "auto")
  let count = 0
  const app = new Engine(cfg, f.project, {
    interactive: true,
    events: {
      confirm: async () => {
        count++
        return false
      },
    },
  })
  t.after(() => app.close())
  const file = join(f.project, "keep.txt")
  writeFileSync(file, "must stay")
  const commands = [
    "Remove-Item -LiteralPath keep.txt",
    "Get-Content ../unrelated.txt",
    "Get-Content .zscode/settings.json",
    "Get-Content keep.txt | Out-File temp.txt",
    "Write-Output hello > temp.txt",
    "Get-Item keep.txt; Write-Output test",
    "Get-ChildItem\nGet-Location",
    "git push",
    "git diff --stat --output=outside",
    "git status -c custom",
    "Get-Content $env:TEMP",
    "Write-Output $(Get-Date)",
    "node -e 123",
    "node --test --import=./unknown",
    "node --test ../bad.test.js",
    "npm publish",
    "Invoke-WebRequest https://example.org",
    "Start-Process example -Verb RunAs",
  ]
  for (const command of commands)
    await assert.rejects(app.call("PowerShell", { command }), /未授权/, command)
  await assert.rejects(app.call("WebSearch", { query: "nothing sent" }), /未授权/)
  await assert.rejects(app.call("WebFetch", { url: "https://example.org/" }), /未授权/)
  assert.equal(count, commands.length + 2)
  assert.equal(readFileSync(file, "utf8"), "must stay")
  assert.equal(existsSync(join(f.project, "temp.txt")), false)
})
test("同一轮明确拒绝后不再追问，下一轮仍可重新决定，手动模式保持审批", async (t) => {
  const f = fresh(),
    cfg = localConfig(f.dir, "http://127.0.0.1:1", "default")
  let asks = 0,
    requests = 0
  const app = new Engine(cfg, f.project, {
    interactive: true,
    events: {
      confirm: async () => {
        asks++
        return false
      },
    },
    complete: async ({ messages }) => {
      if (++requests % 3 === 0) {
        assert.match(messages.at(-1).content, /未授权/)
        return reply("已停止")
      }
      return reply(null, [call("PowerShell", { command: "Write-Output hello" })])
    },
  })
  t.after(() => app.close())
  assert.equal(await app.turn("第一轮"), "已停止")
  assert.equal(asks, 1)
  assert.equal(await app.turn("第二轮"), "已停止")
  assert.equal(asks, 2)
  app.mode = "auto"
  app.setPlan()
  await assert.rejects(app.call("PowerShell", { command: "Get-Location" }), /不允许/)
  assert.equal(asks, 2)
})
