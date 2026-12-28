import { Engine, type Options } from "./engine.ts"
import { loadConfig, type Config, type Mode } from "./config.ts"
export { Engine, errorText, type Options, type Events } from "./engine.ts"
export { loadConfig, VERSION, type Config, type Mode, type Settings } from "./config.ts"
export { estimate, type Meter, type Pricing } from "./usage.ts"
export { definitions, argumentsFor, type ToolDefinition } from "./schema.ts"
export type { ChatInput, ChatMessage, Complete, Reply, ToolCall } from "./api.ts"

export interface SessionOptions extends Options {
  cwd?: string
  config?: Config
  model?: string
  settings?: string
  permissionMode?: Mode
  resume?: string | true
}

// 会话的所有资源由调用者持有。单次请求则使用 query 自动关闭。
export async function openSession(options: SessionOptions = {}) {
  const { cwd, config, model, settings, permissionMode, resume, ...opts } = options
  if (config && (model || settings || permissionMode))
    throw Error("传入 config 时请在配置对象内设置模型与权限")
  opts.signal?.throwIfAborted()
  const app = new Engine(
    config ?? loadConfig({ model, settings, permissionMode }),
    cwd ?? process.cwd(),
    opts
  )
  try {
    if (resume) await app.reset(resume)
    await app.initialize()
    return app
  } catch (error) {
    await app.close()
    throw error
  }
}
export async function query(
  prompt: string,
  options: SessionOptions & { skill?: string; images?: string[] } = {}
) {
  const { skill, images, ...opts } = options
  const app = await openSession(opts)
  try {
    const text = await app.turn(prompt, skill, images)
    return {
      text,
      sessionId: app.record.id,
      model: app.config.model,
      ...(app.estimatedCost ? { estimatedCost: app.estimatedCost } : {}),
      usage: { input: app.record.input, output: app.record.output },
    }
  } finally {
    await app.close()
  }
}
