import type { Part, StudioDoc } from './types'
import { MATERIALS } from './types'
import type { M3, V3 } from './math'
import { eulerToM3, m3apply, m3mul, rotZ, v3 } from './math'
import { archProfile, halfCylProfile, triangulate, worldMesh } from './mesh'
import { rotY } from './math'

// ================= Roblox .rbxmx =================
const f = (n: number) => (Math.abs(n) < 1e-9 ? 0 : Math.round(n * 1e6) / 1e6)
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const matToken = (m: string) => MATERIALS.find((x) => x[0] === m)?.[2] ?? 256
const color3u8 = (hex: string) => (0xff000000 + parseInt(hex.slice(1), 16)) >>> 0

interface RbxPart { cls: 'Part' | 'WedgePart' | 'CornerWedgePart'; shapeToken?: number; name: string; pos: V3; R: M3; size: V3; src: Part }

function cframe(pos: V3, R: M3) {
  return `<CoordinateFrame name="CFrame"><X>${f(pos[0])}</X><Y>${f(pos[1])}</Y><Z>${f(pos[2])}</Z>` +
    `<R00>${f(R[0])}</R00><R01>${f(R[1])}</R01><R02>${f(R[2])}</R02><R10>${f(R[3])}</R10><R11>${f(R[4])}</R11><R12>${f(R[5])}</R12><R20>${f(R[6])}</R20><R21>${f(R[7])}</R21><R22>${f(R[8])}</R22></CoordinateFrame>`
}

/** Roblox จำกัดขนาด Part ไม่เกิน 2048 studs ต่อด้าน */
export const RBX_MAX_SIZE = 2048
/** ชิ้นที่ยาวเกิน 2048 → ตัดเป็นท่อนเท่า ๆ กันตามแกนของชิ้นเอง (ใช้กับรูปที่เป็นการยืดตรง: Block / Prism / Cylinder ตามแกน Y, Block ตาม X/Z ด้วย) */
export function splitOversize(p: Part): Part[] {
  const R = eulerToM3(p.rot)
  const axes: (0 | 1 | 2)[] = p.shape === 'Block' ? [0, 1, 2] : p.shape === 'Prism' || p.shape === 'Cylinder' ? [1] : []
  for (const ax of axes) {
    const L = p.size[ax]
    if (L <= RBX_MAX_SIZE) continue
    const n = Math.ceil(L / RBX_MAX_SIZE), seg = L / n
    const dir: V3 = [0, 0, 0]; dir[ax] = 1
    const wd = m3apply(R, dir)
    const out: Part[] = []
    for (let i = 0; i < n; i++) {
      const size: V3 = [...p.size] as V3; size[ax] = seg
      out.push(...splitOversize({ ...p, id: `${p.id}_${i + 1}`, name: `${p.name} (${i + 1}/${n})`, size, pos: v3.add(p.pos, v3.mul(wd, -L / 2 + seg * (i + 0.5))) }))
    }
    return out
  }
  return [p]
}

