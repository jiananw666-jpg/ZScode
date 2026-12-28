import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { PassThrough } from "node:stream"
import { test } from "node:test"
import { setTimeout as wait } from "node:timers/promises"
import { pathToFileURL } from "node:url"
import { ROOT, official } from "../src/config.ts"
import { fileToken, filterCommands, insertFile, listFiles } from "../src/terminal-completion.ts"
import { commandHints, Terminal, printable, welcome, width, wrap } from "../src/terminal.ts"
import { fresh } from "./helpers.mjs"

const example = () => fresh(join(ROOT, ".test-home", "ui"))
const config = { model: "fixture", mode: "default", baseURL: official, motion: false, light: false }

test("文字首屏不随窗口放大，路径和命令适配窄屏，纯文本不带终端指令", () => {
  for (const light of [false, true]) {
    for (const cols of [16, 24, 43, 44, 50, 64, 80, 120, 250]) {
      const lines = welcome({ ...config, light }, "长路径/".repeat(50) + "项目", cols, 42, false)
      assert.ok(lines.length <= 4)
      assert.ok(lines.every((line) => width(line) < cols))
      assert.ok(lines.some((line) => printable(line).endsWith("项目")))
      assert.doesNotMatch(lines.join(""), /\x1bP|[█▀▄]/)
      if (cols >= 44) assert.match(lines.join(""), /\/resume/)
      const plain = welcome(config, "项目", cols, 24, true, 7, 0, "restricted")
      assert.doesNotMatch(plain.join(""), /\x1b/)
      if (cols > 24) assert.match(plain.join(""), /本地只读/)
    }
  }
})

test("命令先匹配名称前缀，也可按中文提示筛选，不改写完整命令或自由参数", () => {
  const commands = Object.keys(commandHints)
  const args = { "/theme dark": "深色终端", "/theme light": "浅色终端" }
  const menu = (text) => filterCommands(text, commands, commandHints, args)
  assert.deepEqual(menu("/").items, commands)
  assert.equal(menu("/MO").items[0], "/model")
  assert.ok(menu("/会话").items.includes("/resume"))
  assert.deepEqual(menu("/theme 浅").items, ["/theme light"])
  assert.deepEqual(menu("/无此命令").items, [])
  for (const text of ["/model", "/model custom", "/theme dark", "/quit", "/cost", "请检查 /src"])
    assert.equal(menu(text), undefined)
})

test("文件引用与发送语法一致，保留句首、空格、中文路径及八个引用上限", () => {
  assert.deepEqual(fileToken("示例\n@文档\\安", " 后续"), {
    head: "示例\n",
    directory: "文档/",
    query: "安",
    quoted: false,
  })
  assert.equal(insertFile("docs/"), "@docs/")
  assert.equal(insertFile("文 档/"), '@"文 档/')
  assert.equal(insertFile("文 档/安装.md"), '@"文 档/安装.md" ')
  assert.equal(insertFile("说明.md"), "@说明.md ")
  for (const text of [
    "me@demo.test",
    "@../",
    "@D:\\",
    "@//server",
    '@"已完成"',
    "@x ".repeat(8) + "@",
  ])
    assert.equal(fileToken(text, ""), undefined)
  assert.equal(fileToken("@s", "rc"), undefined)
})

test("只列所在层级的可见项目文件，拒绝越界和配置目录", async () => {
  const { project } = example()
  const dir = join(project, "config")
  for (const name of ["config", "node_modules", "文档"]) mkdirSync(join(project, name))
  for (const name of ["demo.pem", ".env", ".npmrc", "说明.md", "文档/安装 指南.md"])
    writeFileSync(join(project, name), "仅用于测试")
  const list = (path) => listFiles(project, dir, path, new AbortController().signal)
  assert.deepEqual(new Set((await list("")).names), new Set(["文档/", "说明.md"]))
  assert.deepEqual((await list("文档/")).names, ["安装 指南.md"])
  for (const path of ["../", "config/", ".git/", "node_modules/"]) await assert.rejects(list(path))
})

