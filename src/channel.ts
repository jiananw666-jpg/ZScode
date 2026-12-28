import { randomUUID } from "node:crypto"
import { stdin, stdout } from "node:process"
import type { Config } from "./config.ts"
import { Engine, errorText, type Options } from "./engine.ts"
import { isMap } from "./rpc.ts"

type Packet = Record<string, unknown>
type Pending = { id: string; accept: (answer: unknown) => void }
interface StreamOptions {
  config: Config
  options: Options
  resume?: string | true
  controls: boolean
  submit: (prompt: string, app: Engine, isCancelled: () => boolean) => Promise<string>
}

// 逐行读取，不把控制消息排在正在等待的用户输入后。用户任务始终按收到的顺序执行。
export async function runChannel({ config, options, resume, controls, submit }: StreamOptions) {
  let current = "",
    closed = false,
    failed = false,
    pending: Pending | undefined,
    cancelled = false
  const emit = (data: Packet) => stdout.write(JSON.stringify(data) + "\n")
  function control(request: Packet) {
    if (closed || cancelled) throw Error("调用方已关闭输入，操作未获准")
    if (pending) throw Error("还有一项控制请求等待回复")
    const id = randomUUID()
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending = undefined
        reject(Error("等待调用方回复超时，操作未获准"))
      }, 120000)
      pending = {
        id,
        accept: (value) => {
          clearTimeout(timer)
          pending = undefined
          resolve(value)
        },
      }
      emit({ type: "control_request", request_id: id, parent_id: current, request })
    })
  }
  const app = new Engine(config, process.cwd(), {
    ...options,
    events: {
      event: (e) => {
        options.events?.event?.(e)
        emit({ ...e, request_id: current })
      },
      text: (text) => emit({ type: "delta", request_id: current, text }),
      ...(controls
        ? {
            confirm: async (tool: string, detail: string) =>
              (await control({ subtype: "can_use_tool", tool, detail })) === true,
            ask: async (question: string, choices: string[], multiple: boolean) => {
              const answer = await control({ subtype: "question", question, choices, multiple })
              return typeof answer === "string" ? answer : ""
            },
          }
        : {}),
    },
  })
  function interrupt() {
    cancelled = true
    pending?.accept(false)
    app.cancel()
  }
  const ids = new Set<string>()
  const dropped = new Set<string>()
  let work = Promise.resolve()
  function record(line: string) {
    if (!line.trim()) return
    let id = ""
    try {
      let message: unknown
      try {
        message = JSON.parse(line)
      } catch {
        throw Error("输入应为每行一个 JSON 对象")
      }
      if (!isMap(message)) throw Error("输入消息格式错误")
      if (message.type === "control_response") {
        if (!pending || message.request_id !== pending.id) throw Error("没有匹配的审批或提问")
        pending.accept(message.answer)
        return
      }
      id = String(message.request_id ?? randomUUID())
      if (!/^[a-zA-Z0-9_.:-]{1,100}$/.test(id) || ids.has(id)) throw Error("请求编号无效或重复")
      if (message.type === "control_request") {
        const kind = isMap(message.request) ? message.request.subtype : undefined
        if (kind === "interrupt") {
          const target = current || ids.values().next().value
          if (current) interrupt()
          else if (target) dropped.add(target)
          emit({
            type: "control_response",
            request_id: id,
            response: { interrupted: !!target, active: target || null },
          })
        } else if (kind === "status") {
          emit({
            type: "control_response",
            request_id: id,
            response: {
              active: current || null,
              queued: ids.size - (current ? 1 : 0),
              session_id: app.record.id,
              model: config.model,
              mode: app.mode,
            },
          })
        } else throw Error("未知控制请求")
        return
      }
      if (message.type !== "user") throw Error("仅接收 user 或控制消息")
      const prompt = isMap(message.message) ? message.message.content : message.content
      if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 200000)
        throw Error("请输入不超过 20 万字的文本任务")
      if (ids.size >= 32) throw Error("等待处理的任务已满")
      ids.add(id)
      work = work.then(async () => {
        current = id
        cancelled = dropped.delete(id)
        try {
          if (cancelled) throw Error("已取消")
          const result = await submit(prompt, app, () => cancelled)
          options.events?.event?.({ type: "result", ok: true })
          emit({
            type: "result",
            request_id: id,
            session_id: app.record.id,
            subtype: "success",
            is_error: false,
            result,
            model: config.model,
            usage: { input_tokens: app.record.input, output_tokens: app.record.output },
            estimated_cost: app.estimatedCost,
          })
        } catch (error) {
          failed = true
          options.events?.event?.({ type: "result", ok: false })
          emit({
            type: "result",
            request_id: id,
            session_id: app.record.id,
            subtype: cancelled ? "interrupted" : "error",
            is_error: true,
            result: cancelled ? "已取消" : errorText(error),
          })
        } finally {
          ids.delete(id)
          current = ""
        }
      })
    } catch (error) {
      failed = true
      emit({ type: "error", request_id: id, message: errorText(error) })
    }
  }
  process.on("SIGINT", interrupt)
  try {
    if (resume) await app.reset(resume)
    await app.initialize()
    options.events?.event?.({ type: "ready" })
    emit({
      type: "system",
      subtype: "init",
      protocol: 1,
      model: config.model,
      session_id: app.record.id,
      tools: app.names,
      skills: app.extensions.names(),
      coding_rules: "full",
    })
    stdin.setEncoding("utf8")
    let buffer = ""
    for await (const chunk of stdin) {
      buffer += chunk
      let i
      while ((i = buffer.indexOf("\n")) >= 0) {
        if (i > 1024 * 1024) throw Error("单行 JSON 超限")
        record(buffer.slice(0, i))
        buffer = buffer.slice(i + 1)
      }
      if (buffer.length > 1024 * 1024) throw Error("单行 JSON 超限")
    }
    if (buffer) record(buffer)
    closed = true
    pending?.accept(false)
    await work
  } catch (error) {
    failed = true
    closed = true
    interrupt()
    await work
    emit({ type: "error", message: errorText(error) })
  } finally {
    process.off("SIGINT", interrupt)
    await app.close()
    if (failed) process.exitCode = 1
  }
}