/** แปลงชิ้นของเราเป็นชิ้นของ Roblox (Prism แตกเป็น WedgePart คู่ละสามเหลี่ยม · ชิ้นยาวเกิน 2048 ถูกตัดเป็นท่อน) */
export function toRbxParts(p: Part, offset: V3 = [0, 0, 0]): RbxPart[] {
  return splitOversize(p).flatMap((q) => toRbxPartsOne(q, offset))
}
function toRbxPartsOne(p: Part, offset: V3 = [0, 0, 0]): RbxPart[] {
  const R = eulerToM3(p.rot)
  const pos = v3.add(p.pos, offset)
  if (p.shape === 'Block') return [{ cls: 'Part', shapeToken: 1, name: p.name, pos, R, size: p.size, src: p }]
  if (p.shape === 'Wedge') return [{ cls: 'WedgePart', name: p.name, pos, R, size: p.size, src: p }]
  if (p.shape === 'Ball') { const d = Math.min(...p.size); return [{ cls: 'Part', shapeToken: 0, name: p.name, pos, R, size: [d, d, d], src: p }] }
  if (p.shape === 'Cylinder') {
    // Roblox: แกนกระบอกคือ X → หมุน 90° รอบ Z ให้แกน X ของ Roblox ชี้ไปตามแกน Y ของเรา
    const d = Math.min(p.size[0], p.size[2])
    return [{ cls: 'Part', shapeToken: 2, name: p.name, pos, R: m3mul(R, rotZ(Math.PI / 2)), size: [p.size[1], d, d], src: p }]
  }
  if (p.shape === 'CornerWedge') return [{ cls: 'CornerWedgePart', name: p.name, pos, R, size: p.size, src: p }]
  if (p.shape === 'Mesh') return meshToWedges(p, offset)
  if (p.shape === 'Pyramid') {
    // พีระมิด = ลิ่มมุม 4 ชิ้น ยอดชนกันที่กลาง
    const [w, h, d] = p.size
    const out: RbxPart[] = []
    for (const [sx, sz] of [[1, -1], [1, 1], [-1, 1], [-1, -1]]) {
      // หามุมหมุน Y ที่ทำให้ยอด (มุม +X,−Z ของลิ่มมุม) ชี้เข้ากลาง (−sx, −sz)
      for (const deg of [0, 90, 180, 270]) {
        const Ry = rotY((deg * Math.PI) / 180)
        const a = m3apply(Ry, [1, 0, -1])
        if (Math.sign(a[0]) === -sx && Math.sign(a[2]) === -sz) {
          const swap = deg === 90 || deg === 270
          const size: V3 = swap ? [d / 2, h, w / 2] : [w / 2, h, d / 2]
          out.push({ cls: 'CornerWedgePart', name: p.name, pos: v3.add(pos, m3apply(R, [(sx * w) / 4, 0, (sz * d) / 4])), R: m3mul(R, Ry), size, src: p })
          break
        }
      }
    }
    return out
  }
  if (p.shape === 'Cone') {
    // กรวย: Roblox ไม่มีรูปนี้ → ซ้อนทรงกระบอกเป็นชั้น ๆ
    const d = Math.min(p.size[0], p.size[2]), h = p.size[1]
    const n = Math.max(4, Math.min(16, Math.round(h / 1.5)))
    const out: RbxPart[] = []
    for (let i = 0; i < n; i++) {
      const di = d * (1 - (i + 0.5) / n)
      out.push({ cls: 'Part', shapeToken: 2, name: p.name, pos: v3.add(pos, m3apply(R, [0, -h / 2 + (h / n) * (i + 0.5), 0])), R: m3mul(R, rotZ(Math.PI / 2)), size: [h / n, Math.max(0.05, di), Math.max(0.05, di)], src: p })
    }
    return out
  }
  if (p.shape === 'HalfCylinder' || p.shape === 'Arch') {
    const unit = p.shape === 'HalfCylinder' ? halfCylProfile() : archProfile(p.size[0], p.size[1], p.param ?? 2)
    // ระนาบโปรไฟล์ X-Y ยืดตาม Z → แปลงเป็นกรอบปริซึม (X,Z ยืด Y) ด้วย M: (x,y,z) → (x, −z, y)
    const M: M3 = [1, 0, 0, 0, 0, -1, 0, 1, 0]
    return prismToWedges(unit.map(([u, v]) => [u * p.size[0], -v * p.size[1]] as [number, number]), p.size[2], M, p, pos, R)
  }
  if (p.shape === 'Tube') {
    const d = Math.min(p.size[0], p.size[2]), ro = d / 2, ri = Math.max(0.01, ro - (p.param ?? 1))
    const N = 24, out: RbxPart[] = []
    const I: M3 = [1, 0, 0, 0, 1, 0, 0, 0, 1]
    for (let k = 0; k < N; k++) {
      const t0 = (k / N) * Math.PI * 2, t1 = ((k + 1) / N) * Math.PI * 2
      const q: [number, number][] = [[Math.cos(t0) * ro, Math.sin(t0) * ro], [Math.cos(t1) * ro, Math.sin(t1) * ro], [Math.cos(t1) * ri, Math.sin(t1) * ri], [Math.cos(t0) * ri, Math.sin(t0) * ri]]
      out.push(...prismToWedges(q, p.size[1], I, p, pos, R))
    }
    return out
  }
  // Prism
  if (isFullRect(p.profile)) return [{ cls: 'Part', shapeToken: 1, name: p.name, pos, R, size: p.size, src: p }]
  const prof = (p.profile ?? []).map(([x, z]) => [x * p.size[0], z * p.size[2]] as [number, number])
  return prismToWedges(prof, p.size[1], [1, 0, 0, 0, 1, 0, 0, 0, 1], p, pos, R)
}

