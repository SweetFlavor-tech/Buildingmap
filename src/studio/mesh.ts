import type { Part, Shape } from './types'
import type { M3, V3 } from './math'
import { eulerToM3, m3apply } from './math'
import { getAsset } from './assets'

export interface Mesh { pos: Float32Array; nrm: Float32Array; idx: Uint32Array; edges: Float32Array; col?: Float32Array }

// ---------- สามเหลี่ยมจากรูปหลายเหลี่ยม (ear clipping) ----------
export function triangulate(pts: [number, number][]): [number, number, number][] {
  const n = pts.length
  if (n < 3) return []
  let area = 0
  for (let i = 0; i < n; i++) { const a = pts[i], b = pts[(i + 1) % n]; area += a[0] * b[1] - b[0] * a[1] }
  const idx = [...Array(n).keys()]
  if (area < 0) idx.reverse()
  const cross = (a: number[], b: number[], c: number[]) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
  const inTri = (p: number[], a: number[], b: number[], c: number[]) => cross(a, b, p) >= -1e-12 && cross(b, c, p) >= -1e-12 && cross(c, a, p) >= -1e-12
  const out: [number, number, number][] = []
  let guard = 0
  while (idx.length > 3 && guard++ < 10000) {
    let cut = false
    for (let i = 0; i < idx.length; i++) {
      const i0 = idx[(i - 1 + idx.length) % idx.length], i1 = idx[i], i2 = idx[(i + 1) % idx.length]
      const a = pts[i0], b = pts[i1], c = pts[i2]
      if (cross(a, b, c) <= 1e-12) continue
      let ok = true
      for (const j of idx) { if (j === i0 || j === i1 || j === i2) continue; if (inTri(pts[j], a, b, c)) { ok = false; break } }
      if (!ok) continue
      out.push([i0, i1, i2]); idx.splice(i, 1); cut = true; break
    }
    if (!cut) { idx.splice(0, 1) } // รูปผิดปกติ: ข้ามจุด
  }
  if (idx.length === 3) out.push([idx[0], idx[1], idx[2]])
  return out
}

// ---------- ตัวสร้างรูปทรง (ขนาดหน่วย 1x1x1 ศูนย์กลางที่ 0) ----------
class Builder {
  p: number[] = []; n: number[] = []; i: number[] = []
  /** หน้าแบนหลายเหลี่ยม (จุดเรียงทวนเข็มเมื่อมองจากด้านนอก) */
  face(vs: V3[], nrm?: V3) {
    const a = vs[0], b = vs[1], c = vs[2]
    const nn = nrm ?? norm(cross(sub(b, a), sub(c, a)))
    const base = this.p.length / 3
    for (const v of vs) { this.p.push(...v); this.n.push(...nn) }
    for (let k = 1; k < vs.length - 1; k++) this.i.push(base, base + k, base + k + 1)
  }
  smoothTri(a: V3, b: V3, c: V3, na: V3, nb: V3, nc: V3) {
    const base = this.p.length / 3
    this.p.push(...a, ...b, ...c); this.n.push(...na, ...nb, ...nc); this.i.push(base, base + 1, base + 2)
  }
}
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const norm = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l] }

function prismFaces(b: Builder, prof: [number, number][]) {
  // prof อยู่ในระนาบ X,Z; ทำให้เรียง "ทวนเข็มเมื่อมองจากบน (+Y)" — ในระบบ X ขวา Z ลง คือ area < 0
  let area = 0
  for (let i = 0; i < prof.length; i++) { const a = prof[i], c = prof[(i + 1) % prof.length]; area += a[0] * c[1] - c[0] * a[1] }
  const P = area < 0 ? [...prof].reverse() : prof
  const tris = triangulate(P)
  for (const [i0, i1, i2] of tris) {
    const A = P[i0], B = P[i1], C = P[i2]
    b.face([[A[0], 0.5, A[1]], [C[0], 0.5, C[1]], [B[0], 0.5, B[1]]], [0, 1, 0])
    b.face([[A[0], -0.5, A[1]], [B[0], -0.5, B[1]], [C[0], -0.5, C[1]]], [0, -1, 0])
  }
  for (let i = 0; i < P.length; i++) {
    const a = P[i], c = P[(i + 1) % P.length]
    b.face([[a[0], -0.5, a[1]], [c[0], -0.5, c[1]], [c[0], 0.5, c[1]], [a[0], 0.5, a[1]]].reverse() as V3[])
  }
}

