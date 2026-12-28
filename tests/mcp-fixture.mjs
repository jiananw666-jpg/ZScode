import { createInterface } from "node:readline"
import { appendFileSync } from "node:fs"
const log = process.argv[2]
const send = (v) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...v }) + "\n")
let ready = false,
  failList = false
for await (const line of createInterface({ input: process.stdin })) {
  const { method, id, params } = JSON.parse(line)
  if (log) appendFileSync(log, method + "\n")
  const done = (result) => send({ id, result })
  if (method === "initialize") {
    if (process.env.ZSCODE_API_KEY || process.env.DEEPSEEK_API_KEY) throw Error("credential leaked")
    done({
      protocolVersion: params.protocolVersion,
      capabilities: {
        resources: {},
        tools: { listChanged: true },
        tasks: { requests: { tools: { call: {} } }, cancel: {} },
      },
      serverInfo: { name: "sample", version: "1" },
    })
  } else if (method === "notifications/initialized") ready = true
  else if (!ready) throw Error("not initialized")
  else if (method === "tools/list") {
    if (failList) send({ id, error: { code: -32603, message: "tool list unavailable" } })
    else if (params.cursor === "p2")
      done({
        tools: [
          {
            name: "wait",
            inputSchema: { type: "object", properties: {} },
            execution: { taskSupport: "required" },
          },
        ],
      })
    else
      done({
        tools: [
          {
            name: "echo",
            description: "echo a sample",
            inputSchema: {
              type: "object",
              properties: { text: { type: "string" } },
              required: ["text"],
              additionalProperties: false,
            },
          },
        ],
        nextCursor: "p2",
      })
  } else if (method === "tools/call" && params.name === "echo") {
    if (params.arguments.text === "delay") continue
    if (params.arguments.text === "break-refresh") failList = true
    if (failList || params.arguments.text === "refresh")
      send({ method: "notifications/tools/list_changed" })
    done({
      content: [{ type: "text", text: "echo: " + params.arguments.text }],
      isError: params.arguments.text === "fail",
    })
  } else if (method === "tools/call" && params.name === "wait" && params.task)
    done({ task: { taskId: "T1", status: "working" } })
  else if (method === "resources/list")
    done({ resources: [{ uri: "notes://first", name: "示例" }] })
  else if (method === "resources/read" && params.uri === "notes://first")
    done({ contents: [{ uri: params.uri, text: "first-note" }] })
  else if (method === "tasks/get" && params.taskId === "T1")
    done({ taskId: params.taskId, status: "completed" })
  else if (method === "tasks/get") send({ id, error: { code: -32602, message: "unknown task" } })
  else if (method === "tasks/cancel") done({ taskId: params.taskId, status: "cancelled" })
  else if (method === "tasks/result") done({ content: [{ type: "text", text: "wait completed" }] })
  else if (id !== undefined) send({ id, error: { code: -32601, message: "unknown" } })
}