/** จำกัดจำนวนสามเหลี่ยมที่จะแปลงเป็น WedgePart (2 ชิ้นต่อสามเหลี่ยม) */
export const MESH_TRI_LIMIT = 1500
/** โมเดลที่ import → สามเหลี่ยมบาง ๆ ทำจาก WedgePart คู่ (เทคนิคมาตรฐานของ Roblox) · ถ้าเยอะเกิน → กล่องครอบ */
function meshToWedges(p: Part, offset: V3): RbxPart[] {
  const m = worldMesh(p)
  const tris = m.idx.length / 3
  if (tris > MESH_TRI_LIMIT) return [{ cls: 'Part', shapeToken: 1, name: `${p.name} (โมเดล ${tris} สามเหลี่ยม — ใช้ MeshPart แทน)`, pos: v3.add(p.pos, offset), R: eulerToM3(p.rot), size: p.size, src: { ...p, transparency: Math.max(p.transparency, 0.5) } }]
  const out: RbxPart[] = []
  const T = 0.05 // ความหนาแผ่น (studs)
  for (let i = 0; i < m.idx.length; i += 3) {
    const g = (k: number): V3 => { const j = m.idx[i + k] * 3; return [m.pos[j] + offset[0], m.pos[j + 1] + offset[1], m.pos[j + 2] + offset[2]] }
    const A = g(0), B = g(1), C = g(2)
    const nrm = v3.cross(v3.sub(B, A), v3.sub(C, A))
    if (v3.len(nrm) < 1e-9) continue
    const n = v3.norm(nrm), e1 = v3.norm(v3.sub(B, A)), e2 = v3.cross(e1, n)
    // กรอบระนาบ: (x,y,z) → A + e1·x + n·y + e2·z  (คอลัมน์ e1, n, e2)
    const F: M3 = [e1[0], n[0], e2[0], e1[1], n[1], e2[1], e1[2], n[2], e2[2]]
    const to2 = (P: V3): [number, number] => { const d = v3.sub(P, A); return [v3.dot(d, e1), v3.dot(d, e2)] }
    let col = p.color
    if (m.col) { const j = m.idx[i] * 3, base = [parseInt(p.color.slice(1, 3), 16), parseInt(p.color.slice(3, 5), 16), parseInt(p.color.slice(5, 7), 16)]; col = '#' + [0, 1, 2].map((k) => Math.round(Math.min(255, base[k] * m.col![j + k])).toString(16).padStart(2, '0')).join('') }
    for (const w of triangleToWedges(to2(A), to2(B), to2(C), T)) {
      out.push({ cls: 'WedgePart', name: p.name, pos: v3.add(A, m3apply(F, w.c)), R: m3mul(F, w.R), size: w.size, src: { ...p, color: col } })
    }
  }
  return out
}

/** รูปหลายเหลี่ยม (ระนาบ X-Z ของกรอบปริซึม) ยืดสูง depth → WedgePart · M = หมุนจากกรอบปริซึมเข้าพิกัดของชิ้น */
function prismToWedges(prof: [number, number][], depth: number, M: M3, p: Part, pos: V3, R: M3): RbxPart[] {
  const out: RbxPart[] = []
  for (const [i0, i1, i2] of triangulate(prof)) {
    for (const w of triangleToWedges(prof[i0], prof[i1], prof[i2], depth)) {
      const wp = v3.add(pos, m3apply(R, m3apply(M, w.c)))
      out.push({ cls: 'WedgePart', name: p.name, pos: wp, R: m3mul(R, m3mul(M, w.R)), size: w.size, src: p })
    }
  }
  return out
}
function isFullRect(prof?: [number, number][]) {
  if (!prof || prof.length !== 4) return false
  return prof.every(([x, z]) => Math.abs(Math.abs(x) - 0.5) < 1e-6 && Math.abs(Math.abs(z) - 0.5) < 1e-6)
}