/** โปรไฟล์ (u,v) ในระนาบ X-Y ยืดตามแกน Z (ใช้กับครึ่งทรงกระบอก/ซุ้มโค้ง) */
function extrudeZ(b: Builder, prof: [number, number][]) {
  const tmp = new Builder()
  prismFaces(tmp, prof.map(([u, v]) => [u, -v] as [number, number]))
  // (x,y,z) → (x, −z, y) : การหมุน (คงทิศหน้า)
  const base = b.p.length / 3
  for (let i = 0; i < tmp.p.length; i += 3) { b.p.push(tmp.p[i], -tmp.p[i + 2], tmp.p[i + 1]); b.n.push(tmp.n[i], -tmp.n[i + 2], tmp.n[i + 1]) }
  for (const k of tmp.i) b.i.push(base + k)
}
export function halfCylProfile(n = 16): [number, number][] {
  const out: [number, number][] = []
  for (let k = 0; k <= n; k++) { const t = (k / n) * Math.PI; out.push([0.5 * Math.cos(t), -0.5 + Math.sin(t)]) }
  return out
}
/** ซุ้มโค้งในกรอบหน่วย: leg = ความหนาขา/คาน (studs), sx/sy = ขนาดจริง (ให้โค้งกลมจริง) */
export function archProfile(sx: number, sy: number, leg: number, n = 16): [number, number][] {
  const lu = Math.min(0.45, Math.max(0.02, leg / sx)), lv = Math.min(0.9, Math.max(0.02, leg / sy))
  const a = 0.5 - lu // ครึ่งความกว้างช่องเปิด (หน่วย u)
  let rv = (a * sx) / sy // รัศมีโค้งในหน่วย v ให้กลม
  const top = 0.5 - lv
  let vc = top - rv
  if (vc < -0.5) { vc = -0.5; rv = top + 0.5 }
  const out: [number, number][] = [[-0.5, -0.5], [-0.5, 0.5], [0.5, 0.5], [0.5, -0.5], [a, -0.5]]
  if (vc > -0.5 + 1e-6) out.push([a, vc])
  for (let k = 1; k < n; k++) { const t = (k / n) * Math.PI; out.push([a * Math.cos(t), vc + rv * Math.sin(t)]) }
  if (vc > -0.5 + 1e-6) out.push([-a, vc])
  out.push([-a, -0.5])
  return out
}
/** สามเหลี่ยมที่บังคับให้หันตามนอร์มอลที่ต้องการ */
function triTo(b: Builder, A: V3, B: V3, C: V3, nA: V3, nB: V3, nC: V3, want: V3) {
  const n = cross(sub(B, A), sub(C, A))
  if (n[0] * want[0] + n[1] * want[1] + n[2] * want[2] < 0) b.smoothTri(A, C, B, nA, nC, nB)
  else b.smoothTri(A, B, C, nA, nB, nC)
}