// 只在此测试文件的进程内替换两个流，使用真实按键解析器，所有事件和环境在结束时恢复。
function session(
  t,
  { access = true, start = true, motion = false, env = {}, cols = 80, rows = 24, tty = false } = {}
) {
  const { project, dir } = example()
  const stdin = new PassThrough(),
    stdout = new PassThrough()
  stdin.setRawMode = stdin.unref = () => stdin
  stdin.isTTY = stdout.isTTY = tty
  stdout.columns = cols
  stdout.rows = rows
  let output = ""
  stdout.on("data", (part) => {
    output += part
  })
  const saved = ["stdin", "stdout"].map((key) => Object.getOwnPropertyDescriptor(process, key))
  const savedEnv = process.env
  Object.defineProperty(process, "stdin", { value: stdin, configurable: true })
  Object.defineProperty(process, "stdout", { value: stdout, configurable: true })
  process.env = { TERM: "xterm-256color", WT_SESSION: "fixture", ...env }
  let term
  t.after(() => {
    term?.close()
    process.env = savedEnv
    Object.defineProperty(process, "stdin", saved[0])
    Object.defineProperty(process, "stdout", saved[1])
  })
  term = new Terminal(
    { ...config, dir, motion },
    () => project,
    () => "default",
    Object.keys(commandHints),
    () => {},
    () => 0,
    () => access
  )
  if (start) term.start()
  function raw() {
    const result = output
    output = ""
    return result
  }
  return {
    term,
    project,
    input: () => term.input("❯ ", "输入任务", true),
    key: (text) => stdin.write(text),
    raw,
    take: () => printable(raw()),
    resize: (cols, rows) => {
      stdout.columns = cols
      stdout.rows = rows
      stdout.emit("resize")
    },
  }
}

test("命令行开屏后立即输入的第一条命令不会被初始化吞掉", () => {
  const { env, project } = example()
  const cli = pathToFileURL(join(ROOT, "src", "cli.ts")).href
  // 在第一轮微任务中打字，避免测试依赖机器的启动速度或远端服务。
  const run = [
    'import { PassThrough } from "node:stream"',
    'const input = new PassThrough()',
    'input.setRawMode = input.unref = () => input',
    'input.isTTY = process.stdout.isTTY = true',
    'Object.defineProperty(process, "stdin", { value: input })',
    'const write = process.stdout.write.bind(process.stdout)',
    'process.stdout.write = (chunk) => {',
    '  if (String(chunk).includes("恣肆 ZScode")) queueMicrotask(() => input.write("/exit\\r"))',
    '  return write(chunk)',
    '}',
    'process.argv.push("cli.ts", "--dangerously-skip-permissions", "--no-session-persistence")',
    'await import(' + JSON.stringify(cli) + ')',
  ].join("\n")
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", run], {
    env: { ...env, ZSCODE_API_KEY: "test-storage-only", ZSCODE_BASE_URL: "http://127.0.0.1:1" },
    cwd: project,
    encoding: "utf8",
    timeout: 10000,
    windowsHide: true,
  })
  assert.equal(child.status, 0, child.stderr || child.error?.message)
  assert.match(child.stdout, /已退出恣肆/)
})

