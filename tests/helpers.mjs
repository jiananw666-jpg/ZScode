import { once } from "node:events"
import { createServer } from "node:http"
import { join, resolve } from "node:path"
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from "node:fs"
import { ROOT, loadConfig, windows, bin } from "../src/config.ts"
import { execute } from "../src/process.ts"
export function fresh(root = join(ROOT, ".test-home")) {
  mkdirSync(root, { recursive: true })
  const folder = mkdtempSync(join(root, "zs3-"))
  const project = join(folder, "项目"),
    dir = join(folder, "user")
  mkdirSync(project)
  mkdirSync(dir)
  const env = {
    ...safeEnv(),
    ZSCODE_CONFIG_DIR: dir,
    HOME: folder,
    USERPROFILE: folder,
    APPDATA: folder,
    LOCALAPPDATA: folder,
    TEMP: folder,
    TMP: folder,
  }
  return { folder, project, dir, env }
}
export function safeEnv() {
  const keep = [
    "SystemRoot",
    "COMSPEC",
    "WINDIR",
    "PATHEXT",
    "LOCALAPPDATA",
    "APPDATA",
    "SYSTEMDRIVE",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "ProgramData",
    "ICU_DATA",
  ]
  const root = process.env.SystemRoot ?? "C:\\Windows"
  return {
    ...Object.fromEntries(keep.filter((k) => process.env[k]).map((k) => [k, process.env[k]])),
    PATH:
      windows && existsSync(join(ROOT, "vendor", "node", "node.exe"))
        ? [join(root, "System32"), join(root, "System32", "WindowsPowerShell", "v1.0"), root].join(
            ";"
          )
        : process.env.PATH,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    NO_COLOR: "1",
    TERM: "dumb",
    ZSCODE_MOTION: "0",
  }
}
export function localConfig(dir, url = "http://127.0.0.1:1", mode = "default") {
  const keys = [
    "ZSCODE_CONFIG_DIR",
    "ZSCODE_API_KEY",
    "ZSCODE_BASE_URL",
    "ZSCODE_MODEL",
    "ZSCODE_AUTH_TOKEN",
    "ZSCODE_WORKTREE_ROOT",
  ]
  const old = new Map(keys.map((k) => [k, process.env[k]]))
  try {
    for (const k of keys) delete process.env[k]
    Object.assign(process.env, { ZSCODE_CONFIG_DIR: dir, ZSCODE_API_KEY: "test-storage-only" })
    writeFileSync(
      join(dir, "settings.json"),
      JSON.stringify({ baseURL: url, model: "fixture", permissions: { defaultMode: mode } })
    )
    const cfg = loadConfig()
    cfg.token()
    return cfg
  } finally {
    for (const [k, v] of old)
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
  }
}
export function reply(content, calls = []) {
  return {
    message: { role: "assistant", content, ...(calls.length ? { tool_calls: calls } : {}) },
    input: 7,
    output: 1,
    served: "fixture",
  }
}
let seq = 0
export const call = (name, args) => ({
  id: "call_" + ++seq,
  type: "function",
  function: { name, arguments: JSON.stringify(args) },
})
export async function fixture(respond) {
  const requests = []
  const server = createServer(async (req, res) => {
    try {
      let data = ""
      for await (const chunk of req) data += chunk
      const body = data ? JSON.parse(data) : {}
      requests.push({
        url: req.url,
        body,
        valid: req.headers.authorization === "Bearer test-storage-only",
      })
      if (req.url === "/models") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ data: [{ id: "fixture" }] }))
        return
      }
      if (req.url === "/v1/tools/search") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            results: [{ title: "example", url: "https://example.org/", summary: body.query }],
          })
        )
        return
      }
      if (req.url !== "/chat/completions") {
        res.writeHead(404)
        res.end()
        return
      }
      const { message } = await respond(body, requests)
      const choices = [
        { index: 0, message, finish_reason: message.tool_calls ? "tool_calls" : "stop" },
      ]
      const usage = { prompt_tokens: 7, completion_tokens: 1 }
      if (!body.stream) {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ model: body.model, choices, usage }))
        return
      }
      res.writeHead(200, { "content-type": "text/event-stream" })
      function send(obj) {
        res.write("data: " + JSON.stringify(obj) + "\r\n\r\n")
      }
      if (message.content) {
        for (const text of [message.content.slice(0, 1), message.content.slice(1)])
          send({ choices: [{ index: 0, delta: { content: text } }] })
      }
      if (message.tool_calls) {
        for (const [index, c] of message.tool_calls.entries()) {
          send({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index,
                      id: c.id,
                      type: c.type,
                      function: {
                        name: c.function.name,
                        arguments: c.function.arguments.slice(0, 4),
                      },
                    },
                  ],
                },
              },
            ],
          })
          send({
            choices: [
              {
                delta: {
                  tool_calls: [{ index, function: { arguments: c.function.arguments.slice(4) } }],
                },
              },
            ],
          })
        }
      }
      send({
        model: body.model,
        choices: [{ delta: {}, finish_reason: choices[0].finish_reason }],
        usage,
      })
      res.end("data: [DONE]\n\n")
    } catch (e) {
      res.writeHead(500)
      res.end("test error " + e.message)
    }
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  return {
    requests,
    url: "http://127.0.0.1:" + server.address().port,
    close() {
      server.closeAllConnections()
      server.close()
    },
  }
}

export async function gitTestRepo(project, worktreeRoot) {
  if (!worktreeRoot || resolve(worktreeRoot) !== worktreeRoot || /^[cC]:/.test(worktreeRoot))
    throw Error("先指定已确认的工作树测试目录")
  const signal = AbortSignal.timeout(30000)
  async function git(...args) {
    const r = await execute(
      bin.git,
      ["-c", "core.hooksPath=" + join(project, "unused-hooks"), ...args],
      project,
      signal,
      17000,
      {
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: join(project, "unused-config"),
        HOME: project,
        USERPROFILE: project,
      }
    )
    if (r.exitCode) throw Error(r.stderr)
    return r.stdout
  }
  await git("init", "-b", "main")
  // 将测试仓库的换行规则固定下来，避免系统与隔离 Git 配置不同导致虚假脏文件。
  await git("config", "--local", "core.autocrlf", "false")
  writeFileSync(join(project, "AGENTS.md"), "ZSCODE_WORKTREE_ROOT=" + worktreeRoot + "\n")
  writeFileSync(join(project, "hello.txt"), "example for isolated worktree")
  await git("add", "--", "hello.txt", "AGENTS.md")
  await git(
    "-c",
    "user.name=ZScode Test",
    "-c",
    "user.email=test@localhost",
    "commit",
    "-m",
    "isolated fixture"
  )
  return git
}