/** สามเหลี่ยมบนระนาบ X,Z ยืดสูง h → WedgePart 2 ชิ้น (ตัดด้วยเส้นตั้งฉากจากมุมตรงข้ามด้านยาวสุด) */
export function triangleToWedges(A: [number, number], B: [number, number], C: [number, number], h: number): { c: V3; R: M3; size: V3 }[] {
  const P = [A, B, C].map(([x, z]) => [x, 0, z] as V3)
  const L = [v3.len(v3.sub(P[1], P[0])), v3.len(v3.sub(P[2], P[1])), v3.len(v3.sub(P[0], P[2]))]
  const k = L.indexOf(Math.max(...L)) // ด้านยาวสุด P[k]→P[k+1]
  const a = P[k], b = P[(k + 1) % 3], c = P[(k + 2) % 3]
  const ab = v3.sub(b, a), t = v3.dot(v3.sub(c, a), ab) / v3.dot(ab, ab)
  const d = v3.add(a, v3.mul(ab, t))
  const out: { c: V3; R: M3; size: V3 }[] = []
  for (const end of [a, b]) {
    let u = v3.sub(end, d), v = v3.sub(c, d)
    const lu = v3.len(u), lv = v3.len(v)
    if (lu < 1e-6 || lv < 1e-6) continue
    // แกนของลิ่ม: X = ขึ้น, Y = ด้านตั้ง (ชี้จาก d ไปปลายขาหนึ่ง), Z = ชี้จากปลายอีกขากลับมาที่ d
    const up: V3 = [0, 1, 0]
    let eY = v3.norm(v), eZ = v3.mul(v3.norm(u), -1), sy = lv, sz = lu
    if (v3.dot(v3.cross(up, eY), eZ) < 0) { eY = v3.norm(u); eZ = v3.mul(v3.norm(v), -1); sy = lu; sz = lv }
    const R: M3 = [up[0], eY[0], eZ[0], up[1], eY[1], eZ[1], up[2], eY[2], eZ[2]]
    const cen = v3.add(d, v3.mul(v3.add(u, v), 0.5))
    out.push({ c: cen, R, size: [h, sy, sz] })
  }
  return out
}

function rbxItem(r: RbxPart, ref: number) {
  const p = r.src
  return `<Item class="${r.cls}" referent="RBX${ref}"><Properties>` +
    `<bool name="Anchored">${p.anchored}</bool>` +
    `<token name="BottomSurface">0</token><token name="TopSurface">0</token>` +
    cframe(r.pos, r.R) +
    `<bool name="CanCollide">${p.canCollide}</bool>` +
    `<Color3uint8 name="Color3uint8">${color3u8(p.color)}</Color3uint8>` +
    `<token name="Material">${matToken(p.material)}</token>` +
    `<string name="Name">${esc(r.name || p.shape)}</string>` +
    (r.shapeToken != null ? `<token name="shape">${r.shapeToken}</token>` : '') +
    `<Vector3 name="size"><X>${f(r.size[0])}</X><Y>${f(r.size[1])}</Y><Z>${f(r.size[2])}</Z></Vector3>` +
    `<float name="Transparency">${f(p.transparency)}</float>` +
    `</Properties></Item>`
}

export interface RbxModel { name: string; parts: Part[]; offset?: V3 }
/** สร้างไฟล์ .rbxmx (หนึ่งไฟล์มีหลายโมเดลได้ — ใช้ตอนส่งออกทั้งเมือง) */
export function toRbxmx(models: RbxModel[], rootName?: string): string {
  let ref = 0
  const model = (m: RbxModel) => {
    const myRef = ref++
    const items = m.parts.filter((p) => !p.hidden).flatMap((p) => toRbxParts(p, m.offset)).map((r) => rbxItem(r, ref++)).join('')
    return `<Item class="Model" referent="RBX${myRef}"><Properties><string name="Name">${esc(m.name)}</string></Properties>${items}</Item>`
  }
  let body: string
  if (rootName) { const r = ref++; body = `<Item class="Model" referent="RBX${r}"><Properties><string name="Name">${esc(rootName)}</string></Properties>${models.map(model).join('')}</Item>` }
  else body = models.map(model).join('')
  return `<roblox xmlns:xmime="http://www.w3.org/2005/05/xmlmime" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="http://www.roblox.com/roblox.xsd" version="4"><External>null</External><External>nil</External>${body}</roblox>`
}