export function buildUnitMesh(shape: Shape, profile?: [number, number][], ratio = 0.75): Mesh {
  const b = new Builder()
  const h = 0.5
  if (shape === 'Block') {
    prismFaces(b, [[-h, -h], [h, -h], [h, h], [-h, h]])
  } else if (shape === 'Wedge') {
    // แบบ Roblox: ด้านสูงอยู่หลัง (+Z) ลาดลงไปทางหน้า (−Z)
    b.face([[-h, -h, -h], [h, -h, -h], [h, -h, h], [-h, -h, h]], [0, -1, 0]) // ล่าง
    b.face([[-h, -h, h], [h, -h, h], [h, h, h], [-h, h, h]], [0, 0, 1]) // หลัง
    b.face([[-h, -h, -h], [-h, h, h], [h, h, h], [h, -h, -h]]) // ลาด
    b.face([[-h, -h, -h], [-h, -h, h], [-h, h, h]], [-1, 0, 0])
    b.face([[h, -h, -h], [h, h, h], [h, -h, h]], [1, 0, 0])
    fixWinding(b)
  } else if (shape === 'Cylinder') {
    const N = 24, ring: [number, number][] = []
    for (let k = 0; k < N; k++) { const a = (k / N) * Math.PI * 2; ring.push([Math.cos(a) * h, Math.sin(a) * h]) }
    // ด้านข้างแบบเรียบ
    for (let k = 0; k < N; k++) {
      const a = ring[k], c = ring[(k + 1) % N]
      const na: V3 = norm([a[0], 0, a[1]]), nc: V3 = norm([c[0], 0, c[1]])
      b.smoothTri([a[0], -h, a[1]], [a[0], h, a[1]], [c[0], h, c[1]], na, na, nc)
      b.smoothTri([a[0], -h, a[1]], [c[0], h, c[1]], [c[0], -h, c[1]], na, nc, nc)
    }
    for (let k = 1; k < N - 1; k++) {
      b.face([[ring[0][0], h, ring[0][1]], [ring[k + 1][0], h, ring[k + 1][1]], [ring[k][0], h, ring[k][1]]], [0, 1, 0])
      b.face([[ring[0][0], -h, ring[0][1]], [ring[k][0], -h, ring[k][1]], [ring[k + 1][0], -h, ring[k + 1][1]]], [0, -1, 0])
    }
    fixWinding(b)
  } else if (shape === 'Ball') {
    const S = 20, R = 12
    const P = (i: number, j: number): V3 => { const th = (i / R) * Math.PI, ph = (j / S) * Math.PI * 2; return [Math.sin(th) * Math.cos(ph) * h, Math.cos(th) * h, Math.sin(th) * Math.sin(ph) * h] }
    for (let i = 0; i < R; i++) for (let j = 0; j < S; j++) {
      const a = P(i, j), c = P(i + 1, j), d = P(i + 1, j + 1), e = P(i, j + 1)
      const N = (v: V3) => norm(v)
      if (i > 0) b.smoothTri(a, e, d, N(a), N(e), N(d))
      if (i < R - 1) b.smoothTri(a, d, c, N(a), N(d), N(c))
    }
    fixWinding(b)
  } else if (shape === 'CornerWedge') {
    // ยอดอยู่มุม ขวา(+X)-บน-หน้า(−Z) · ด้านตั้ง = ขวาและหน้า
    const A: V3 = [h, h, -h]
    b.face([[-h, -h, -h], [h, -h, -h], [h, -h, h], [-h, -h, h]], [0, -1, 0])
    b.face([[h, -h, -h], [h, -h, h], A])
    b.face([[-h, -h, -h], [h, -h, -h], A])
    b.face([[-h, -h, -h], [-h, -h, h], A])
    b.face([[-h, -h, h], [h, -h, h], A])
    fixWinding(b)
  } else if (shape === 'Pyramid') {
    const A: V3 = [0, h, 0]
    b.face([[-h, -h, -h], [h, -h, -h], [h, -h, h], [-h, -h, h]], [0, -1, 0])
    const c: V3[] = [[-h, -h, -h], [h, -h, -h], [h, -h, h], [-h, -h, h]]
    for (let k = 0; k < 4; k++) b.face([c[k], c[(k + 1) % 4], A])
    fixWinding(b)
  } else if (shape === 'Cone') {
    const N = 24, A: V3 = [0, h, 0]
    for (let k = 0; k < N; k++) {
      const t0 = (k / N) * Math.PI * 2, t1 = ((k + 1) / N) * Math.PI * 2
      const p0: V3 = [Math.cos(t0) * h, -h, Math.sin(t0) * h], p1: V3 = [Math.cos(t1) * h, -h, Math.sin(t1) * h]
      const n0 = norm([Math.cos(t0), 0.5, Math.sin(t0)]), n1 = norm([Math.cos(t1), 0.5, Math.sin(t1)]), nm = norm([Math.cos((t0 + t1) / 2), 0.5, Math.sin((t0 + t1) / 2)])
      triTo(b, p0, p1, A, n0, n1, nm, nm)
      triTo(b, [0, -h, 0], p0, p1, [0, -1, 0], [0, -1, 0], [0, -1, 0], [0, -1, 0])
    }
  } else if (shape === 'HalfCylinder') {
    extrudeZ(b, profile ?? halfCylProfile())
  } else if (shape === 'Arch') {
    extrudeZ(b, profile ?? archProfile(12, 10, 2))
  } else if (shape === 'Tube') {
    const N = 24, ri = h * Math.max(0.02, Math.min(0.98, ratio))
    for (let k = 0; k < N; k++) {
      const t0 = (k / N) * Math.PI * 2, t1 = ((k + 1) / N) * Math.PI * 2
      const c0 = Math.cos(t0), s0 = Math.sin(t0), c1 = Math.cos(t1), s1 = Math.sin(t1)
      const o0b: V3 = [c0 * h, -h, s0 * h], o1b: V3 = [c1 * h, -h, s1 * h], o0t: V3 = [c0 * h, h, s0 * h], o1t: V3 = [c1 * h, h, s1 * h]
      const i0b: V3 = [c0 * ri, -h, s0 * ri], i1b: V3 = [c1 * ri, -h, s1 * ri], i0t: V3 = [c0 * ri, h, s0 * ri], i1t: V3 = [c1 * ri, h, s1 * ri]
      const no0: V3 = [c0, 0, s0], no1: V3 = [c1, 0, s1], ni0: V3 = [-c0, 0, -s0], ni1: V3 = [-c1, 0, -s1]
      const om: V3 = [Math.cos((t0 + t1) / 2), 0, Math.sin((t0 + t1) / 2)], im: V3 = [-om[0], 0, -om[2]]
      triTo(b, o0b, o1b, o1t, no0, no1, no1, om); triTo(b, o0b, o1t, o0t, no0, no1, no0, om)
      triTo(b, i0b, i1b, i1t, ni0, ni1, ni1, im); triTo(b, i0b, i1t, i0t, ni0, ni1, ni0, im)
      const up: V3 = [0, 1, 0], dn: V3 = [0, -1, 0]
      triTo(b, o0t, o1t, i1t, up, up, up, up); triTo(b, o0t, i1t, i0t, up, up, up, up)
      triTo(b, o0b, o1b, i1b, dn, dn, dn, dn); triTo(b, o0b, i1b, i0b, dn, dn, dn, dn)
    }
  } else {
    prismFaces(b, profile && profile.length >= 3 ? profile : [[-h, -h], [h, -h], [h, h], [-h, h]])
  }
  const pos = new Float32Array(b.p), nrm = new Float32Array(b.n), idx = new Uint32Array(b.i)
  return { pos, nrm, idx, edges: shape === 'Ball' ? new Float32Array(0) : featureEdges(pos, idx, shape) }
}

