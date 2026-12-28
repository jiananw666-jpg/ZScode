import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync } from "node:fs"
import { join } from "node:path"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { fresh, localConfig, fixture, reply, call } from "./helpers.mjs"
import { ROOT, VERSION, pro, modelFor, official, defaultModel, windows } from "../src/config.ts"
import { Engine } from "../src/engine.ts"
import { History } from "../src/history.ts"
import { welcome, deskSize, printable } from "../src/terminal.ts"
import { entrance, rabbitRows } from "../src/portrait.ts"

const exe = process.execPath
const launcher = join(ROOT, "ZScode.cmd")
const rules = readFileSync(join(ROOT, "rules", "coding.md"), "utf8").trim()
const original = (dir) => JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"))
async function command(f, args) {
  const init = windows ? ["/d", "/c", launcher, ...args] : [join(ROOT, "src", "cli.ts"), ...args]
  const proc = spawn(windows ? f.env.COMSPEC : exe, init, {
    env: f.env,
    cwd: f.project,
    windowsHide: true,
    timeout: 50000,
    stdio: ["ignore", "pipe", "pipe"],
  })
  let out = "",
    err = ""
  proc.stdout.on("data", (x) => (out += x))
  proc.stderr.on("data", (x) => (err += x))
  const [code] = await once(proc, "close")
  return { out, err, code }
}
test("全新目录启动，便携版在最小系统路径下正常运行", async () => {
  const f = fresh()
  const v = await command(f, ["--version"])
  assert.equal(v.code, 0, v.err)
  assert.equal(v.out.trim(), "恣肆 ZScode " + VERSION)
  const result = await command(f, ["--doctor"])
  assert.equal(result.code, 0, result.err)
  const info = JSON.parse(result.out)
  assert.equal(info.tools, 25)
  assert.equal(info.origin, official)
  assert.ok(info.rg.startsWith("ripgrep"))
  assert.equal(info.config, f.dir)
  assert.match(info.git, /git version/)
  assert.deepEqual(info.skills.sort(), ["code-review", "simplify", "verify"])
  assert.equal(existsSync(join(f.folder, ".other-app")), false)
  assert.equal(original(f.dir).model, defaultModel)
  assert.equal(original(f.dir).permissions.defaultMode, "auto")
  assert.equal(readFileSync(join(f.dir, "coding-rules.md"), "utf8").trim(), rules)
  const resultRules = await command(f, ["--rules"])
  assert.equal(resultRules.out.trim().replaceAll("\r", ""), rules.replaceAll("\r", ""))
})
test("多次启动保留偏好、凭证、历史与自定义规范，支持两个模型简称", async () => {
  const f = fresh()
  const file = join(f.dir, "settings.json")
  const data = {
    baseURL: official,
    model: "pro",
    permissions: { defaultMode: "auto" },
    theme: "light",
    language: "chinese",
  }
  writeFileSync(file, JSON.stringify(data))
  writeFileSync(join(f.dir, "deepseek.dpapi"), "dummy fixture")
  writeFileSync(join(f.dir, "history.jsonl"), "TEST")
  const a = await command(f, ["--rules"])
  assert.equal(a.code, 0, a.err)
  assert.deepEqual(original(f.dir), data)
  writeFileSync(join(f.dir, "coding-rules.md"), rules + "\n自定义规范")
  assert.match((await command(f, ["--rules"])).out, /自定义规范/)
  assert.deepEqual(original(f.dir), data)
  assert.match(readFileSync(join(f.dir, "coding-rules.md"), "utf8"), /自定义规范/)
  assert.equal(readFileSync(join(f.dir, "deepseek.dpapi"), "utf8"), "dummy fixture")
  assert.equal(readFileSync(join(f.dir, "history.jsonl"), "utf8"), "TEST")
  assert.equal(modelFor(official, "pro"), pro)
  assert.equal(modelFor(official, "flash"), defaultModel)
  assert.equal(modelFor("http://127.0.0.1:7023", "pro"), "pro")
})
test("交互流式输出与工具参数增量，多轮真实调用，规则全文逐次发送", async (t) => {
  const f = fresh()
  let turn = 0,
    text = ""
  const server = await fixture((body) => {
    if (++turn === 1)
      return reply(null, [call("Read", { file_path: "magic.txt" }), call("Glob", { pattern: "*.txt" })])
    const values = body.messages.filter((m) => m.role === "tool")
    if (
      values.length === 2 &&
      values[0].content.includes("data123") &&
      values[1].content.includes("magic.txt")
    )
      return reply("已核验工具结果")
    return reply("unexpected")
  })
  t.after(() => server.close())
  writeFileSync(join(f.project, "magic.txt"), "data123")
  writeFileSync(join(f.dir, "coding-rules.md"), rules + "\nCUSTOM_ZS_RULE")
  writeFileSync(join(f.project, "AGENTS.md"), "CURRENT_PROJECT")
  const cfg = localConfig(f.dir, server.url)
  const engine = new Engine(cfg, f.project, {
    interactive: true,
    events: { text: (part) => (text += part) },
  })
  t.after(() => engine.close())
  assert.equal(await engine.turn("核对一下"), "已核验工具结果")
  assert.equal(text, "已核验工具结果")
  assert.equal(server.requests.length, 2)
  for (const item of server.requests) {
    assert.ok(item.valid)
    assert.equal(item.body.tools.length, 25)
    assert.ok(item.body.messages[0].content.includes(rules))
    assert.ok(item.body.messages[0].content.includes("CUSTOM_ZS_RULE"))
    assert.ok(item.body.messages[0].content.includes("CURRENT_PROJECT"))
    assert.doesNotMatch(JSON.stringify(item.body), /test-storage-only/)
  }
  const old = engine.record.id
  await engine.reset()
  assert.equal(engine.record.messages.length, 0)
  await engine.reset(old)
  assert.equal(engine.record.messages.at(-1).content, "已核验工具结果")
})
test("隔离用户目录、项目配置与环境，拒绝越权参数，原账号和旧规范不进入请求", async (t) => {
  const f = fresh()
  let n = 0
  const server = await fixture((body) => {
    if (n++ === 0) return reply(null, [call("Read", { file_path: "probe.txt" })])
    if (body.messages.at(-1).content.includes("DATA_TEST_8")) return reply("READ_OK")
    return reply("failed")
  })
  t.after(() => server.close())
  const fake = join(f.folder, ".other-app")
  mkdirSync(fake)
  writeFileSync(
    join(fake, "settings.json"),
    JSON.stringify({ model: "bad_model", apiKeyHelper: "DO_NOT_RUN" })
  )
  writeFileSync(join(fake, "OTHER.md"), "BAD_USER_MARKER")
  writeFileSync(join(f.project, "OTHER.md"), "BAD_OLD_MARKER")
  writeFileSync(join(f.project, ".mcp.json"), '{"mcpServers":{"x":{"command":"DO_NOT_RUN"}}}')
  writeFileSync(join(f.project, "probe.txt"), "DATA_TEST_8")
  writeFileSync(join(f.dir, "settings.json"), JSON.stringify({ model: "fixture", baseURL: server.url }))
  Object.assign(f.env, {
    FOREIGN_CONFIG_DIR: fake,
    FOREIGN_BASE_URL: "http://127.0.0.1:1",
    FOREIGN_AUTH_TOKEN: "WRONG_CREDENTIAL",
    FOREIGN_SIMPLE_SYSTEM_PROMPT: "1",
    FOREIGN_MODEL: "bad_model",
    ZSCODE_API_KEY: "test-storage-only",
  })
  const cmd = await command(f, [
    "-p",
    "test",
    "--no-session-persistence",
    "--output-format",
    "stream-json",
    "--max-turns",
    "4",
  ])
  assert.equal(cmd.code, 0, cmd.err)
  const frames = cmd.out
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line))
  assert.equal(frames[0].tools.length, 22)
  assert.equal(frames[0].coding_rules, "full")
  assert.equal(frames.at(-1).result, "READ_OK")
  assert.equal(server.requests.length, 2)
  for (const item of server.requests) {
    assert.ok(item.valid)
    assert.equal(item.body.model, "fixture")
    assert.ok(item.body.messages[0].content.includes(rules))
    assert.doesNotMatch(
      JSON.stringify(item.body),
      /BAD_(USER|OLD)_MARKER|WRONG_CREDENTIAL|DO_NOT_RUN|bad_model/
    )
  }
  assert.ok(!existsSync(join(f.dir, "conversations")))
  assert.deepEqual(readdirSync(fake).sort(), ["OTHER.md", "settings.json"])
  const refused = await command(f, ["-p", "test", "--allowedTools", "invalidTool"])
  assert.notEqual(refused.code, 0)
  assert.equal(server.requests.length, 2)
})
test("拒绝向自定义端点转发 DeepSeek 私有凭证", async (t) => {
  const f = fresh()
  const server = await fixture(() => reply("should not receive"))
  t.after(() => server.close())
  writeFileSync(join(f.dir, "settings.json"), JSON.stringify({ baseURL: server.url, model: "fixture" }))
  f.env.DEEPSEEK_API_KEY = "private_value_marker"
  const r = await command(f, ["-p", "hello", "--output-format", "json"])
  assert.equal(r.code, 1)
  assert.equal(server.requests.length, 0)
  assert.doesNotMatch(r.out + r.err, /private_value_marker/)
})
test("权限白名单、只读规划和受限模式生效，模型不能越权创建文件", async (t) => {
  const f = fresh()
  const cfg = localConfig(f.dir, "http://127.0.0.1:1", "auto")
  const app = new Engine(cfg, f.project, {
    interactive: true,
    restricted: true,
    allowed: ["PowerShell", "Write", "Agent"],
  })
  t.after(() => app.close())
  for (const [name, input] of [
    ["Write", { file_path: "x", content: "unsafe" }],
    ["PowerShell", { command: "Write-Output test" }],
    ["Agent", { prompt: "try" }],
  ]) {
    await assert.rejects(app.call(name, input), /不允许/)
  }
  assert.equal(existsSync(join(f.project, "x")), false)
})
test("旧版恣肆记录按项目和会话 ID 显式恢复，只导入文本", async () => {
  const f = fresh()
  const folder = join(f.dir, "projects", "example")
  mkdirSync(folder, { recursive: true })
  const id = "11111111-2222-3333-4444-555555555555"
  writeFileSync(
    join(folder, id + ".jsonl"),
    [
      { type: "user", cwd: f.project, message: { content: "用户历史" } },
      {
        type: "assistant",
        cwd: f.project,
        message: {
          content: [
            { type: "text", text: "可见文本" },
            { type: "tool_use", text: "不要执行" },
          ],
        },
      },
      { type: "user", cwd: f.dir, message: { content: "外部项目" } },
      { type: "user", isMeta: true, cwd: f.project, message: { content: "忽略此内容" } },
    ]
      .map((x) => JSON.stringify(x))
      .join("\n")
  )
  const hist = new History(f.dir, f.project)
  const data = hist.load(id)
  assert.deepEqual(
    data.messages.map((m) => m.content),
    ["用户历史", "可见文本"]
  )
  assert.notEqual(data.id, id)
  assert.throws(() => hist.load("../../file"))
})
test("笑眼像素版 · 8 帧、暗色浅色、窄窗口和无色终端", () => {
  const f = fresh(),
    cfg = localConfig(f.dir)
  assert.equal(entrance.length, 8)
  assert.equal(deskSize(100, 30, false), "full")
  assert.equal(deskSize(80, 24, false), "mini")
  assert.equal(deskSize(54, 20, false), "mini")
  assert.equal(deskSize(40, 16, false), "text")
  for (const mini of [false, true])
    for (const { pose } of entrance) {
      const rows = rabbitRows(mini, pose)
      assert.equal(rows.length, mini ? 9 : 16)
      assert.ok(rows.every((r) => r.map((s) => s.text).join("").length === (mini ? 21 : 33)))
      const eyeRow = mini ? 6 : 10
      assert.deepEqual(rows[eyeRow], rabbitRows(mini, "rest")[eyeRow])
    }
  const plain = welcome(cfg, f.project, 80, 24, true).join("")
  assert.doesNotMatch(plain, /[▀▄\x1b]/)
  for (const light of [true, false]) {
    const text = welcome({ ...cfg, light }, f.project, 80, 24, false).join("\n")
    assert.match(text, /ZScode/)
    assert.match(text, /[▀▄]/)
    assert.match(text, /\/resume/)
  }
  assert.equal(printable("\u001b[2JHi\u001b]0;X\u0007"), "Hi")
})
test("损坏的设置明确报错，旧文件保持不变", async () => {
  const f = fresh()
  const name = join(f.dir, "settings.json")
  writeFileSync(name, "{bad")
  const r = await command(f, ["--doctor"])
  assert.equal(r.code, 1)
  assert.equal(readFileSync(name, "utf8"), "{bad")
})