// ================= OBJ (+ MTL ใน zip) =================
const hexRGB = (h: string): V3 => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255]

export function toOBJ(doc: StudioDoc, base: string): { obj: string; mtl: string } {
  const lines = [`# NEO LUMINA Studio · หน่วย: studs (1 stud = 0.28 m) · +Y ขึ้น`, `mtllib ${base}.mtl`]
  const mats = new Map<string, Part>()
  let vOff = 1
  const used = new Set<string>()
  for (const p of doc.parts.filter((q) => !q.hidden)) {
    const m = worldMesh(p)
    const mk = `m_${p.color.slice(1)}_${p.material}_${Math.round(p.transparency * 100)}`
    mats.set(mk, p)
    let name = (p.name || p.shape).replace(/\s+/g, '_')
    while (used.has(name)) name += '_'
    used.add(name)
    lines.push(`o ${name}`, `usemtl ${mk}`)
    const c = hexRGB(p.color)
    for (let i = 0; i < m.pos.length; i += 3) { const vc = m.col ? [c[0] * m.col[i], c[1] * m.col[i + 1], c[2] * m.col[i + 2]] : c; lines.push(`v ${f(m.pos[i])} ${f(m.pos[i + 1])} ${f(m.pos[i + 2])} ${vc[0].toFixed(4)} ${vc[1].toFixed(4)} ${vc[2].toFixed(4)}`) }
    for (let i = 0; i < m.nrm.length; i += 3) lines.push(`vn ${f(m.nrm[i])} ${f(m.nrm[i + 1])} ${f(m.nrm[i + 2])}`)
    for (let i = 0; i < m.idx.length; i += 3) {
      const a = m.idx[i] + vOff, b = m.idx[i + 1] + vOff, cc = m.idx[i + 2] + vOff
      lines.push(`f ${a}//${a} ${b}//${b} ${cc}//${cc}`)
    }
    vOff += m.pos.length / 3
  }
  const mtl = [...mats.entries()].map(([k, p]) => { const c = hexRGB(p.color); return `newmtl ${k}\nKd ${c[0].toFixed(4)} ${c[1].toFixed(4)} ${c[2].toFixed(4)}\nKa 0 0 0\nKs 0.1 0.1 0.1\nd ${(1 - p.transparency).toFixed(3)}\nillum 2\n` }).join('\n')
  return { obj: lines.join('\n') + '\n', mtl }
}

