import { spawn } from "node:child_process"
import { once } from "node:events"
import { join } from "node:path"
import { writeFileSync, mkdirSync, readFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { ROOT } from "../src/config.ts"
import { canDraw } from "../src/portrait.ts"
import { fresh, fixture, call, reply } from "../tests/helpers.mjs"

const { folder, dir, env } = fresh()
const has = (k) => process.argv.includes(k)
let sub = 0,
  full = true,
  inspected = 0
const server = await fixture(async (body) => {
  const sys = body.messages[0].content
  full &&= sys.includes(readFileSync(join(ROOT, "rules", "coding.md"), "utf8").trim())
  inspected++
  if (sys.includes("你是子助手")) return reply("子助手完成 " + ++sub)
  const message = body.messages.at(-1)
  if (message.role === "tool") {
    const previous = body.messages.filter((m) => m.role === "user").at(-1).content
    if (previous === "看看这个项目怎么启动" && message.content.includes("npm run dev"))
      return reply("在项目目录运行 `npm run dev`，然后打开 `http://localhost:5173`。")
    const result = JSON.parse(message.content)
    if (result.error) return reply("工具未执行成功。" + result.error)
    if (previous === "运行" && result.exitCode === 0) return reply(result.stdout)
    return reply("工具回传成功 " + message.content.slice(0, 200))
  }
  if (message.content === "你好") return reply("你好，我是恣肆。今天想从哪里开始？")
  if (message.content === "列出文件")
    return reply(null, [
      call("PowerShell", { command: "Get-ChildItem -Force | Select-Object Mode,Name" }),
    ])
  if (message.content === "看看这个项目怎么启动")
    return reply(null, [call("Read", { file_path: "README.md" })])
  if (message.content === "慢速") {
    await new Promise((resolve) => setTimeout(resolve, 2400))
    return reply("本次等待测试完成。")
  }
  if (message.content === "拒绝")
    return reply(null, [call("PowerShell", { command: "Write-Output '确认一次' | Out-String" })])
  if (message.content === "换行")
    return reply("第一行\n第二行\n\n**下一步**\n- 运行 `npm test`\n- 检查输出")
  if (message.content === "询问")
    return reply(null, [
      call("AskUserQuestion", {
        question: "选择测试主题",
        options: [{ label: "深色" }, { label: "浅色" }],
      }),
    ])
  if (message.content === "运行")
    return reply(null, [call("PowerShell", { command: "Write-Output '命令完成'" })])
  if (message.content === "写入")
    return reply(null, [call("Write", { file_path: "test.txt", content: "just a test" })])
  if (message.content === "委派")
    return reply(null, [
      call("Agent", { name: "检查", prompt: "完成独立验证", subagent_type: "Explore" }),
    ])
  if (message.content === "搜索") return reply(null, [call("Grep", { pattern: "local-765" })])
  return reply("本地终端测试成功。这是模拟回复，未调用真实模型。")
})
const model = has("flash") ? "deepseek-flash" : "deepseek-v4-pro"
writeFileSync(
  join(dir, "settings.json"),
  JSON.stringify({
    baseURL: server.url,
    model,
    theme: has("light") ? "light" : "dark",
    permissions: {
      defaultMode: has("manual") ? "default" : has("bypass") ? "bypassPermissions" : "auto",
    },
  })
)
const work = join(folder, "恣肆示例项目", "星月工作室", "笔记编辑器")
mkdirSync(work, { recursive: true })
writeFileSync(join(work, "readme.txt"), "local-765")
writeFileSync(join(work, "README.md"), "运行 npm run dev，然后打开 http://localhost:5173。")
if (!has("first")) {
  mkdirSync(join(dir, "trusted"))
  writeFileSync(
    join(dir, "trusted", createHash("sha256").update(work).digest("hex") + ".txt"),
    work
  )
}
delete env.NO_COLOR
delete env.ZSCODE_MOTION
env.ZSCODE_API_KEY = "test-storage-only"
env.TERM = "xterm-256color"
env.FOREIGN_CONFIG_DIR = join(folder, "never")
env.FOREIGN_SIMPLE_SYSTEM_PROMPT = "1"
env.FOREIGN_BASE_URL = "http://127.0.0.1:1"
env.FOREIGN_AUTH_TOKEN = "not-the-test-value"
if (has("still")) env.ZSCODE_MOTION = "0"
if (has("plain")) env.NO_COLOR = "1"
env.ZSCODE_ART = has("text") ? "text" : has("sixel") || canDraw(false) ? "sixel" : "text"
const launcher = has("global")
  ? join(process.env.USERPROFILE, ".local", "bin", "ZScode.cmd")
  : join(ROOT, "ZScode.cmd")
try {
  const child = spawn(
    env.COMSPEC,
    ["/d", "/c", launcher, ...(has("skip") ? ["--dangerously-skip-permissions"] : [])],
    {
      cwd: work,
      env,
      stdio: "inherit",
      timeout: 130000,
      windowsHide: true,
    }
  )
  const [code] = await once(child, "close")
  console.log(
    "Test",
    JSON.stringify({
      code,
      full,
      inspected,
      sub,
      auth: server.requests.every((r) => r.valid),
      mainTools: server.requests[0]?.body.tools?.length,
    })
  )
  process.exitCode = code ?? 1
} finally {
  server.close()
}