test("终端能力分段返回，只有独立的 4 表示可绘图，不丢掉首个中文输入", async (t) => {
  const { term, key, raw, input } = session(t, { tty: true })
  const answer = input()
  assert.match(raw(), /\x1b\[c/)
  key("你\x1b[?61;4;6;7;14;")
  key("21;22;23;24;28;32;42;52c好")
  const screen = raw()
  assert.equal(screen.match(/\x1bP/g)?.length, 2)
  assert.match(screen, /你好/)
  key("\r")
  assert.equal(await answer, "你好")
  term.begin()
  assert.match(raw(), /\x1b\[\?1049l\x1b\[2J/)
})

test("本地窗口即使没有 WT_SESSION，也要等终端明确报告绘图能力才显示图像", async (t) => {
  const { input, key, raw } = session(t, { tty: true, env: { WT_SESSION: "" } })
  const answer = input()
  const before = raw()
  assert.doesNotMatch(before, /\x1bP/)
  if (process.platform === "win32") {
    assert.match(before, /\x1b\[c/)
    key("\x1b[?61;4;22c")
    assert.match(raw(), /\x1bP/)
  } else assert.match(before, /恣肆 ZScode/)
  key("你好\r")
  assert.equal(await answer, "你好")
})

test("旧版控制台没有图像能力时保留紧凑首屏，支持状态和路径提示", async (t) => {
  const { key, input, raw } = session(t, { tty: true })
  const answer = input()
  key("\x1b[?61;6;7;21;22;23;24;28;32;42c")
  const screen = raw()
  assert.match(screen, /恣肆 ZScode.*项目.*Ctrl\+P.*输入任务/s)
  assert.doesNotMatch(screen, /\x1bP|61;6/)
  key("/status\r")
  assert.equal(await answer, "/status")
})

test("无响应时用文字，迟到的回包不覆盖对话，也不会进入下一条指令", async (t) => {
  const { term, key, input, raw } = session(t, { tty: true })
  const first = input()
  key("保留草稿")
  await wait(180)
  const screen = raw()
  assert.match(screen, /恣肆 ZScode.*保留草稿/s)
  assert.doesNotMatch(screen, /\x1bP/)
  key("\r")
  assert.equal(await first, "保留草稿")
  term.begin()
  const second = input()
  raw()
  key("试\x1b[?61;4;22c试\r")
  assert.equal(await second, "试试")
  assert.doesNotMatch(raw(), /\x1bP|\x1b\[2J/)
})

test("扩展启动告警保留在对话，首屏草稿可继续编辑且不被迟到的回包覆盖", async (t) => {
  const { term, key, input, raw } = session(t, { tty: true })
  const answer = input()
  key("保留")
  raw()
  term.warn("示例扩展启动失败")
  key("\x1b[?61;4;22c草稿")
  const screen = raw()
  assert.match(screen, /\x1b\[\?1049l.*示例扩展启动失败.*保留草稿/s)
  assert.doesNotMatch(screen, /\x1bP/)
  key("\r")
  assert.equal(await answer, "保留草稿")
})

test("能力探测期间可立即提交，随后没有动画或延时清屏", async (t) => {
  const { term, key, input, raw } = session(t, { tty: true, motion: true })
  const answer = input()
  key("直接开始\r")
  assert.equal(await answer, "直接开始")
  term.begin()
  raw()
  key("\x1b[?61;4;22c")
  await wait(180)
  assert.doesNotMatch(raw(), /\x1bP|\x1b\[2J/)
})

test("支持图像时保留可独立阅读的标题与路径，筛选命令只在打开时重排一次", async (t) => {
  const { term, key, input, raw, resize } = session(t, {
    cols: 119,
    rows: 23,
    env: { ZSCODE_ART: "sixel" },
  })
  const answer = input()
  const intro = raw()
  assert.match(intro, /\x1b\[2J.*\x1b\[\?1049h/s)
  assert.equal(intro.match(/\x1bP/g)?.length, 2)
  const text = printable(intro.replace(/\x1bP.*?\x1b\\/gs, ""))
  assert.match(text, /ZScode.*项目.*\/resume.*Ctrl\+P.*Ctrl\+J/s)
  key("/")
  assert.ok((raw().match(/\x1bP/g)?.length ?? 0) <= 2)
  key("model")
  assert.doesNotMatch(raw(), /\x1bP|\x1b\[2J/)
  key("\r")
  assert.equal(await answer, "/model")
  term.begin()
  term.user("检查目录")
  assert.match(raw(), /\x1b\[\?1049l\x1b\[2J.*ZScode.*检查目录/s)
  term.begin()
  assert.equal(raw(), "")
  resize(50, 18)
  const narrow = printable(raw())
  assert.match(narrow, /ZScode.*检查目录/s)
  assert.equal(narrow.match(/─/g)?.length, 49)
  resize(42, 12)
  assert.doesNotMatch(raw(), /─/)
  resize(119, 23)
  const resized = raw()
  assert.match(resized, /检查目录/)
  assert.doesNotMatch(resized, /\x1bP|\x1b\[\?1049h|\x1b\[3J/)
})

test("图像首屏播放中可直接提交，进入对话后不会补画剩余帧", async (t) => {
  const { term, key, input, raw } = session(t, { motion: true, env: { ZSCODE_ART: "sixel" } })
  const answer = input()
  assert.match(raw(), /\x1bP/)
  key("立即开始\r")
  assert.equal(await answer, "立即开始")
  term.begin()
  raw()
  await wait(500)
  assert.equal(raw(), "")
})

test("文字首屏同样隔离旧提示，窄屏缩放、筛选和返回不会带出旧画面", async (t) => {
  const { term, key, input, raw, resize } = session(t, { env: { ZSCODE_ART: "text" } })
  const answer = input()
  resize(42, 12)
  key("/mode")
  key("\x15")
  resize(80, 24)
  key("你好\r")
  assert.equal(await answer, "你好")
  term.begin()
  const out = raw()
  assert.match(out, /\x1b\[2J.*\x1b\[\?1049h.*ZScode.*\x1b\[\?1049l\x1b\[2J/s)
  assert.doesNotMatch(out, /\x1bP|\x1b\[3J/)
})

for (const resume of [false, true])
  test((resume ? "恢复会话" : "直接提问") + "和首次工作目录确认均从干净视口开始", async (t) => {
    const { term, key, raw } = session(t, { start: false })
    const trust = term.approve("确认工作目录", "示例项目")
    assert.match(raw(), /\x1b\[2J.*确认工作目录/s)
    key("y\r")
    assert.equal(await trust, true)
    term.begin(resume)
    const out = raw()
    assert.match(out, /\x1b\[2J.*ZScode/s)
    assert.doesNotMatch(out, /\x1bP|\x1b\[3J|\x1b\[\?1049/)
  })

test("无障碍输入、流式回复和缩放均不输出转义序列", async (t) => {
  const { term, key, raw, resize, input } = session(t, { env: { ZSCODE_READER: "1" } })
  const answer = input()
  key("一三\x1b[D二\r")
  assert.equal(await answer, "一二三")
  term.begin()
  term.append("分片")
  resize(42, 12)
  term.append("回复")
  term.finishReply()
  const out = raw()
  assert.equal(out.match(/分片/g)?.length, 1)
  assert.match(out, /分片回复/)
  assert.doesNotMatch(out, /\x1b/)
})

test("中文换行保留前后引号和句末标点，原文、代码和显式换行保持完整", () => {
  assert.deepEqual(wrap("先检查，后提交。", 6, true), ["先检", "查，后", "提交。"])
  assert.deepEqual(wrap("确认“好”", 5, true), ["确认", "“好”"])
  assert.deepEqual(wrap("先检查，后提交。", 6), ["先检查", "，后提", "交。"])
  const sentence = "先检查《快速指南》，再运行 npm test。\r\n运行成功！"
  for (let cap = 8; cap < 60; cap++) {
    const rows = wrap(sentence, cap, true)
    assert.equal(rows.join(""), sentence.replace("\r\n", ""))
    assert.ok(rows.every((row) => width(row) <= cap && !/^[，。！》]|《$/u.test(row)))
  }
})

test("筛选无结果有反馈，Esc 只收起，中文草稿能换行和重绘", async (t) => {
  const { key, input, take } = session(t)
  const answer = input()
  key("\x10无此项")
  assert.match(take(), /没有匹配命令/)
  key("\x1b")
  await wait(560)
  assert.match(take(), /\/无此项/)
  key("\x15中文\x0a下一行\x0c\r")
  assert.equal(await answer, "中文\n下一行")
})

test("目录逐级补全，回车选中文件不会提前提交", async (t) => {
  const { term, project, input, key, take } = session(t)
  mkdirSync(join(project, "docs"))
  writeFileSync(join(project, "docs", "安装 指南.md"), "sample")
  async function expectName(name) {
    for (let i = 0; i < 100; i++) {
      if (take().includes(name)) return
      await wait(15)
    }
    assert.fail("没看到候选 " + name)
  }
  const answer = input()
  key("阅读 @do")
  await expectName("docs/")
  key("\t")
  await expectName("安装 指南.md")
  key("\r")
  assert.equal(term.waiting, true)
  key("再解释\r")
  assert.equal(await answer, '阅读 @"docs/安装 指南.md" 再解释')
})

test("关闭文件候选后不展示目录内容", async (t) => {
  const { project, input, key, take } = session(t, { access: false })
  writeFileSync(join(project, "hidden.txt"), "sample")
  const answer = input()
  key("@")
  await wait(50)
  assert.doesNotMatch(take(), /hidden\.txt|正在查找文件/)
  key("\r")
  assert.equal(await answer, "@")
})

test("工具返回与拒绝分开显示，摘要脱敏，切换调用并收起后保留草稿", async (t) => {
  const { term, input, key, take } = session(t)
  term.begin()
  term.tool("Read", "说明.md", false)
  assert.match(take(), /读取中/)
  term.toolResult("Read", false, true, "用户指南\ntoken=private-value")
  term.tool("Write", "示例.txt", false)
  term.toolResult("Write", false, false, "用户拒绝")
  const answer = input()
  key("保留这行\x0f")
  assert.match(take(), /未完成.*用户拒绝/s)
  key("\x1b[D")
  const previous = take()
  assert.match(previous, /用户指南/)
  assert.doesNotMatch(previous, /private-value/)
  key("\x0f\r")
  assert.equal(await answer, "保留这行")
})

test("候选中的审批方式必须先回填，不能用前缀直接改变权限", async (t) => {
  const { term, input, key, take } = session(t)
  const result = input()
  key("/permissions by\r")
  assert.equal(term.waiting, true)
  assert.match(take(), /\/permissions bypass/)
  key("\r")
  assert.equal(await result, "/permissions bypass")
})
