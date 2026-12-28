import type { Args } from "./schema.ts"
import { isMap } from "./rpc.ts"

// 脚本只在独立的 WebAssembly 解释器中运行，宿主仅交换 JSON。没有注入文件、命令、模块、网络或运行时对象。
const bootstrap = String.raw`
"use strict";
{
  const queue=[], pending=new Map()
  let serial=0, done=false, error, result
  const unavailable=()=>{throw new Error("工作流不能读取当前时间或使用随机数")}
  Math.random=unavailable
  globalThis.Date=class extends Date{
    constructor(...x){if(!x.length)unavailable();super(...x)}
    static now(){return unavailable()}
  }
  globalThis.agent=(prompt,options={})=>new Promise((resolve,reject)=>{
    if(typeof prompt!=="string"||!prompt.trim())throw new Error("agent 需要明确的任务")
    if(++serial>1000)throw new Error("本次工作流超过 1000 次委派")
    pending.set(serial,{resolve,reject})
    queue.push({type:"agent",id:serial,prompt,options})
  })
  globalThis.phase=name=>queue.push({type:"phase",text:String(name)})
  globalThis.log=(...args)=>queue.push({type:"log",text:args.map(v=>typeof v==="string"?v:JSON.stringify(v)).join(" ")})
  globalThis.parallel=async jobs=>{
    if(!Array.isArray(jobs)||jobs.length>4096)throw new Error("parallel 接受最多 4096 项的列表")
    return Promise.all(jobs.map(j=>typeof j==="function"?j():j))
  }
  globalThis.pipeline=(items,...stages)=>parallel(items.map((item,index)=>async()=>{
    let v=item
    for(const stage of stages)v=await stage(v,index)
    return v
  }))
  globalThis.__finish=(v,e)=>{done=true;result=v;if(e)error=String(e)}
  globalThis.__read=()=>JSON.stringify({queue:queue.splice(0),done,result,error})
  globalThis.__respond=items=>{
    for(const {id,ok,value} of items){
      const entry=pending.get(id)
      if(!entry)throw new Error("未知步骤编号")
      pending.delete(id)
      if(ok)entry.resolve(value)
      else entry.reject(new Error(String(value)))
    }
  }
}
`
export interface AgentJob {
  id: number
  prompt: string
  options: Args
}
interface Packet {
  type: string
  id: number
  prompt: string
  options: Args
  text?: string
}
interface Batch {
  queue: Packet[]
  done: boolean
  error?: string
  result?: unknown
}
export async function evaluateScript(
  script: string,
  params: unknown,
  signal: AbortSignal,
  event: (type: string, text: string) => void,
  run: (job: AgentJob) => Promise<unknown>
) {
  if (!script.trim() || Buffer.byteLength(script) > 256 * 1024)
    throw Error("脚本不能为空或超过 256 KiB")
  if (/\bimport\s*(?:\(|['"{*]|\w)/.test(script)) throw Error("工作流脚本禁止加载外部模块")
  const { newQuickJSWASMModuleFromVariant } = await import("quickjs-emscripten-core")
  const lib = await newQuickJSWASMModuleFromVariant(import("@jitl/quickjs-wasmfile-release-sync"))
  const vm = lib.newContext()
  const rt = vm.runtime
  let until = 0,
    elapsed = 0
  rt.setMemoryLimit(32 * 1024 * 1024)
  rt.setMaxStackSize(512 * 1024)
  rt.setInterruptHandler(() => signal.aborted || performance.now() > until)
  function exec(code: string) {
    signal.throwIfAborted()
    const start = performance.now()
    if (elapsed >= 5000) throw Error("工作流脚本超出计算时限")
    until = start + Math.min(750, 5000 - elapsed)
    try {
      const value = vm.unwrapResult(vm.evalCode(code, "flow.js", { type: "global" }))
      try {
        if (vm.typeof(value) === "string") return vm.getString(value)
        return ""
      } finally {
        value.dispose()
      }
    } finally {
      elapsed += performance.now() - start
    }
  }
  function pump() {
    const start = performance.now()
    until = start + Math.min(750, 5000 - elapsed)
    let count = 0
    while (rt.hasPendingJob()) {
      signal.throwIfAborted()
      const result = rt.executePendingJobs(128)
      if (result.error) {
        const msg = vm.dump(result.error)
        result.error.dispose()
        throw Error("工作流脚本失败 " + String(msg?.message ?? msg))
      }
      count += result.value
      if (count > 50000 || performance.now() > until) throw Error("工作流脚本超出计算时限")
    }
    elapsed += performance.now() - start
  }
  try {
    exec(bootstrap)
    const body = script.replace(/^\s*export\s+const\s+meta\s*=/, "const meta =")
    exec(
      "globalThis.args=JSON.parse(" +
        JSON.stringify(JSON.stringify(params)) +
        ");\n(async()=>{\n" +
        body +
        "\n})().then(v=>__finish(v),e=>__finish(null,String(e)||'脚本失败'));void 0"
    )
    let total = 0
    for (;;) {
      pump()
      const state = exec("__read()")
      if (state.length > 1024 * 1024) throw Error("脚本单批结果超过 1 MiB")
      const batch = JSON.parse(state) as Batch
      if (!isMap(batch) || !Array.isArray(batch.queue) || batch.queue.length > 4096)
        throw Error("脚本输出格式异常")
      if (batch.error) throw Error("工作流脚本失败 " + String(batch.error).slice(0, 1200))
      const jobs: AgentJob[] = []
      for (const msg of batch.queue) {
        if (msg.type === "phase" || msg.type === "log")
          event(msg.type, String(msg.text ?? "").slice(0, 1000))
        else if (
          msg.type === "agent" &&
          Number.isSafeInteger(msg.id) &&
          msg.id === ++total &&
          total <= 1000 &&
          typeof msg.prompt === "string" &&
          isMap(msg.options)
        )
          jobs.push(msg)
        else throw Error("工作流请求无效")
      }
      if (batch.done) {
        if (jobs.length) throw Error("请等待所有子任务完成再返回结果")
        return batch.result ?? null
      }
      if (!jobs.length) throw Error("工作流等待了无法完成的 Promise")
      if (jobs.length > 1 && jobs.some((j) => j.options.mode === "edit"))
        throw Error("可写的子任务必须串行 await")
      const completed = []
      for (let i = 0; i < jobs.length; i += 4) {
        signal.throwIfAborted()
        const group = jobs.slice(i, i + 4)
        const results = await Promise.allSettled(group.map(run))
        for (const [index, outcome] of results.entries()) {
          const id = group[index]!.id
          completed.push(
            outcome.status === "fulfilled"
              ? { id, ok: true, value: outcome.value }
              : { id, ok: false, value: String(outcome.reason).slice(0, 2500) }
          )
        }
      }
      const data = JSON.stringify(completed)
      if (data.length > 4 * 1024 * 1024) throw Error("单批子任务返回超过 4 MiB")
      exec("__respond(JSON.parse(" + JSON.stringify(data) + "))")
    }
  } finally {
    vm.dispose()
  }
}
