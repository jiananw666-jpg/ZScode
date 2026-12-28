// 在隔离的示例目录中启动实际交互入口，仅连接本机模拟服务。
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { ROOT, defaultModel } from "../src/config.ts"
import { call, fixture, fresh, reply } from "../tests/helpers.mjs"

const { dir, folder, env } = fresh(join(ROOT, ".test-home", "ui"))
const project = join(folder, "恣肆示例项目", "星月工作室", "笔记编辑器")
const flag = (name) => process.argv.includes(name)
const documents = join(project, "docs")
mkdirSync(documents, { recursive: true })
writeFileSync(
  join(project, "README.md"),
  "本地开发\n运行 npm run dev\n浏览器打开 http://localhost:5173"
)
writeFileSync(
  join(project, "package.json"),
  JSON.stringify({ scripts: { dev: "vite", test: "vitest run" } })
)
writeFileSync(join(project, ".env"), "HIDDEN=fixture")
writeFileSync(join(documents, "快捷键.md"), "Ctrl+S 保存")
writeFileSync(join(documents, "安装 说明.md"), "请先安装依赖")
writeFileSync(join(documents, "发布流程.md"), "使用测试目录")
mkdirSync(join(dir, "trusted"))
writeFileSync(
  join(dir, "trusted", createHash("sha256").update(project).digest("hex") + ".txt"),
  project
)

const server = await fixture(async ({ messages }) => {
  const last = messages.at(-1)
  if (last.role === "tool") {
    if (last.content.includes("npm run dev")) {
      return reply(null, [call("Read", { file_path: "package.json" })])
    }
    if (last.content.includes("vitest run")) {
      return reply(
        "运行 `npm run dev` 启动编辑器，访问 http://localhost:5173。\n测试用 `npm test`，会执行一次完整的测试。"
      )
    }
    return reply("工具没有返回预期内容。")
  }
  if (last.content.includes("请先安装依赖")) return reply("引用成功，第一步是安装依赖。")
  if (last.content === "你好") return reply("你好，我是恣肆。今天想从哪里开始？")
  if (last.content === "怎么验证中文输入？")
    return reply(
      "先在编辑器里新建一篇笔记，输入一段带标点的中文，按 Ctrl+S 保存。关闭笔记再打开，检查中文、换行和标点是否都保留了。"
    )
  if (last.content.includes("启动")) return reply(null, [call("Read", { file_path: "README.md" })])
  if (last.content === "慢速") await new Promise((resolve) => setTimeout(resolve, 3000))
  if (last.content === "审批")
    return reply(null, [call("Write", { file_path: "草稿.txt", content: "仅用于演示" })])
  return reply("已收到演示输入。")
})
try {
  writeFileSync(
    join(dir, "settings.json"),
    JSON.stringify({
      model: defaultModel,
      baseURL: server.url,
      permissions: { defaultMode: "default" },
      theme: flag("light") ? "light" : "dark",
    })
  )
  if (!flag("plain")) delete env.NO_COLOR
  Object.assign(env, {
    TERM: "xterm-256color",
    ZSCODE_API_KEY: "test-storage-only",
    ZSCODE_MOTION: flag("still") ? "0" : "1",
  })
  if (process.env.WT_SESSION) env.WT_SESSION = "ui-fixture"
  for (const key of ["TERM_PROGRAM", "VSCODE_PID", "TMUX", "STY", "ZSCODE_ART"])
    if (process.env[key]) env[key] = process.env[key]
  if (flag("text")) env.ZSCODE_ART = "text"
  else if (flag("sixel")) env.ZSCODE_ART = "sixel"
  const options = flag("denied") ? ["--disallowedTools", "Read"] : []
  const child = spawn(
    process.execPath,
    [join(ROOT, "src", "cli.ts"), "--no-session-persistence", ...options],
    { env, cwd: project, stdio: "inherit", windowsHide: true, timeout: 120000 }
  )
  const [code] = await once(child, "close")
  process.exitCode = code ?? 1
} finally {
  server.close()
}
