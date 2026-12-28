import { join } from "node:path"
import { writeFileSync, readFileSync } from "node:fs"
import { ROOT, loadConfig, official, modelFor } from "../src/config.ts"
import { Engine } from "../src/engine.ts"
import { fresh } from "../tests/helpers.mjs"
import { chat } from "../src/api.ts"

const original = loadConfig()
if (original.baseURL !== official || original.searchURL !== official + "/v1/tools/search")
  throw Error("仅测试官方服务")
const { project, dir } = fresh()
const rules = readFileSync(join(ROOT, "rules", "coding.md"), "utf8").trim()
const config = {
  ...original,
  dir,
  settings: {},
  model: modelFor(official, process.argv.includes("--flash") ? "flash" : "pro"),
  mode: "default",
  maxTokens: 180,
  rules,
}
const calls = [],
  replies = []
const complete = chat(config)
const app = new Engine(config, project, {
  persist: false,
  interactive: true,
  maxTurns: 4,
  tools: process.argv.includes("--full")
    ? undefined
    : ["Read", "Agent", "ListAgents", "SendMessage", "WebSearch", "WebFetch", "Skill", "Grep"],
  events: {
    text: process.argv.includes("--stream") ? () => {} : undefined,
    event: (event) => {
      if (event.type === "tool_end")
        calls.push({ name: event.name, ok: event.ok, child: !!event.actor })
    },
    confirm: async (name, detail) =>
      (name === "WebSearch" &&
        detail.endsWith("DeepSeek API documentation site:api-docs.deepseek.com")) ||
      (name === "WebFetch" && detail.endsWith("https://example.com/")),
  },
  complete: async (options) => {
    if (!options.messages[0].content.includes(rules)) throw Error("规范缺失")
    if (process.argv.includes("--full") && options.onText && options.tools.length !== 38)
      throw Error("完整工具清单缺失")
    const response = await complete(options)
    replies.push({
      model: response.served,
      input: response.input,
      output: response.output,
      full: true,
      tools: options.tools.length,
      stream: !!options.onText,
    })
    return response
  },
})
writeFileSync(join(project, "only.txt"), "TANGERINE_4156\n")
const result = {}
try {
  if (process.argv.includes("--vision")) {
    const { createCanvas } = await import("@napi-rs/canvas")
    const canvas = createCanvas(144, 144)
    const ctx = canvas.getContext("2d")
    ctx.fillStyle = "#e32929"
    ctx.fillRect(0, 0, 144, 144)
    writeFileSync(join(project, "sample.png"), canvas.toBuffer("image/png"))
    const answer = await app.turn(
      "Please use Read to open sample.png and tell me its dominant color. Your final response should be just the English color name."
    )
    result.vision = /\bred\b/i.test(answer) && calls.some((c) => c.name === "Read" && c.ok)
  }
  if (process.argv.includes("--agent")) {
    const worker = await app.call("Agent", {
      name: "读文件测试",
      subagent_type: "Explore",
      prompt:
        "Do a real Read of only.txt using your Read tool, then output just the exact one-line contents.",
    })
    result.child =
      worker.reply.trim().includes("TANGERINE_4156") &&
      calls.some((c) => c.name === "Read" && c.child && c.ok)
    result.list = (await app.call("ListAgents", {})).some(
      (x) => x.id === worker.id && x.status === "done"
    )
    const next = await app.call("SendMessage", {
      to: worker.id,
      message: "Without using tools repeat the 4 digits you just read.",
    })
    result.followup = next.reply.includes("4156")
  }
  if (process.argv.includes("--web")) {
    const hits = await app.call("WebSearch", {
      query: "DeepSeek API documentation site:api-docs.deepseek.com",
      count: 2,
    })
    const page = await app.call("WebFetch", { url: "https://example.com/" })
    result.web =
      hits.results.some((r) => r.url.includes("api-docs.deepseek.com")) &&
      page.untrustedText.includes("Example Domain")
  }
  if (process.argv.includes("--chat")) {
    const answer = await app.turn(
      "Use the Grep tool once to search this directory for TANGERINE. Reply only with the matching line text."
    )
    result.main =
      answer.includes("4156") && calls.some((c) => c.name === "Grep" && !c.child && c.ok)
  }
  if (!Object.keys(result).length || Object.values(result).some((x) => x !== true))
    process.exitCode = 1
} catch (e) {
  result.error = e.message.match(/HTTP \d{3}/)?.[0] ?? e.name
  process.exitCode = 1
} finally {
  console.log(JSON.stringify({ model: config.model, result, calls, replies }))
  await app.close()
}
