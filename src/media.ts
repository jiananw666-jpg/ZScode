import { readFileSync, statSync } from "node:fs"
import { join, relative, extname } from "node:path"
import { ROOT } from "./config.ts"
import type { Args } from "./schema.ts"

function bytes(path: string, limit: number) {
  const stat = statSync(path)
  if (!stat.isFile() || stat.size > limit) throw Error("媒体文件太大，请分段或缩小后重试")
  return readFileSync(path)
}
function pageRange(s: string, count: number) {
  const m = /^(\d+)(?:-(\d+))?$/.exec(s)
  if (!m) throw Error("pages 使用单页或连续页范围，例如 1-3")
  const first = Number(m[1]),
    last = Number(m[2] ?? m[1])
  if (first < 1 || last > count || last < first || last - first >= 20)
    throw Error("页码超出范围或一次超过 20 页")
  return { first, last }
}
async function pdf(path: string, args: Args, signal: AbortSignal) {
  const data = Uint8Array.from(bytes(path, 64 * 1024 * 1024))
  const lib = await import("pdfjs-dist/legacy/build/pdf.mjs")
  const source = join(ROOT, "node_modules", "pdfjs-dist").replaceAll("\\", "/")
  const task = lib.getDocument({
    data,
    verbosity: 0,
    useSystemFonts: false,
    disableFontFace: true,
    cMapUrl: source + "/cmaps/",
    cMapPacked: true,
    standardFontDataUrl: source + "/standard_fonts/",
  })
  const stop = () => {
    void task.destroy().catch(() => {})
  }
  signal.addEventListener("abort", stop, { once: true })
  try {
    const doc = await task.promise
    const count = doc.numPages
    const { first, last } = pageRange(String(args.pages ?? "1-" + Math.min(count, 10)), count)
    let content = ""
    for (let i = first; i <= last; i++) {
      signal.throwIfAborted()
      const p = await doc.getPage(i)
      const text = await p.getTextContent()
      content +=
        "\n[第 " +
        i +
        " 页]\n" +
        text.items.map((t) => ("str" in t ? t.str + (t.hasEOL ? "\n" : " ") : "")).join("")
      p.cleanup()
      if (content.length > 58000)
        return { content: content.slice(0, 58000), pageCount: count, first, last: i, more: true }
    }
    return { content, pageCount: count, first, last, more: last < count }
  } finally {
    signal.removeEventListener("abort", stop)
    await task.destroy()
  }
}
export async function readMedia(root: string, path: string, args: Args, signal: AbortSignal) {
  signal.throwIfAborted()
  const file = relative(root, path)
  if (extname(path).toLowerCase() === ".pdf") return { file, ...(await pdf(path, args, signal)) }
  const b = bytes(path, 16 * 1024 * 1024)
  if (b.toString("hex", 0, 8) === "89504e470d0a1a0a") {
    if (b.length < 24 || b.readUInt32BE(16) * b.readUInt32BE(20) > 32000000)
      throw Error("PNG 尺寸超限")
  } else if (!(b[0] === 255 && b[1] === 216) || b[2] !== 255) {
    if (b.toString("ascii", 0, 3) !== "GIF" && b.toString("ascii", 8, 12) !== "WEBP")
      throw Error("未识别到支持的图片格式")
  }
  const { loadImage, createCanvas } = await import("@napi-rs/canvas")
  const image = await loadImage(b)
  const { width, height } = image
  if (!width || !height || width * height > 32000000) throw Error("图片像素数超出限制")
  signal.throwIfAborted()
  const ratio = Math.min(1, 1280 / Math.max(width, height))
  const canvas = createCanvas(
    Math.max(1, Math.round(width * ratio)),
    Math.max(1, Math.round(height * ratio))
  )
  const ctx = canvas.getContext("2d")
  ctx.fillStyle = "#ffffff"
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
  const url =
    canvas.width * canvas.height <= 150000
      ? canvas.toDataURL("image/png")
      : canvas.toDataURL("image/jpeg", 0.82)
  const thumb = createCanvas(32, 16).getContext("2d")
  thumb.drawImage(canvas, 0, 0, 32, 16)
  const pixels = thumb.getImageData(0, 0, 32, 16).data
  const ramp = "@%#*+=-:. "
  let preview = ""
  for (let i = 0; i < pixels.length; i += 4) {
    const light = pixels[i]! * 0.299 + pixels[i + 1]! * 0.587 + pixels[i + 2]! * 0.114
    preview += ramp[Math.round((light * 9) / 255)]
    if (i % 128 === 124) preview += "\n"
  }
  return {
    file,
    width,
    height,
    content: "图片 " + width + " × " + height + "，明暗缩略图\n" + preview,
    more: false,
    image: url,
  }
}
export const isMedia = (s: string) => /\.(?:png|jpe?g|webp|gif|pdf)$/i.test(s)
