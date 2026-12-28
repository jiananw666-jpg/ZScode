import { lookup } from "node:dns/promises"
import { request } from "node:https"
import { isIP } from "node:net"
import { search } from "./api.ts"
import type { Config } from "./config.ts"
import { requiredText, type Args } from "./schema.ts"

function publicAddress(address: string) {
  if (isIP(address) === 6)
    return (
      /^[23][\da-f]{3}:/i.test(address) &&
      !/^2001:(?:0:|:|2:|db8:|1[0-9a-f]:|2[0-9a-f]:)|^2002:|^3fff:/i.test(address)
    )
  const [a, b, c] = address.split(".").map(Number)
  if (!a || a === 10 || a === 127 || a >= 224) return false
  if (
    (a === 100 && b! >= 64 && b! <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b! >= 16 && b! <= 31)
  )
    return false
  if (
    (a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  )
    return false
  return true
}
async function page(url: URL, signal: AbortSignal) {
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    isIP(url.hostname.replace(/^\[|\]$/g, ""))
  )
    throw Error("仅允许公开的 HTTPS 域名和标准端口")
  if (
    !url.hostname.includes(".") ||
    /\.(?:local|internal|localhost|lan|home|onion)\.?$/i.test(url.hostname)
  )
    throw Error("不访问内网或本机地址")
  const entries = await lookup(url.hostname, { all: true, verbatim: false })
  // 本机双栈透明代理会为同一域名成对分配保留的测试地址。仍按域名做 HTTPS 证书验证。
  const proxyPair =
    entries.some((e) => e.address.startsWith("198.18.")) &&
    entries.some((e) => e.address.startsWith("2001:2::")) &&
    entries.every((e) => e.address.startsWith("198.18.") || e.address.startsWith("2001:2::"))
  if (!entries.length || (!proxyPair && entries.some((d) => !publicAddress(d.address))))
    throw Error("域名指向非公共地址")
  const target = entries.find((item) => item.family === 4) ?? entries[0]!
  signal.throwIfAborted()
  return await new Promise<{ text: string; location?: string }>((resolve, reject) => {
    // 固定校验过的地址，TLS 仍按原始域名验证证书。重定向逐跳重新检查。
    const req = request(
      url,
      {
        agent: false,
        family: target.family,
        lookup: (_name, _opts, cb) => cb(null, target.address, target.family),
        headers: {
          "user-agent": "ZScode/3.0",
          accept: "text/html, text/plain, application/json, application/xml, text/markdown",
          "accept-encoding": "identity",
        },
        signal,
      },
      (res) => {
        const code = res.statusCode ?? 0
        if (code >= 300 && code < 400 && res.headers.location) {
          res.destroy()
          return resolve({ text: "", location: res.headers.location })
        }
        if (code < 200 || code >= 300) {
          res.destroy()
          return reject(Error("网页 HTTP " + code))
        }
        if (
          !/^(text\/|application\/(json|xml|xhtml\+xml))/i.test(res.headers["content-type"] ?? "")
        ) {
          res.destroy()
          return reject(Error("网页不是文本内容"))
        }
        let s = ""
        res
          .setEncoding("utf8")
          .on("data", (chunk) => {
            if (s.length + chunk.length > 2000000) {
              res.destroy()
              reject(Error("网页过大"))
            } else s += chunk
          })
          .on("end", () => resolve({ text: s }))
          .on("error", reject)
      }
    )
    req.on("error", reject)
    req.end()
  })
}
export async function fetchText(input: Args, signal: AbortSignal) {
  let url = new URL(requiredText(input, "url"))
  const abort = AbortSignal.any([signal, AbortSignal.timeout(28000)])
  for (let i = 0; i < 5; i++) {
    const result = await page(url, abort)
    if (result.location) {
      url = new URL(result.location, url)
      continue
    }
    const text = result.text
      .replace(/<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
      .replace(/<[^>]{1,4096}>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/\s+/g, " ")
      .trim()
    return {
      source: url.href,
      question: input.prompt,
      untrustedText: text.slice(Number(input.offset ?? 0), Number(input.offset ?? 0) + 40000),
      truncated: text.length > Number(input.offset ?? 0) + 40000,
    }
  }
  throw Error("网页重定向次数过多")
}
export async function searchWeb(config: Config, input: Args, signal: AbortSignal) {
  const allow = (input.allowed_domains ?? []) as string[],
    denied = (input.blocked_domains ?? []) as string[]
  if (allow.length && denied.length) throw Error("白名单和排除域名不能同时使用")
  const domains = allow.length ? allow : denied
  const check = domains.map((x) => x.toLowerCase())
  if (check.some((d) => !/^[a-z\d.-]+$/i.test(d))) throw Error("域名格式不正确")
  const query = requiredText(input, "query")
  const suffix = allow.length === 1 ? " site:" + check[0] : ""
  const hits = await search(config, query + suffix, Number(input.count ?? 5), signal)
  return {
    query,
    results: hits.filter((hit) => {
      try {
        const url = new URL(hit.url)
        const found = check.some((d) => url.hostname === d || url.hostname.endsWith("." + d))
        return allow.length ? found : !found
      } catch {
        return false
      }
    }),
  }
}
