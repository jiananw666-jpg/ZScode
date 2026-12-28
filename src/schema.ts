interface Field {
  type: "string" | "integer" | "boolean" | "array"
  description?: string
  enum?: string[]
  minimum?: number
  maximum?: number
  items?:
    | { type: "string" }
    | {
        type: "object"
        properties: Record<string, Field>
        required: string[]
        additionalProperties: false
      }
}
export interface ToolDefinition {
  type: "function"
  function: {
    name: string
    description: string
    parameters: {
      type: "object"
      properties: Record<string, Field>
      required: string[]
      additionalProperties: false
    }
  }
}

const str = (description?: string, values?: string[]): Field => ({
  type: "string",
  description,
  enum: values,
})
const num = (minimum: number, maximum: number): Field => ({ type: "integer", minimum, maximum })
const flag: Field = { type: "boolean" }
const list: Field = { type: "array", items: { type: "string" } }
const path = str("项目根目录下的相对路径，或项目内的绝对路径")
const steps: Field = {
  type: "array",
  items: {
    type: "object",
    properties: { tool: str(), args: str("该工具参数的 JSON 字符串") },
    required: ["tool", "args"],
    additionalProperties: false,
  },
}
const options: Field = {
  type: "array",
  items: {
    type: "object",
    properties: { label: str(), description: str() },
    required: ["label"],
    additionalProperties: false,
  },
}
const questions: Field = {
  type: "array",
  items: {
    type: "object",
    properties: { question: str(), header: str(), options, multiSelect: flag },
    required: ["question"],
    additionalProperties: false,
  },
}
function describe(
  name: string,
  description: string,
  properties: Record<string, Field>,
  required: string[] = []
): ToolDefinition {
  return {
    type: "function",
    function: {
      name,
      description,
      parameters: { type: "object", properties, required, additionalProperties: false },
    },
  }
}

