import { readFileSync } from "node:fs"
import { gunzipSync } from "node:zlib"
import { join } from "node:path"
import { ROOT } from "./config.ts"

// 透明底单色线稿，Windows Terminal 以 10 × 20 个逻辑像素表示一格。
interface Mask {
  width: number
  height: number
  data: Uint8Array
}
let master: { figure: Mask; name: Mask } | undefined
function artwork() {
  if (master) return master
  const bytes = gunzipSync(readFileSync(join(ROOT, "assets", "portrait.gz")), {
    maxOutputLength: 2_000_000,
  })
  let at = 0
  function read(): Mask {
    const width = bytes.readUInt16LE(at),
      height = bytes.readUInt16LE(at + 2)
    at += 4
    if (!width || !height || at + width * height > bytes.length) throw Error("线稿尺寸无效")
    const data = bytes.subarray(at, at + width * height)
    at += data.length
    return { width, height, data }
  }
  master = { figure: read(), name: read() }
  return master
}

function levels(mask: Mask, width: number, height: number) {
  const out = new Uint8Array(width * height)
  const sx = mask.width / width,
    sy = mask.height / height
  for (let y = 0; y < height; y++) {
    const y0 = y * sy,
      y1 = y0 + sy
    for (let x = 0; x < width; x++) {
      const x0 = x * sx,
        x1 = x0 + sx
      let v = 0
      for (let j = Math.floor(y0); j < Math.ceil(y1) && j < mask.height; j++) {
        const weight = Math.min(j + 1, y1) - Math.max(j, y0)
        for (let i = Math.floor(x0); i < Math.ceil(x1) && i < mask.width; i++)
          v += mask.data[j * mask.width + i]! * weight * (Math.min(i + 1, x1) - Math.max(i, x0))
      }
      out[y * width + x] = Math.round(8 * Math.min(1, v / (sx * sy * 255)))
    }
  }
  return out
}

function compress(line: string) {
  return line.replace(/\?+$/g, "").replace(/(.)\1{3,}/g, (r) => "!" + r.length + r[0])
}

// 每次仅发送新增的六行条带，已经落下的线条无需反复重绘。
function sixel(mask: Mask, width: number, height: number, light: boolean) {
  const pixels = levels(mask, width, height)
  const bands: string[] = []
  let palette = ""
  for (let i = 1; i <= 8; i++) {
    const gray = Math.round(light ? 100 - i * 12.5 : 5 + i * 11.875)
    palette += "#" + i + ";2;" + gray + ";" + gray + ";" + gray
  }
  for (let y = 0; y < height; y += 6) {
    const colors = ["", "", "", "", "", "", "", "", ""]
    const bits = new Uint8Array(9)
    for (let x = 0; x < width; x++) {
      bits.fill(0)
      for (let j = 0; j < 6 && y + j < height; j++) {
        const level = pixels[(y + j) * width + x]!
        bits[level] = bits[level]! | (1 << j)
      }
      for (let k = 1; k <= 8; k++) colors[k] += String.fromCharCode(63 + bits[k]!)
    }
    bands.push(
      colors
        .map((line, i) => {
          const data = compress(line)
          return data ? "#" + i + data : ""
        })
        .filter(Boolean)
        .join("$")
    )
  }
  return (start: number, end: number) => {
    const image = bands.slice(start / 6, Math.ceil(end / 6)).join("-")
    return '\x1bP0;1;0q"1;1;' + width + ";" + (end - start) + palette + image + "\x1b\\"
  }
}

export const entrance = [0, 65, 130, 195, 260, 325, 390, 455]
export function canDraw(plain: boolean, env = process.env, localWindowsTTY = false) {
  if (plain || env.ZSCODE_ART === "text" || env.TMUX || env.STY) return false
  if (env.ZSCODE_ART === "sixel") return true
  return (
    (!!env.WT_SESSION || (localWindowsTTY && !env.TERM_PROGRAM)) &&
    !env.VSCODE_PID &&
    !env.SSH_TTY &&
    !env.SSH_CLIENT &&
    !env.SSH_CONNECTION &&
    !env.TERM_PROGRAM?.match(/vscode|jetbrains|wezterm/i) &&
    !env.TERM?.match(/^(screen|tmux)(-|$)/i)
  )
}

export function createDrawing(rows: number, columns: number, titleColumns: number, light: boolean) {
  const { figure, name } = artwork()
  const height = Math.floor((rows * 20) / 6) * 6
  const width = Math.min(columns * 10, Math.round((height * figure.width) / figure.height))
  const w = Math.min(titleColumns * 10, 274)
  const h = Math.round((w * name.height) / name.width)
  const portrait = sixel(figure, width, height, light)
  const heading = sixel(name, w, h, light)(0, h)
  const steps = Math.ceil(height / 60)
  return {
    heading,
    titleRows: Math.ceil(h / 20),
    frame(phase: number, fresh: boolean, row: number, column: number) {
      const band = (p: number) =>
        Math.min(steps, Math.ceil((steps * (p + 1)) / entrance.length)) * 60
      const from = fresh ? 0 : band(phase - 1),
        end = Math.min(height, band(phase))
      if (from >= end) return ""
      return (
        "\x1b[" +
        (row + from / 20) +
        ";" +
        (column + Math.floor((columns - width / 10) / 2)) +
        "H" +
        portrait(from, end)
      )
    },
  }
}

// 文字终端用七列的小标记。轮廓不随屏幕放大，也不需要图像协议。
const ears = [" ╭╮ ╭╮ ", " │╰─╯│ ", "╭╯• •╰╮", "╰─────╯"]
export function lineRows(columns: number, rows: number, phase: number) {
  const inset = Math.max(0, Math.floor((columns - 7) / 2))
  const top = Math.max(0, Math.floor((rows - ears.length) / 2))
  const visible = Math.ceil((ears.length * (phase + 1)) / entrance.length)
  return Array.from({ length: rows }, (_, i) => {
    const row = i - top
    const mark = columns >= 7 && row < visible ? (ears[row] ?? "") : ""
    return (" ".repeat(inset) + mark).padEnd(columns)
  })
}
