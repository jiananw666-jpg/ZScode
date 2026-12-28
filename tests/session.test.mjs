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
import {
  welcome,
  deskSize,
  printable,
  width,
  startLayout,
  palette,
  arrangement,
  previewText,
} from "../src/terminal.ts"
import { entrance, canDraw, lineRows } from "../src/portrait.ts"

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
  assert.equal(info.tools, 38)
  assert.match(info.bash, /^\d+\./)
  assert.equal(info.imageDecoder, true)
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
      return reply(null, [
        call("Read", { file_path: "magic.txt" }),
        call("Glob", { pattern: "*.txt" }),
      ])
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
    assert.equal(item.body.tools.length, 38)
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
  writeFileSync(
    join(f.dir, "settings.json"),
    JSON.stringify({ model: "fixture", baseURL: server.url })
  )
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
  assert.equal(frames[0].tools.length, 33)
  for (const inactive of [
    "EnterPlanMode",
    "ExitPlanMode",
    "AskUserQuestion",
    "ScheduleWakeup",
    "CronCreate",
  ])
    assert.ok(!frames[0].tools.includes(inactive))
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
  writeFileSync(
    join(f.dir, "settings.json"),
    JSON.stringify({ baseURL: server.url, model: "fixture" })
  )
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
test("工具预览隐藏常见凭证，剥离控制符，不改写普通命令与文本", () => {
  const plain = "Get-ChildItem -Force | Select-Object Mode,Name"
  assert.equal(previewText(plain), plain)
  for (const secret of [
    "API_KEY=private-value",
    '{"myToken":"private-value"}',
    "Authorization: Bearer private-value",
    "$env:DB_PASSWORD='private-value'",
    "Bearer private-value",
    "sk-" + "private-value",
  ]) {
    const safe = previewText("\x1b[31m" + secret + "\x1b[0m\n执行完毕")
    assert.doesNotMatch(safe, /private-value|\x1b/)
    assert.match(safe, /执行完毕/)
  }
})
test("首次只读、低行数与调整窗口后保持权限标签和完整的图形", () => {
  const f = fresh(),
    cfg = { ...localConfig(f.dir), mode: "bypassPermissions" }
  const plain = welcome(cfg, "示例项目", 80, 24, true, 7, 0, "restricted").join("\n")
  assert.match(plain, /本地只读/)
  assert.doesNotMatch(plain, /免确认/)
  for (const [cols, rows] of [
    [44, 16],
    [42, 12],
    [49, 24],
    [70, 17],
    [100, 9],
  ]) {
    const first = startLayout(cfg, "示例项目", cols, rows, false, true).frame(0, true)
    assert.match(first, /ZScode/)
    assert.doesNotMatch(first, /\x1bP/)
  }
  const wide = startLayout(cfg, "示例项目", 108, 29, false, true)
  assert.equal(wide.frame(7, true).match(/\x1bP/g)?.length, 2)
  assert.match(wide.frame(7, true), /\/resume/)
})
test("黑白启动页按可用空间布局，纯文本和未知终端不会收到图像指令", () => {
  const f = fresh(),
    cfg = localConfig(f.dir)
  assert.equal(entrance.length, 8)
  assert.equal(deskSize(100, 30, false), "full")
  assert.equal(deskSize(80, 24, false), "mini")
  assert.equal(deskSize(40, 16, false), "text")
  assert.ok(canDraw(false, { WT_SESSION: "yes" }))
  assert.ok(canDraw(false, {}, true))
  assert.ok(!canDraw(false, { SSH_CONNECTION: "fixture" }, true))
  assert.ok(!canDraw(false, { TERM_PROGRAM: "vscode" }, true))
  assert.ok(canDraw(false, { ZSCODE_ART: "sixel" }))
  for (const env of [
    {},
    { WT_SESSION: "yes", ZSCODE_ART: "text" },
    { WT_SESSION: "yes", TMUX: "1" },
    { WT_SESSION: "yes", TERM: "screen-256color" },
    { WT_SESSION: "yes", TERM: "tmux-256color" },
    { WT_SESSION: "yes", SSH_TTY: "/dev/pts/1" },
    { WT_SESSION: "yes", TERM_PROGRAM: "vscode" },
  ])
    assert.ok(!canDraw(false, env))
  assert.ok(!canDraw(true, { WT_SESSION: "yes" }))
  for (const light of [true, false]) {
    for (const color of Object.values(palette(light))) assert.match(color, /^#([a-f0-9]{2})\1\1$/i)
    for (const [cols, rows] of [
      [120, 30],
      [86, 24],
      [66, 19],
      [54, 20],
      [50, 18],
      [44, 16],
      [38, 16],
      [15, 10],
    ]) {
      const lines = welcome({ ...cfg, light }, f.project, cols, rows, false)
      assert.ok(
        lines.every((s) => width(s) < cols),
        "启动页越界 " + cols
      )
      assert.doesNotMatch(lines.join(""), /[▀▄█]|\x1bP/)
      assert.match(lines.join(""), /ZScode/)
      if (cols >= 44) assert.match(lines.join(""), /\/resume/)
      const plain = welcome(cfg, f.project, cols, rows, true).join("")
      assert.doesNotMatch(plain, /[▀▄█\x1b]/)
      const layout = startLayout(cfg, f.project, cols, rows, false, false)
      assert.doesNotMatch(layout.frame(7, true), /\x1bP/)
    }
  }
  assert.notDeepEqual(lineRows(38, 23, 0), lineRows(38, 23, 7))
  for (const [w, h] of [
    [19, 11],
    [20, 12],
    [24, 15],
    [25, 15],
    [38, 23],
  ]) {
    const rows = lineRows(w, h, 7)
    assert.ok(rows.every((s) => width(s) === w))
    for (const line of rows)
      assert.equal(
        line.split("╭").length + line.split("╰").length,
        line.split("╮").length + line.split("╯").length
      )
  }
  assert.equal(printable("\u001b[2JHi\u001b]0;X\u0007"), "Hi")
})
test("终端线稿按条带逐帧显示，黑白色阶、图像边界与最终静帧一致", () => {
  const f = fresh(),
    cfg = localConfig(f.dir)
  for (const [cols, rows] of [
    [120, 30],
    [80, 24],
    [66, 19],
    [50, 18],
    [100, 21],
    [152, 46],
  ])
    for (const light of [true, false]) {
      const config = { ...cfg, light },
        { height, figure } = arrangement(cols, rows)
      const layout = startLayout(config, f.project, cols, rows, false, true)
      const frames = entrance.map((_, i) => layout.frame(i, i === 0)).join("")
      const last = layout.frame(7, true)
      function blocks(data) {
        return [...data.matchAll(/\x1b\[(\d+);(\d+)H\x1bP0;1;0q"1;1;(\d+);(\d+)(.*?)\x1b\\/gs)].map(
          ([, r, c, w, h, body]) => {
            assert.ok(Number(r) >= 1 && Number(c) >= 1)
            assert.ok(Number(c) - 1 + Number(w) / 10 <= cols)
            assert.ok(Number(r) - 1 + Number(h) / 20 <= rows - 4)
            const palette = [...body.matchAll(/#\d+;2;(\d+);(\d+);(\d+)/g)]
            assert.equal(palette.length, 8)
            for (const [, a, b, c] of palette) assert.ok(a === b && b === c)
            assert.equal(palette.at(-1)[1], light ? "0" : "100")
            return {
              row: Number(r),
              col: Number(c),
              w: Number(w),
              h: Number(h),
              ink: body.replace(/#\d+;2;\d+;\d+;\d+/g, ""),
            }
          }
        )
      }
      const [title, ...pieces] = blocks(frames)
      const still = blocks(last)
      assert.equal(still.length, 2)
      assert.deepEqual(title, still[0])
      assert.ok(pieces.length >= 4)
      assert.ok(still[1].w <= figure * 10 && still[1].h <= height * 20)
      assert.equal(pieces.map((p) => p.ink).join("-"), still[1].ink)
      assert.ok(still[1].ink.length > 1000)
      let y = layout.top
      for (const band of pieces) {
        assert.equal(band.row, y)
        assert.ok(band.col + band.w / 10 <= title.col)
        y += band.h / 20
      }
      assert.equal(y, layout.top + still[1].h / 20)
    }
})
test("损坏的设置明确报错，旧文件保持不变", async () => {
  const f = fresh()
  const name = join(f.dir, "settings.json")
  writeFileSync(name, "{bad")
  const r = await command(f, ["--doctor"])
  assert.equal(r.code, 1)
  assert.equal(readFileSync(name, "utf8"), "{bad")
})

test("能力提问就地回答，仅列当前工具，不读项目或请求服务，复合任务仍交给模型", async (t) => {
  const f = fresh()
  let calls = 0
  const app = new Engine(localConfig(f.dir), f.project, {
    interactive: true,
    complete: async () => {
      calls++
      return reply("复合任务")
    },
    events: { event: () => assert.fail("不应调用工具") },
  })
  t.after(() => app.close())
  for (const question of [
    "你能帮我做哪些事情？",
    "你能做什么",
    "请问，你能干啥？",
    "你有哪些功能",
    "What can you do?",
  ]) {
    assert.match(await app.turn(question), /运行命令和测试/)
  }
  app.setPlan()
  assert.doesNotMatch(await app.turn("你可以帮我做些什么？"), /修改项目文件|运行命令/)
  assert.equal(calls, 0)
  assert.equal(await app.turn("你能帮我做哪些事情？先看看这个项目"), "复合任务")
  assert.equal(calls, 1)
})
test("免确认启动参数、配置、覆盖优先级和受限模式在无信任记录的新项目中保持一致", async (t) => {
  const f = fresh()
  const service = await fixture((body) =>
    body.messages.at(-1).role === "tool"
      ? reply(body.messages.at(-1).content)
      : reply(null, [
          call("PowerShell", { command: "Get-ChildItem -Force | Select-Object Mode,Name" }),
        ])
  )
  t.after(() => service.close())
  f.env.ZSCODE_BASE_URL = service.url
  f.env.ZSCODE_API_KEY = "test-storage-only"
  f.env.ZSCODE_MODEL = "fixture"
  writeFileSync(join(f.project, "readme.txt"), "local")
  const run = async (...args) => {
    const r = await command(f, ["-p", "list", "--no-session-persistence", ...args])
    assert.equal(r.code, 0, r.err)
    return r.out
  }
  assert.match(await run("--dangerously-skip-permissions"), /readme\.txt/)
  assert.match(await run("--permission-mode", "bypassPermissions"), /readme\.txt/)
  assert.equal(original(f.dir).permissions.defaultMode, "auto")
  assert.match(await run(), /需要交互确认/)
  assert.equal(existsSync(join(f.dir, "trusted")), false)
  writeFileSync(
    join(f.dir, "settings.json"),
    JSON.stringify({ permissions: { defaultMode: "bypassPermissions" } })
  )
  assert.match(await run(), /readme\.txt/)
  assert.match(await run("--permission-mode=default"), /需要交互确认/)
  assert.match(await run("--restricted"), /不允许/)
  assert.match(await run("--disallowedTools", "PowerShell"), /不允许/)
  assert.equal(original(f.dir).permissions.defaultMode, "bypassPermissions")
  for (const args of [
    ["--dangerously-skip-permissions=false"],
    ["--permission-mode", "bad"],
    ["--dangerously-skip-permissions", "--permission-mode", "default"],
  ]) {
    assert.notEqual((await command(f, args)).code, 0)
  }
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
  assert.deepEqual(editorLayout([..."中文ab"], 4, 4, 3), {
    lines: ["中文", "ab"],
    row: 1,
    column: 2,
  })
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
  writeFileSync(
    join(f.dir, "trusted", createHash("sha256").update(root).digest("hex") + ".txt"),
    root
  )
  assert.match(await request("--restricted"), /不允许/)
  const custom = join(f.dir, "manual.json")
  writeFileSync(custom, JSON.stringify({ permissions: { defaultMode: "default" } }))
  assert.match(await request("--settings", custom), /确认/)
  assert.equal(existsSync(target), false)
  assert.match(await request(), /changed/)
  assert.equal(readFileSync(target, "utf8"), "checked")
})

test("详细模式的非交互诊断只写标准错误，JSON 与会话内容保持隔离", async (t) => {
  const f = fresh()
  const srv = await fixture((_, requests) =>
    requests.length === 1
      ? reply(null, [call("Read", { file_path: "private-test.txt" })])
      : reply("TASK_DONE")
  )
  t.after(() => srv.close())
  localConfig(f.dir, srv.url)
  f.env.ZSCODE_API_KEY = "test-storage-only"
  writeFileSync(join(f.project, "private-test.txt"), "DATA_9876")
  const result = await command(f, ["--verbose", "-p", "PROMPT_804", "--output-format", "json"])
  assert.equal(result.code, 0, result.err)
  assert.equal(JSON.parse(result.out).result, "TASK_DONE")
  const logs = result.err
    .trim()
    .split(/\r?\n/)
    .map((s) => JSON.parse(s))
  assert.deepEqual(
    logs.map((l) => l.event),
    ["ready", "tool_start", "tool_end", "result"]
  )
  assert.equal(logs[2].tool, "Read")
  assert.equal(logs[2].ok, true)
  assert.ok(logs[2].elapsed_ms >= logs[1].elapsed_ms)
  assert.doesNotMatch(
    result.err,
    /PROMPT_804|private-test|DATA_9876|test-storage-only|TASK_DONE|\x1b/
  )
})
