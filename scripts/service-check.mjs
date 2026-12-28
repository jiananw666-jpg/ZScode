import { loadConfig, official, pro, defaultModel } from "../src/config.ts"
import { chat, listModels, search } from "../src/api.ts"
const config = loadConfig()
if (config.baseURL !== official || new URL(config.searchURL).origin !== official)
  throw Error("仅允许官方 DeepSeek 端点")
const signal = AbortSignal.timeout(85000)
const info = { selected: config.model, tests: [] }
async function check(name, run) {
  try {
    const result = await run()
    info.tests.push({ name, ...result })
  } catch (e) {
    info.tests.push({
      name,
      ok: false,
      status: e.message.match(/HTTP \d{3}/)?.[0] ?? "网络或本机凭证不可用",
    })
  }
}
await check("models", async () => {
  const models = await listModels(config, signal)
  return {
    ok: models.includes(pro) && models.includes(defaultModel),
    pro: models.includes(pro),
    flash: models.includes(defaultModel),
  }
})
if (process.argv.includes("--live")) {
  await check("model", async () => {
    const result = await chat(config)({
      messages: [{ role: "user", content: "Reply with exactly ZSCODE_OK." }],
      tools: [],
      limit: 24,
      signal,
    })
    return {
      ok: result.message.content?.trim() === "ZSCODE_OK",
      model: result.served,
      tokens: result.input + result.output,
    }
  })
  await check("WebSearch", async () => {
    const found = await search(
      config,
      "DeepSeek API documentation site:api-docs.deepseek.com",
      2,
      signal
    )
    return {
      ok: found.some((r) => new URL(r.url).hostname === "api-docs.deepseek.com"),
      count: found.length,
    }
  })
}
console.log(JSON.stringify(info))
if (info.tests.some((t) => !t.ok)) process.exitCode = 1
