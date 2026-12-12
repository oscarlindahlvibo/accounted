/**
 * Read a PNG or JPEG logo for embedding in the PDF, with no dependencies.
 * JPEG is embedded as is (DCTDecode). PNG (8 bit, not interlaced) is unfiltered and re-deflated
 * as raw RGB, with transparency kept as a soft mask.
 */
import { inflateSync, deflateSync } from 'node:zlib'

export const MAX_LOGO_BYTES = 400_000

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

export function parseImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) throw new Error('The logo is empty')
  if (buf.length > MAX_LOGO_BYTES) throw new Error('The logo is larger than 400 KB')
  if (buf.subarray(0, 8).equals(PNG_SIG)) return parsePng(buf)
  if (buf[0] === 0xff && buf[1] === 0xd8) return parseJpeg(buf)
  throw new Error('The logo must be a PNG or JPEG file')
}

function parseJpeg(buf) {
  let i = 2
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue }
    const marker = buf[i + 1]
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01 || marker === 0xff) { i += marker === 0xff ? 1 : 2; continue }
    const len = buf.readUInt16BE(i + 2)
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const bits = buf[i + 4]
      const height = buf.readUInt16BE(i + 5)
      const width = buf.readUInt16BE(i + 7)
      const comps = buf[i + 9]
      if (bits !== 8 || ![1, 3].includes(comps)) throw new Error('Use an RGB or grayscale JPEG (not CMYK)')
      if (!width || !height) throw new Error('The logo has no size')
      return { kind: 'jpeg', width, height, colorSpace: comps === 1 ? '/DeviceGray' : '/DeviceRGB', data: buf }
    }
    i += 2 + len
  }
  throw new Error('The JPEG could not be read')
}

function parsePng(buf) {
  let pos = 8
  let ihdr = null
  let plte = null
  let trns = null
  const idat = []
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos)
    const type = buf.toString('latin1', pos + 4, pos + 8)
    const data = buf.subarray(pos + 8, pos + 8 + len)
    if (type === 'IHDR') ihdr = { w: data.readUInt32BE(0), h: data.readUInt32BE(4), depth: data[8], ct: data[9], interlace: data[12] }
    else if (type === 'PLTE') plte = data
    else if (type === 'tRNS') trns = data
    else if (type === 'IDAT') idat.push(data)
    else if (type === 'IEND') break
    pos += 12 + len
  }
  if (!ihdr || idat.length === 0) throw new Error('The PNG could not be read')
  const { w, h, depth, ct, interlace } = ihdr
  if (depth !== 8 || interlace !== 0) throw new Error('Use an 8-bit PNG that is not interlaced, or a JPEG')
  if (!w || !h || w * h > 4_000_000) throw new Error('The logo dimensions are not supported')
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ct]
  if (!ch) throw new Error('The PNG color type is not supported')
  if (ct === 3 && !plte) throw new Error('The PNG palette is missing')

  const raw = inflateSync(Buffer.concat(idat))
  const stride = w * ch
  if (raw.length < (stride + 1) * h) throw new Error('The PNG data is incomplete')
  const px = Buffer.alloc(stride * h)
  for (let y = 0; y < h; y++) {
    const ft = raw[y * (stride + 1)]
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    const row = px.subarray(y * stride, (y + 1) * stride)
    const prev = y > 0 ? px.subarray((y - 1) * stride, y * stride) : null
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? row[x - ch] : 0
      const b = prev ? prev[x] : 0
      const c = prev && x >= ch ? prev[x - ch] : 0
      let v = src[x]
      if (ft === 1) v += a
      else if (ft === 2) v += b
      else if (ft === 3) v += (a + b) >> 1
      else if (ft === 4) {
        const p = a + b - c
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      } else if (ft !== 0) throw new Error('The PNG uses an unknown filter')
      row[x] = v & 255
    }
  }

  const rgb = Buffer.alloc(w * h * 3)
  let alpha = ct === 4 || ct === 6 || (ct === 3 && trns) ? Buffer.alloc(w * h) : null
  for (let i = 0; i < w * h; i++) {
    const o = i * ch
    if (ct === 0 || ct === 4) { rgb[i * 3] = rgb[i * 3 + 1] = rgb[i * 3 + 2] = px[o]; if (ct === 4) alpha[i] = px[o + 1] }
    else if (ct === 2 || ct === 6) { rgb[i * 3] = px[o]; rgb[i * 3 + 1] = px[o + 1]; rgb[i * 3 + 2] = px[o + 2]; if (ct === 6) alpha[i] = px[o + 3] }
    else {
      const idx = px[o]
      rgb[i * 3] = plte[idx * 3] ?? 0; rgb[i * 3 + 1] = plte[idx * 3 + 1] ?? 0; rgb[i * 3 + 2] = plte[idx * 3 + 2] ?? 0
      if (alpha) alpha[i] = trns[idx] ?? 255
    }
  }
  if (alpha && alpha.every((a) => a === 255)) alpha = null
  return { kind: 'png', width: w, height: h, colorSpace: '/DeviceRGB', data: deflateSync(rgb), alpha: alpha ? deflateSync(alpha) : null }
}

/** "data:image/png;base64,..." or bare base64 to a Buffer. */
export function decodeDataUrl(value) {
  const m = String(value).match(/^data:image\/(?:png|jpeg|jpg);base64,([A-Za-z0-9+/=\s]+)$/)
  if (!m) throw new Error('The logo must be a PNG or JPEG file')
  return Buffer.from(m[1].replace(/\s/g, ''), 'base64')
}