/** กลับด้านสามเหลี่ยมที่หันเข้าใน (ใช้ทิศจากจุดศูนย์กลาง) — รูปทุกแบบนูน ยกเว้น Prism */
function fixWinding(b: Builder) {
  for (let t = 0; t < b.i.length; t += 3) {
    const [i0, i1, i2] = [b.i[t], b.i[t + 1], b.i[t + 2]]
    const A: V3 = [b.p[i0 * 3], b.p[i0 * 3 + 1], b.p[i0 * 3 + 2]], B: V3 = [b.p[i1 * 3], b.p[i1 * 3 + 1], b.p[i1 * 3 + 2]], C: V3 = [b.p[i2 * 3], b.p[i2 * 3 + 1], b.p[i2 * 3 + 2]]
    const n = cross(sub(B, A), sub(C, A)), c: V3 = [(A[0] + B[0] + C[0]) / 3, (A[1] + B[1] + C[1]) / 3, (A[2] + B[2] + C[2]) / 3]
    let N = n
    if (n[0] * c[0] + n[1] * c[1] + n[2] * c[2] < 0) { b.i[t + 1] = i2; b.i[t + 2] = i1; N = [-n[0], -n[1], -n[2]] }
    // นอร์มอลของจุดต้องหันออกด้วย
    for (const v of [i0, i1, i2]) {
      if (b.n[v * 3] * N[0] + b.n[v * 3 + 1] * N[1] + b.n[v * 3 + 2] * N[2] < 0) { b.n[v * 3] *= -1; b.n[v * 3 + 1] *= -1; b.n[v * 3 + 2] *= -1 }
    }
  }
}

/** เส้นขอบที่มุมหักชัด (ใช้วาดกรอบเลือก) */
function featureEdges(pos: Float32Array, idx: Uint32Array, shape: Shape, sharp = 0.9): Float32Array {
  const key = (i: number) => `${pos[i * 3].toFixed(4)},${pos[i * 3 + 1].toFixed(4)},${pos[i * 3 + 2].toFixed(4)}`
  const map = new Map<string, { a: number; b: number; n: V3[] }>()
  for (let t = 0; t < idx.length; t += 3) {
    const v = [idx[t], idx[t + 1], idx[t + 2]]
    const A: V3 = [pos[v[0] * 3], pos[v[0] * 3 + 1], pos[v[0] * 3 + 2]], B: V3 = [pos[v[1] * 3], pos[v[1] * 3 + 1], pos[v[1] * 3 + 2]], C: V3 = [pos[v[2] * 3], pos[v[2] * 3 + 1], pos[v[2] * 3 + 2]]
    const n = norm(cross(sub(B, A), sub(C, A)))
    for (let e = 0; e < 3; e++) {
      const i = v[e], j = v[(e + 1) % 3]
      const ki = key(i), kj = key(j), k = ki < kj ? ki + '|' + kj : kj + '|' + ki
      const rec = map.get(k)
      if (rec) rec.n.push(n); else map.set(k, { a: i, b: j, n: [n] })
    }
  }
  const out: number[] = []
  const limit = shape === 'Ball' ? -1 : sharp // ลูกบอลไม่วาดเส้นกรอบภายใน
  for (const { a, b, n } of map.values()) {
    const sharp = n.length < 2 || n[0][0] * n[1][0] + n[0][1] * n[1][1] + n[0][2] * n[1][2] < limit
    if (shape === 'Ball' && n.length >= 2) continue
    if (sharp) out.push(pos[a * 3], pos[a * 3 + 1], pos[a * 3 + 2], pos[b * 3], pos[b * 3 + 1], pos[b * 3 + 2])
  }
  return new Float32Array(out)
}