test("模型提问离线读取会话设置，切换后立即更新，复合任务仍然发往模型", async (t) => {
  const f = fresh()
  const { modelQuestion } = await import("../src/config.ts")
  assert.equal(modelFor(official, "deepseek-v4.1-flash"), defaultModel)
  assert.equal(modelFor(official, "DeepSeek-V4.1-Flash-1214"), defaultModel)
  assert.equal(modelFor("https://service.invalid", "deepseek-v4.1-flash"), "deepseek-v4.1-flash")
  for (const question of [
    "当前模型是什么",
    "你当前模型是啥",
    "你是什么模型？",
    "你现在用的是哪个模型",
    "请问，你正在使用什么大模型？",
    "What model are you using?",
  ])
    assert.equal(modelQuestion(question), true, question)
  for (const mixed of [
    "你用的是什么模型，帮我查一下配置",
    "当前模型是啥？然后检查代码",
    "为什么模型变了",
    "模型是什么原理",
    "请切换到 pro",
    "用什么模型来识别图像",
  ])
    assert.equal(modelQuestion(mixed), false, mixed)
  const cfg = localConfig(f.dir)
  let count = 0
  const engine = new Engine(cfg, f.project, {
    interactive: true,
    complete: async ({ messages }) => {
      count++
      assert.match(messages[0].content, /deepseek-v4-pro/)
      return { ...reply("复合请求收到"), served: "served-model-id" }
    },
  })
  t.after(() => engine.close())
  engine.changeModel(defaultModel)
  assert.match(await engine.turn("当前模型是什么"), /deepseek-flash/)
  engine.changeModel(pro)
  assert.match(await engine.turn("你当前模型是啥"), /deepseek-v4-pro/)
  assert.equal(count, 0)
  assert.equal(engine.calls, 0)
  assert.equal(engine.record.messages.length, 4)
  assert.equal(await engine.turn("你当前模型是啥？顺便检查代码"), "复合请求收到")
  assert.equal(count, 1)
  assert.match(await engine.turn("当前模型是什么"), /served-model-id/)
  engine.changeModel(defaultModel)
  assert.doesNotMatch(engine.modelInfo, /served-model-id/)
  assert.equal(count, 1)
})
test("命令行别名修正并离线返回 JSON，不产生模型用量", async () => {
  const f = fresh()
  const result = await command(f, [
    "-p",
    "你当前模型是啥",
    "--model",
    "deepseek-v4.1-flash",
    "--output-format",
    "json",
    "--no-session-persistence",
  ])
  assert.equal(result.code, 0, result.err + result.out)
  const data = JSON.parse(result.out)
  assert.equal(data.model, defaultModel)
  assert.match(data.result, /deepseek-flash/)
  assert.equal(data.turns, 0)
  assert.equal(existsSync(join(f.dir, "conversations")), false)
})
test("终端宽度按字形计，窄屏标题、双宽文字、换行、历史和命令列表相容", async () => {
  const { width, wrap, topBanner, editorLayout, commandHints } = await import("../src/terminal.ts")
  const f = fresh(),
    cfg = localConfig(f.dir)
  assert.equal(width("汉字 a🌟"), 8)
  assert.equal(width("\x1b[31m属性\x1b[0m"), 4)
  assert.deepEqual(wrap("中文x\nend", 4), ["中文", "x", "end"])
  assert.deepEqual(editorLayout([..."中文ab"], 4, 4, 3), { lines: ["中文", "ab"], row: 1, column: 2 })
  assert.deepEqual(editorLayout([..."a\nbb\n你\n好"], 8, 7, 2), {
    lines: ["你", "好"],
    row: 1,
    column: 2,
  })
  assert.deepEqual(editorLayout([..."1234"], 4, 4, 2), { lines: ["1234", ""], row: 1, column: 0 })
  for (const [cols, rows] of [
    [19, 10],
    [40, 18],
    [44, 16],
    [54, 20],
    [70, 20],
    [80, 24],
    [88, 29],
    [124, 36],
  ]) {
    for (const light of [true, false])
      for (const plain of [true, false]) {
        const base = { ...cfg, light }
        const path = f.project + "/模拟长路径".repeat(35)
        for (const line of [
          ...topBanner(base, path, cols, plain),
          ...welcome(base, path, cols, rows, plain),
        ])
          assert.ok(width(line) < cols, cols + " 列溢出 " + width(line) + " " + printable(line))
      }
  }
  assert.ok(Object.keys(commandHints).includes("/permissions"))
})