export const definitions = [
  describe(
    "Read",
    "读取项目文本文件。offset 从第 1 行开始，可限制行数。",
    { file_path: path, offset: num(1, 10000000), limit: num(1, 4000) },
    ["file_path"]
  ),
  describe("Write", "创建文本文件，覆盖前先 Read。", { file_path: path, content: str() }, [
    "file_path",
    "content",
  ]),
  describe(
    "Edit",
    "在已读取的文件中精确替换文字。多处匹配时指定 replace_all。",
    { file_path: path, old_string: str(), new_string: str(), replace_all: flag },
    ["file_path", "old_string", "new_string"]
  ),
  describe(
    "NotebookEdit",
    "插入、替换或删除笔记本单元格。先 Read。cell_index 从 0 开始。",
    {
      notebook_path: path,
      cell_id: str(),
      cell_index: num(0, 100000),
      cell_type: str("单元类型", ["code", "markdown", "raw"]),
      new_source: str(),
      edit_mode: str("默认 replace", ["replace", "insert", "delete"]),
    },
    ["notebook_path"]
  ),
  describe(
    "Glob",
    "按 glob 表达式查找项目文件，例如 **/*.ts。",
    { pattern: str(), path, limit: num(1, 500) },
    ["pattern"]
  ),
  describe(
    "Grep",
    "使用正则搜索项目内容，可按 glob 缩小范围。",
    {
      pattern: str(),
      path,
      glob: str(),
      output_mode: str("输出模式", ["content", "files_with_matches", "count"]),
      "-i": flag,
      "-n": flag,
      "-C": num(0, 15),
      head_limit: num(1, 500),
    },
    ["pattern"]
  ),
  describe(
    "PowerShell",
    "在当前项目执行 PowerShell 命令。简单检查可自动审批，其他命令先由终端请求确认。",
    { command: str(), description: str(), timeout: num(100, 300000), run_in_background: flag },
    ["command"]
  ),
  describe(
    "WebFetch",
    "读取公开 HTTPS 网页的文本。禁止私网、本机和带凭证的地址。",
    { url: str(), prompt: str("可选，指明关注的问题") },
    ["url"]
  ),
  describe(
    "WebSearch",
    "按关键词检索网络，返回标题、链接和摘要。",
    { query: str(), count: num(1, 10), allowed_domains: list, blocked_domains: list },
    ["query"]
  ),
  describe("AskUserQuestion", "请求用户作出选择或补充信息。支持多问题。", {
    questions,
    question: str(),
    options,
  }),
  describe("EnterPlanMode", "进入只读规划模式，整理证据和计划。", { reason: str() }),
  describe("ExitPlanMode", "展示完整计划并请求用户批准退出规划模式。", { plan: str() }, ["plan"]),
  describe(
    "EnterWorktree",
    "在已指定的独立目录新建 Git 工作树，从 HEAD 创建分支。",
    { name: str("仅用英文字母、数字、下划线和短横线") },
    ["name"]
  ),
  describe(
    "ExitWorktree",
    "回到原目录。默认保留工作树。remove 只清理自己新建且干净、无新提交的工作树，需明确授权。",
    { action: str("选择处理方式", ["keep", "remove"]) }
  ),
  describe(
    "Agent",
    "创建隔离上下文的子助手完成明确任务，可在后台执行。Explore 和 Plan 只读。",
    {
      description: str(),
      name: str(),
      subagent_type: str("类型", ["Explore", "Plan", "general-purpose"]),
      prompt: str(),
      run_in_background: flag,
    },
    ["prompt"]
  ),
  describe("ListAgents", "列出当前会话的子助手、后台任务、状态、输出与编号。", {}),
  describe(
    "SendMessage",
    "向当前会话内已创建的子助手追加任务并继续其上下文。",
    { to: str("助手名称或编号"), message: str() },
    ["to", "message"]
  ),
  describe("TaskStop", "终止当前会话内仍在运行的后台任务或子助手。", { task_id: str() }, ["task_id"]),
  describe(
    "Skill",
    "加载并执行内置技能，技能指令会返回给当前助手继续执行。",
    { skill: str("内置技能", ["simplify", "code-review", "verify"]), args: str() },
    ["skill"]
  ),
  describe(
    "ReportFindings",
    "在本地会话保存和展示可核查的问题与验证结果。",
    { title: str(), summary: str(), findings: list },
    ["findings"]
  ),
  describe("Workflow", "按顺序执行多个工具调用，每步独立做权限检查，遇到失败停止。", { steps }, [
    "steps",
  ]),
  describe(
    "CronCreate",
    "在当前交互进程内按本地时间创建定时任务。标准五段式 cron，进程退出即结束。",
    { cron: str(), prompt: str(), recurring: flag },
    ["cron", "prompt"]
  ),
  describe("CronList", "查看当前进程的定时任务和单次提醒。", {}),
  describe("CronDelete", "取消一项会话内的定时任务或单次提醒。", { id: str() }, ["id"]),
  describe(
    "ScheduleWakeup",
    "在当前交互进程延迟若干秒后触发一次任务。",
    { delay_seconds: num(1, 604800), prompt: str(), reason: str() },
    ["delay_seconds"]
  ),
]
const byName = new Map(definitions.map((d) => [d.function.name, d.function.parameters]))
export type Args = Record<string, unknown>
function validate(
  obj: unknown,
  fields: Record<string, Field>,
  required: string[]
): asserts obj is Args {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw Error("工具参数必须是对象")
  for (const key of required) if (!Object.hasOwn(obj, key)) throw Error("缺少必填项 " + key)
  for (const [key, value] of Object.entries(obj)) {
    if (!Object.hasOwn(fields, key)) throw Error("不支持的参数 " + key)
    const field = fields[key]!
    if (field.type === "integer") {
      if (
        typeof value !== "number" ||
        !Number.isSafeInteger(value) ||
        value < field.minimum! ||
        value > field.maximum!
      )
        throw Error(key + " 数值越界")
    } else if (field.type === "array") {
      if (!Array.isArray(value) || value.length > 100) throw Error(key + " 需要数组且最多 100 项")
      for (const v of value) {
        const item = field.items!
        if (item.type === "object") validate(v, item.properties, item.required)
        else if (typeof v !== "string") throw Error(key + " 需要字符串列表")
      }
    } else if (typeof value !== field.type || (field.enum && !field.enum.includes(value as string))) {
      throw Error(key + " 类型或取值错误")
    }
  }
}
export function argumentsFor(name: string, obj: unknown) {
  const def = byName.get(name)
  if (!def) throw Error("未知工具 " + name)
  validate(obj, def.properties, def.required)
  return obj
}
export function requiredText(input: Args, name: string) {
  const s = input[name]
  if (typeof s !== "string" || !s.trim() || s.includes("\0")) throw Error("缺少有效的 " + name)
  return s
}
