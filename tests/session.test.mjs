import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync } from "node:fs"
import { join } from "node:path"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { fresh, localConfig, fixture, reply, call } from "./helpers.mjs"
import { ROOT, pro, modelFor, official, defaultModel, windows } from "../src/config.ts"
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
  assert.match(v.out, /ZScode 3\.0\.0/)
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
  assert.equal(deskSize(80, 24, false), "full")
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
