// Generates build/icon.ico — a simple procedural app icon: a rounded-square
// tile with an indigo->cyan diagonal gradient and three white waveform bars.
//
// Drawn once at 768px (supersample; 768 divides evenly by every target size),
// box-downscaled to each size, then encoded as a multi-size 32-bit ICO (BMP
// entries + zero AND mask; the alpha channel is authoritative). No external
// image tooling required. Re-run any time to regenerate:  node scripts/make-icon.mjs
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = path.join(REPO, 'build', 'icon.ico')
const SS = 768
const SIZES = [16, 24, 32, 48, 64, 128, 256]

const INDIGO = [79, 70, 229] // #4F46E5
const CYAN = [6, 182, 212] // #06B6D4
const WHITE = [255, 255, 255]

const lerp = (a, b, t) => a + (b - a) * t

// Rounded-rect membership: inside iff within `r` of the inner rect.
function inRoundedRect(x, y, x0, y0, x1, y1, r) {
  const dx = Math.max(x0 + r - x, 0, x - (x1 - r))
  const dy = Math.max(y0 + r - y, 0, y - (y1 - r))
  return dx * dx + dy * dy <= r * r
}

function drawIcon() {
  const buf = new Uint8Array(SS * SS * 4)
  const m = 0.05 * SS
  const r = 0.22 * SS
  const heights = [0.36, 0.64, 0.44]
  const bw = 0.12 * SS
  const gap = 0.09 * SS
  const totalW = heights.length * bw + (heights.length - 1) * gap
  const startX = (SS - totalW) / 2

  for (let y = 0; y < SS; y++) {
    for (let x = 0; x < SS; x++) {
      const i = (y * SS + x) * 4
      if (!inRoundedRect(x + 0.5, y + 0.5, m, m, SS - m, SS - m, r)) {
        buf[i + 3] = 0
        continue
      }
      const t = ((x + 0.5) / SS + (y + 0.5) / SS) / 2
      let R = lerp(INDIGO[0], CYAN[0], t)
      let G = lerp(INDIGO[1], CYAN[1], t)
      let B = lerp(INDIGO[2], CYAN[2], t)
      for (let b = 0; b < heights.length; b++) {
        const bx0 = startX + b * (bw + gap)
        const h = heights[b] * SS
        const by0 = (SS - h) / 2
        if (inRoundedRect(x + 0.5, y + 0.5, bx0, by0, bx0 + bw, by0 + h, bw / 2)) {
          R = WHITE[0]
          G = WHITE[1]
          B = WHITE[2]
          break
        }
      }
      buf[i] = R
      buf[i + 1] = G
      buf[i + 2] = B
      buf[i + 3] = 255
    }
  }
  return buf
}

function downscale(src, size) {
  const block = SS / size
  const out = new Uint8Array(size * size * 4)
  for (let dy = 0; dy < size; dy++) {
    for (let dx = 0; dx < size; dx++) {
      let R = 0
      let G = 0
      let B = 0
      let A = 0
      const y0 = dy * block
      const x0 = dx * block
      for (let yy = y0; yy < y0 + block; yy++) {
        const rowBase = (yy * SS + x0) * 4
        for (let xx = 0; xx < block; xx++) {
          const i = rowBase + xx * 4
          R += src[i]
          G += src[i + 1]
          B += src[i + 2]
          A += src[i + 3]
        }
      }
      const n = block * block
      const o = (dy * size + dx) * 4
      out[o] = R / n
      out[o + 1] = G / n
      out[o + 2] = B / n
      out[o + 3] = A / n
    }
  }
  return out
}

function encodeICO(images) {
  const count = images.length
  const headerBytes = 6 + count * 16
  const entries = []
  const parts = []
  let offset = headerBytes
  for (const img of images) {
    const w = img.size
    const h = img.size
    const xorSize = w * h * 4
    const andSize = Math.ceil(w / 32) * 4 * h
    const bmpSize = 40 + xorSize + andSize
    entries.push({ w, bmpSize, offset })
    const bmp = Buffer.alloc(bmpSize)
    bmp.writeUInt32LE(40, 0)
    bmp.writeInt32LE(w, 4)
    bmp.writeInt32LE(h * 2, 8) // XOR bitmap + AND mask
    bmp.writeUInt16LE(1, 12)
    bmp.writeUInt16LE(32, 14)
    bmp.writeUInt32LE(0, 16) // BI_RGB
    bmp.writeUInt32LE(xorSize + andSize, 20)
    let p = 40
    for (let y = h - 1; y >= 0; y--) {
      for (let x = 0; x < w; x++) {
        const si = (y * w + x) * 4
        bmp[p++] = img.rgba[si + 2] // B
        bmp[p++] = img.rgba[si + 1] // G
        bmp[p++] = img.rgba[si] // R
        bmp[p++] = img.rgba[si + 3] // A
      }
    }
    parts.push(bmp) // AND mask stays zero (32-bit alpha is authoritative)
    offset += bmpSize
  }
  const out = Buffer.alloc(offset)
  out.writeUInt16LE(0, 0)
  out.writeUInt16LE(1, 2) // icon
  out.writeUInt16LE(count, 4)
  let eo = 6
  for (const e of entries) {
    out.writeUInt8(e.w >= 256 ? 0 : e.w, eo)
    out.writeUInt8(e.w >= 256 ? 0 : e.w, eo + 1)
    out.writeUInt8(0, eo + 2)
    out.writeUInt8(0, eo + 3)
    out.writeUInt16LE(1, eo + 4)
    out.writeUInt16LE(32, eo + 6)
    out.writeUInt32LE(e.bmpSize, eo + 8)
    out.writeUInt32LE(e.offset, eo + 12)
    eo += 16
  }
  let doo = headerBytes
  for (const part of parts) {
    part.copy(out, doo)
    doo += part.length
  }
  return out
}

const src = drawIcon()
const images = SIZES.map((size) => ({ size, rgba: downscale(src, size) }))
fs.mkdirSync(path.dirname(OUT), { recursive: true })
fs.writeFileSync(OUT, encodeICO(images))
console.log(`wrote ${OUT} (${SIZES.join(', ')} px, ${(fs.statSync(OUT).size / 1024).toFixed(1)} KB)`)