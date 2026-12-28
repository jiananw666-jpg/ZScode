import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { PassThrough } from "node:stream"
import { test } from "node:test"
import { setTimeout as wait } from "node:timers/promises"
import { ROOT, official } from "../src/config.ts"
import { fileToken, filterCommands, insertFile, listFiles } from "../src/terminal-completion.ts"
import { commandHints, Terminal, printable, welcome, width } from "../src/terminal.ts"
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
function session(t, access = true) {
  const { project, dir } = example()
  const stdin = new PassThrough(),
    stdout = new PassThrough()
  stdin.setRawMode = stdin.unref = () => stdin
  stdout.columns = 80
  stdout.rows = 24
  let output = ""
  stdout.on("data", (part) => {
    output += part
  })
  const saved = ["stdin", "stdout"].map((key) => Object.getOwnPropertyDescriptor(process, key))
  const env = process.env
  Object.defineProperty(process, "stdin", { value: stdin, configurable: true })
  Object.defineProperty(process, "stdout", { value: stdout, configurable: true })
  process.env = { TERM: "xterm-256color", WT_SESSION: "fixture" }
  let term
  t.after(() => {
    term?.close()
    process.env = env
    Object.defineProperty(process, "stdin", saved[0])
    Object.defineProperty(process, "stdout", saved[1])
  })
  term = new Terminal(
    { ...config, dir },
    () => project,
    () => "default",
    Object.keys(commandHints),
    () => {},
    () => 0,
    () => access
  )
  term.start()
  assert.doesNotMatch(output, /\x1bP|\x1b\[\?1049h/)
  return {
    term,
    project,
    input: () => term.input("❯ ", "输入任务", true),
    key: (text) => stdin.write(text),
    take: () => {
      const result = printable(output)
      output = ""
      return result
    },
  }
}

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
  const { project, input, key, take } = session(t, false)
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