const cache = new Map<string, Mesh>()
const blockCache: { m?: Mesh } = {}
function buildUnitMeshCached(_s: 'Block'): Mesh { return (blockCache.m ??= buildUnitMesh('Block')) }
export function clearMeshCache(key?: string) { if (key) cache.delete(key); else cache.clear() }
/** ค่าที่ใช้สร้างรูป (โปรไฟล์/สัดส่วน) ของชิ้นนี้ */
export function shapeArgs(p: Part): { profile?: [number, number][]; ratio?: number } {
  if (p.shape === 'Prism') return { profile: p.profile }
  if (p.shape === 'Arch') return { profile: archProfile(p.size[0], p.size[1], p.param ?? 2) }
  if (p.shape === 'Tube') { const d = Math.min(p.size[0], p.size[2]); return { ratio: Math.round(Math.max(0.02, 1 - (2 * (p.param ?? 1)) / d) * 1000) / 1000 } }
  return {}
}
export function meshKey(p: Part) {
  if (p.shape === 'Mesh') return 'Mesh:' + (getAsset(p.assetId) ? p.assetId : 'missing')
  if (p.shape === 'Prism') return 'Prism:' + JSON.stringify(p.profile ?? [])
  if (p.shape === 'Arch') return `Arch:${Math.round((p.param ?? 2) / p.size[0] * 1e4)}:${Math.round((p.param ?? 2) / p.size[1] * 1e4)}:${Math.round(p.size[0] / p.size[1] * 1e4)}`
  if (p.shape === 'Tube') return 'Tube:' + shapeArgs(p).ratio
  return p.shape
}
export function unitMesh(p: Part): Mesh {
  const k = meshKey(p)
  let m = cache.get(k)
  if (!m && p.shape === 'Mesh') {
    const a = getAsset(p.assetId)
    if (!a) return buildUnitMeshCached('Block')
    m = { pos: a.pos, nrm: a.nrm, idx: a.idx, col: a.col, edges: a.idx.length / 3 < 20000 ? featureEdges(a.pos, a.idx, 'Mesh', 0.7) : new Float32Array(0) }
    cache.set(k, m)
    return m
  }
  if (!m) { const a = shapeArgs(p); m = buildUnitMesh(p.shape, a.profile, a.ratio); cache.set(k, m); if (cache.size > 300) cache.delete(cache.keys().next().value as string) }
  return m
}

/** ขนาดที่ใช้วาดจริง (Cylinder/Ball ของ Roblox บังคับให้กลม) */
export function renderScale(p: Part): V3 {
  if (p.shape === 'Cylinder' || p.shape === 'Cone' || p.shape === 'Tube') { const d = Math.min(p.size[0], p.size[2]); return [d, p.size[1], d] }
  if (p.shape === 'Ball') { const d = Math.min(p.size[0], p.size[1], p.size[2]); return [d, d, d] }
  return p.size
}

/** จุดยอดในพิกัดโลก (ใช้ส่งออก OBJ/GLB) */
export function worldMesh(p: Part): { pos: Float32Array; nrm: Float32Array; idx: Uint32Array; col?: Float32Array } {
  const m = unitMesh(p), R: M3 = eulerToM3(p.rot), s = renderScale(p)
  const pos = new Float32Array(m.pos.length), nrm = new Float32Array(m.nrm.length)
  for (let i = 0; i < m.pos.length; i += 3) {
    const w = m3apply(R, [m.pos[i] * s[0], m.pos[i + 1] * s[1], m.pos[i + 2] * s[2]])
    pos[i] = w[0] + p.pos[0]; pos[i + 1] = w[1] + p.pos[1]; pos[i + 2] = w[2] + p.pos[2]
    // นอร์มอลภายใต้การย่อขยาย: n' = R · (n / s)
    const n = m3apply(R, [m.nrm[i] / s[0], m.nrm[i + 1] / s[1], m.nrm[i + 2] / s[2]])
    const l = Math.hypot(n[0], n[1], n[2]) || 1
    nrm[i] = n[0] / l; nrm[i + 1] = n[1] / l; nrm[i + 2] = n[2] / l
  }
  return { pos, nrm, idx: m.idx, col: m.col }
}