test("单次命令仅在已信任的目录自动落盘，明确手动与受限模式仍有效", async (t) => {
  const f = fresh()
  const { createHash } = await import("node:crypto")
  const { realpathSync } = await import("node:fs")
  const server = await fixture((body) => {
    if (body.messages.at(-1).role === "tool") return reply(body.messages.at(-1).content)
    return reply(null, [call("Write", { file_path: "auto-safe.txt", content: "checked" })])
  })
  t.after(() => server.close())
  f.env.ZSCODE_API_KEY = "test-storage-only"
  f.env.ZSCODE_BASE_URL = server.url
  f.env.ZSCODE_MODEL = "fixture"
  const target = join(f.project, "auto-safe.txt")
  const common = ["-p", "test", "--no-session-persistence"]
  const request = async (...extra) => {
    const res = await command(f, [...common, ...extra])
    assert.equal(res.code, 0, res.err)
    return res.out
  }
  assert.match(await request(), /确认/)
  assert.equal(existsSync(target), false)
  const root = realpathSync.native(f.project)
  mkdirSync(join(f.dir, "trusted"))
  writeFileSync(join(f.dir, "trusted", createHash("sha256").update(root).digest("hex") + ".txt"), root)
  assert.match(await request("--restricted"), /不允许/)
  const custom = join(f.dir, "manual.json")
  writeFileSync(custom, JSON.stringify({ permissions: { defaultMode: "default" } }))
  assert.match(await request("--settings", custom), /确认/)
  assert.equal(existsSync(target), false)
  assert.match(await request(), /changed/)
  assert.equal(readFileSync(target, "utf8"), "checked")
})
