import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { openSession, definitions } from "zscode"
import { ROOT, windows } from "../src/config.ts"
import { fresh, localConfig, reply } from "./helpers.mjs"

const doc = readFileSync(join(ROOT, "docs", "extensions.md"), "utf8")
const examples = Array.from(doc.matchAll(/^\x60{3}(\w+)\n([\s\S]*?)^\x60{3}/gm))
const blocks = (lang) => examples.filter((v) => v[1] === lang).map((v) => v[2])
const json = blocks("json").map((v) => JSON.parse(v))

test("用户手册的只读任务图、技能、子助手、钩子、脚本和接入样例可执行", async (t) => {
  const f = fresh()
  const config = localConfig(f.dir, undefined, "bypassPermissions")
  const [skill, role] = blocks("markdown")
  const proj = join(f.project, ".zscode")
  mkdirSync(join(proj, "skills", "inspect"), { recursive: true })
  mkdirSync(join(proj, "agents"))
  writeFileSync(join(proj, "skills", "inspect", "SKILL.md"), skill)
  writeFileSync(join(proj, "agents", "reviewer.md"), role)
  writeFileSync(join(f.project, "README.md"), "ZScode")
  mkdirSync(join(f.project, "src"))
  writeFileSync(join(f.project, "src", "a.ts"), "export {}")
  writeFileSync(join(f.project, "inspect.json"), JSON.stringify(json.find((v) => v.steps)))
  writeFileSync(join(f.project, "review.js"), blocks("js")[0])
  const hooks = json.find((v) => v.hooks).hooks
  if (!windows) {
    const guard = hooks.PreToolUse[0].hooks[0]
    guard.shell = "Bash"
    guard.command = guard.command.replace("Write-Output", "echo")
  }
  Object.assign(
    config.settings,
    { hooks },
    json.find((v) => v.pricing)
  )
  const mcp = json.find((v) => v.mcpServers)
  mcp.mcpServers.demo.command = process.execPath
  mcp.mcpServers.demo.args = mcp.mcpServers.demo.args.map((path) => join(ROOT, path))
  const session = await openSession({
    cwd: f.project,
    config,
    interactive: true,
    complete: async ({ messages }) => reply(messages.at(-1).content),
    mcpConfigs: [JSON.stringify(mcp)],
    strictMcp: true,
  })
  t.after(() => session.close())
  assert.equal(session.extensions.role("reviewer").readOnly, true)
  assert.match(session.extensions.text("inspect", "package.json"), /检查 package.json/)
  assert.ok(session.names.includes("mcp__demo__echo"))
  const flow = await session.runWorkflow({ scriptPath: "inspect.json" })
  assert.match(flow[2].result.matches[0], /ZScode/)
  assert.equal((await session.runWorkflow({ scriptPath: "review.js" })).result.length, 2)
  await assert.rejects(
    session.call("Write", { file_path: "protected", content: "blocked" }),
    /review required/
  )
  assert.equal(existsSync(join(f.project, "protected")), false)
})

test("新手示例直接调用 SDK 和逐行 JSON 命令，文档列出当前所有内置工具", () => {
  const f = fresh()
  const cli = spawnSync(
    process.execPath,
    ["src/cli.ts", "--input-format", "stream-json", "--stdio-controls"],
    {
      cwd: ROOT,
      env: f.env,
      windowsHide: true,
      encoding: "utf8",
      input: blocks("jsonl")[0],
      timeout: 16000,
    }
  )
  assert.equal(cli.status, 0, cli.stderr + cli.stdout)
  const packets = cli.stdout
    .trim()
    .split(/\r?\n/)
    .map((v) => JSON.parse(v))
  assert.ok(packets.some((v) => v.type === "result" && v.request_id === "job1" && !v.is_error))
  assert.ok(packets.some((v) => v.type === "control_response" && v.request_id === "q1"))
  const sdk = spawnSync(process.execPath, ["--input-type=module", "-e", blocks("js")[1]], {
    cwd: ROOT,
    env: f.env,
    windowsHide: true,
    encoding: "utf8",
    timeout: 16000,
  })
  assert.equal(sdk.status, 0, sdk.stderr)
  assert.match(sdk.stdout, /# 恣肆 ZScode/)
  const text = readFileSync(join(ROOT, "docs", "architecture.md"), "utf8")
  const tools = text
    .split(/\r?\n/)
    .filter((l) => l.startsWith("| ") && l.includes("、"))
    .map((l) => l.split("|")[2]?.trim())
    .filter((l) => l && /^\w+(?:、\w+)+$/.test(l))
    .flatMap((l) => l.split("、"))
  assert.deepEqual(tools.sort(), definitions.map((x) => x.function.name).sort())
})