// ---- zip แบบไม่บีบอัด (store) ----
const crcTable = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0 } return t })()
function crc32(d: Uint8Array) { let c = 0xffffffff; for (let i = 0; i < d.length; i++) c = crcTable[(c ^ d[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1 // 1 ม.ค. 2026
export function zipStore(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const enc = new TextEncoder(), chunks: Uint8Array[] = [], central: Uint8Array[] = []
  let offset = 0
  for (const fl of files) {
    const name = enc.encode(fl.name), crc = crc32(fl.data), sz = fl.data.length
    const lh = new DataView(new ArrayBuffer(30))
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true); lh.setUint16(12, DOS_DATE, true)
    lh.setUint32(14, crc, true); lh.setUint32(18, sz, true); lh.setUint32(22, sz, true); lh.setUint16(26, name.length, true)
    chunks.push(new Uint8Array(lh.buffer), name, fl.data)
    const ch = new DataView(new ArrayBuffer(46))
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true)
    ch.setUint16(14, DOS_DATE, true); ch.setUint32(16, crc, true); ch.setUint32(20, sz, true); ch.setUint32(24, sz, true); ch.setUint16(28, name.length, true); ch.setUint32(42, offset, true)
    central.push(new Uint8Array(ch.buffer), name)
    offset += 30 + name.length + sz
  }
  const csize = central.reduce((s, c) => s + c.length, 0)
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, csize, true); end.setUint32(16, offset, true)
  const all = [...chunks, ...central, new Uint8Array(end.buffer)]
  const out = new Uint8Array(all.reduce((s, c) => s + c.length, 0))
  let o = 0
  for (const c of all) { out.set(c, o); o += c.length }
  return out
}

// ================= glTF binary (.glb) =================
const srgbToLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))
export function toGLB(doc: StudioDoc): Uint8Array {
  const parts = doc.parts.filter((p) => !p.hidden)
  const bufs: Uint8Array[] = []
  let byteLen = 0
  const bufferViews: any[] = [], accessors: any[] = [], meshes: any[] = [], nodes: any[] = [], materials: any[] = []
  const matIndex = new Map<string, number>()
  const push = (arr: Float32Array | Uint32Array, target: number) => {
    const pad = (4 - (byteLen % 4)) % 4
    if (pad) { bufs.push(new Uint8Array(pad)); byteLen += pad }
    const u8 = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength)
    bufferViews.push({ buffer: 0, byteOffset: byteLen, byteLength: u8.length, target })
    bufs.push(u8); byteLen += u8.length
    return bufferViews.length - 1
  }
  for (const p of parts) {
    const m = worldMesh(p)
    const mk = p.color + '|' + p.material + '|' + p.transparency
    if (!matIndex.has(mk)) {
      const c = hexRGB(p.color).map(srgbToLinear)
      const metal = p.material === 'Metal' || p.material === 'DiamondPlate' ? 0.8 : 0
      const mat: any = { name: `${p.material}_${p.color.slice(1)}`, pbrMetallicRoughness: { baseColorFactor: [c[0], c[1], c[2], 1 - p.transparency], metallicFactor: metal, roughnessFactor: p.material === 'Glass' || p.material === 'SmoothPlastic' ? 0.2 : 0.8 } }
      if (p.transparency > 0) mat.alphaMode = 'BLEND'
      if (p.material === 'Neon') mat.emissiveFactor = [c[0], c[1], c[2]]
      matIndex.set(mk, materials.length); materials.push(mat)
    }
    let min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
    for (let i = 0; i < m.pos.length; i += 3) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], m.pos[i + k]); max[k] = Math.max(max[k], m.pos[i + k]) }
    const bvP = push(m.pos, 34962), bvN = push(m.nrm, 34962), bvC = m.col ? push(m.col, 34962) : -1, bvI = push(new Uint32Array(m.idx), 34963)
    accessors.push({ bufferView: bvP, componentType: 5126, count: m.pos.length / 3, type: 'VEC3', min, max })
    accessors.push({ bufferView: bvN, componentType: 5126, count: m.nrm.length / 3, type: 'VEC3' })
    if (bvC >= 0) accessors.push({ bufferView: bvC, componentType: 5126, count: m.col!.length / 3, type: 'VEC3' })
    accessors.push({ bufferView: bvI, componentType: 5125, count: m.idx.length, type: 'SCALAR' })
    const a = accessors.length
    const attributes: Record<string, number> = bvC >= 0 ? { POSITION: a - 4, NORMAL: a - 3, COLOR_0: a - 2 } : { POSITION: a - 3, NORMAL: a - 2 }
    meshes.push({ name: p.name || p.shape, primitives: [{ attributes, indices: a - 1, material: matIndex.get(mk) }] })
    nodes.push({ name: p.name || p.shape, mesh: meshes.length - 1 })
  }
  const bin = new Uint8Array(byteLen + ((4 - (byteLen % 4)) % 4))
  let o = 0
  for (const b of bufs) { bin.set(b, o); o += b.length }
  const json = {
    asset: { version: '2.0', generator: 'NEO LUMINA Studio' },
    scene: 0, scenes: [{ name: doc.name, nodes: nodes.map((_, i) => i) }], nodes, meshes, materials, accessors, bufferViews,
    buffers: [{ byteLength: bin.length }],
    extras: { units: 'studs', metersPerStud: 0.28 },
  }
  let js = new TextEncoder().encode(JSON.stringify(json))
  const jpad = (4 - (js.length % 4)) % 4
  if (jpad) { const t = new Uint8Array(js.length + jpad); t.set(js); t.fill(0x20, js.length); js = t }
  const total = 12 + 8 + js.length + 8 + bin.length
  const out = new Uint8Array(total), dv = new DataView(out.buffer)
  dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true)
  dv.setUint32(12, js.length, true); dv.setUint32(16, 0x4e4f534a, true); out.set(js, 20)
  const bo = 20 + js.length
  dv.setUint32(bo, bin.length, true); dv.setUint32(bo + 4, 0x004e4942, true); out.set(bin, bo + 8)
  return out
}
