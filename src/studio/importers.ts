// อ่านไฟล์โมเดลจากที่อื่น: .glb/.gltf · .obj(+.mtl) · .fbx (binary) · .rbxmx
import type { Part } from './types'
import { MATERIALS } from './types'
import type { M3, V3 } from './math'
import { m3ToEuler, m3mul, rotZ } from './math'
import type { MeshAsset } from './assets'
import { newAssetId } from './assets'

export interface RawMesh { pos: Float32Array; nrm?: Float32Array; col: Float32Array; idx: Uint32Array }
export interface ImportResult {
  name: string
  kind: 'mesh' | 'parts'
  mesh?: RawMesh
  /** หน่วยในไฟล์ = กี่เมตร (glTF = 1, FBX ตาม UnitScaleFactor) */
  metersPerUnit?: number
  parts?: Part[]
  warnings: string[]
  triCount: number
}
export const STUDS_PER_M = 1 / 0.28

const ext = (n: string) => n.toLowerCase().split('.').pop() || ''
const base = (n: string) => n.replace(/\.[^.]+$/, '')
const srgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055)
const clamp01 = (v: number) => Math.max(0, Math.min(1, v))

export async function readImport(files: File[]): Promise<ImportResult> {
  const main = files.find((f) => ['glb', 'gltf', 'obj', 'fbx', 'rbxmx'].includes(ext(f.name)))
  if (!main) {
    if (files.some((f) => ext(f.name) === 'rbxm')) throw new Error('ไฟล์ .rbxm (binary) ยังไม่รองรับ — ใน Roblox Studio คลิกขวา → Save to File แล้วเลือกชนิด .rbxmx')
    throw new Error('รองรับ .glb .gltf .obj .fbx .rbxmx')
  }
  const e = ext(main.name)
  if (e === 'glb' || e === 'gltf') return readGLTF(main, files)
  if (e === 'obj') return readOBJ(main, files)
  if (e === 'fbx') return readFBX(new Uint8Array(await main.arrayBuffer()), base(main.name))
  return readRbxmx(await main.text(), base(main.name))
}

// ================= glTF =================
async function readGLTF(main: File, files: File[]): Promise<ImportResult> {
  const warnings: string[] = []
  let json: any, bin: Uint8Array | null = null
  if (ext(main.name) === 'glb') {
    const buf = new Uint8Array(await main.arrayBuffer())
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
    if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('ไม่ใช่ไฟล์ .glb')
    let o = 12
    while (o < buf.length) {
      const len = dv.getUint32(o, true), type = dv.getUint32(o + 4, true)
      const chunk = buf.subarray(o + 8, o + 8 + len)
      if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(chunk))
      else if (type === 0x004e4942) bin = chunk
      o += 8 + len
    }
  } else json = JSON.parse(await main.text())
  return parseGLTFJson(json, bin, files, base(main.name), warnings)
}

export async function parseGLTFJson(json: any, bin: Uint8Array | null, files: File[], name: string, warnings: string[]): Promise<ImportResult> {
  if (json.extensionsRequired?.length) warnings.push('ไฟล์ใช้ส่วนขยาย ' + json.extensionsRequired.join(', ') + ' ซึ่งอาจอ่านไม่ได้ทั้งหมด')
  const buffers: Uint8Array[] = []
  for (const b of json.buffers ?? []) {
    if (!b.uri) { buffers.push(bin ?? new Uint8Array(0)); continue }
    if (b.uri.startsWith('data:')) { const s = atob(b.uri.split(',')[1]); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); buffers.push(u); continue }
    const f = files.find((x) => x.name === decodeURIComponent(b.uri).split('/').pop())
    if (!f) throw new Error(`ต้องเลือกไฟล์ ${b.uri} มาพร้อมกันด้วย (เลือกหลายไฟล์พร้อมกัน)`)
    buffers.push(new Uint8Array(await f.arrayBuffer()))
  }
  const read = (ai: number): { data: number[]; comps: number } => {
    const a = json.accessors[ai], bv = json.bufferViews[a.bufferView]
    const comps = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[a.type as string] ?? 1
    const sizes: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }
    const cs = sizes[a.componentType]
    const buf = buffers[bv.buffer]
    const stride = bv.byteStride || cs * comps
    const dv = new DataView(buf.buffer, buf.byteOffset + (bv.byteOffset || 0) + (a.byteOffset || 0))
    const out = new Array(a.count * comps)
    const norm = a.normalized
    for (let i = 0; i < a.count; i++) for (let c = 0; c < comps; c++) {
      const o = i * stride + c * cs
      let v: number
      switch (a.componentType) {
        case 5126: v = dv.getFloat32(o, true); break
        case 5125: v = dv.getUint32(o, true); break
        case 5123: v = dv.getUint16(o, true); if (norm) v /= 65535; break
        case 5122: v = dv.getInt16(o, true); if (norm) v = Math.max(v / 32767, -1); break
        case 5121: v = dv.getUint8(o); if (norm) v /= 255; break
        default: v = dv.getInt8(o); if (norm) v = Math.max(v / 127, -1)
      }
      out[i * comps + c] = v
    }
    return { data: out, comps }
  }
  const P: number[] = [], N: number[] = [], C: number[] = [], I: number[] = []
  const mul = (a: number[], b: number[]) => { const r = new Array(16).fill(0); for (let c = 0; c < 4; c++) for (let rr = 0; rr < 4; rr++) for (let k = 0; k < 4; k++) r[c * 4 + rr] += a[k * 4 + rr] * b[c * 4 + k]; return r }
  const trs = (n: any): number[] => {
    if (n.matrix) return n.matrix
    const [tx, ty, tz] = n.translation ?? [0, 0, 0], [qx, qy, qz, qw] = n.rotation ?? [0, 0, 0, 1], [sx, sy, sz] = n.scale ?? [1, 1, 1]
    const r = [1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy + qz * qw), 2 * (qx * qz - qy * qw), 2 * (qx * qy - qz * qw), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz + qx * qw), 2 * (qx * qz + qy * qw), 2 * (qy * qz - qx * qw), 1 - 2 * (qx * qx + qy * qy)]
    return [r[0] * sx, r[1] * sx, r[2] * sx, 0, r[3] * sy, r[4] * sy, r[5] * sy, 0, r[6] * sz, r[7] * sz, r[8] * sz, 0, tx, ty, tz, 1]
  }
  let tris = 0
  const visit = (ni: number, parent: number[]) => {
    const node = json.nodes[ni]
    const M = mul(parent, trs(node))
    if (node.mesh != null) {
      for (const prim of json.meshes[node.mesh].primitives ?? []) {
        if ((prim.mode ?? 4) !== 4) { warnings.push('ข้ามชิ้นที่ไม่ใช่สามเหลี่ยม'); continue }
        if (prim.extensions?.KHR_draco_mesh_compression) { warnings.push('ไฟล์บีบอัดแบบ Draco ยังไม่รองรับ — export ใหม่แบบไม่บีบอัด'); continue }
        if (prim.attributes.POSITION == null) continue
        const pos = read(prim.attributes.POSITION).data
        const nrm = prim.attributes.NORMAL != null ? read(prim.attributes.NORMAL).data : null
        const vc = prim.attributes.COLOR_0 != null ? read(prim.attributes.COLOR_0) : null
        const mat = prim.material != null ? json.materials?.[prim.material] : null
        const bc = mat?.pbrMetallicRoughness?.baseColorFactor ?? [1, 1, 1, 1]
        if (mat?.pbrMetallicRoughness?.baseColorTexture && !mat?.pbrMetallicRoughness?.baseColorFactor) warnings.push('ไฟล์ใช้รูปภาพ (texture) เป็นสี — ตอนนี้ใช้สีพื้นแทน')
        const baseV = P.length / 3
        const n = pos.length / 3
        for (let i = 0; i < n; i++) {
          const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2]
          P.push(M[0] * x + M[4] * y + M[8] * z + M[12], M[1] * x + M[5] * y + M[9] * z + M[13], M[2] * x + M[6] * y + M[10] * z + M[14])
          if (nrm) { const a = nrm[i * 3], b = nrm[i * 3 + 1], c = nrm[i * 3 + 2]; N.push(M[0] * a + M[4] * b + M[8] * c, M[1] * a + M[5] * b + M[9] * c, M[2] * a + M[6] * b + M[10] * c) }
          let r = bc[0], g = bc[1], bb = bc[2]
          if (vc) { r *= vc.data[i * vc.comps]; g *= vc.data[i * vc.comps + 1]; bb *= vc.data[i * vc.comps + 2] }
          C.push(srgb(clamp01(r)), srgb(clamp01(g)), srgb(clamp01(bb)))
        }
        const ids = prim.indices != null ? read(prim.indices).data : [...Array(n).keys()]
        // ถ้า det(M) < 0 (กลับด้าน) สลับลำดับสามเหลี่ยม
        const det = M[0] * (M[5] * M[10] - M[9] * M[6]) - M[4] * (M[1] * M[10] - M[9] * M[2]) + M[8] * (M[1] * M[6] - M[5] * M[2])
        for (let i = 0; i + 2 < ids.length; i += 3) { if (det < 0) I.push(baseV + ids[i], baseV + ids[i + 2], baseV + ids[i + 1]); else I.push(baseV + ids[i], baseV + ids[i + 1], baseV + ids[i + 2]) }
        tris += Math.floor(ids.length / 3)
        if (!nrm) for (let i = 0; i < n; i++) N.push(0, 0, 0) // คำนวณทีหลัง
      }
    }
    for (const c of node.children ?? []) visit(c, M)
  }
  const id4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  const scene = json.scenes?.[json.scene ?? 0]
  const roots: number[] = scene?.nodes ?? (json.nodes ? json.nodes.map((_: unknown, i: number) => i).filter((i: number) => !json.nodes.some((n: any) => n.children?.includes(i))) : [])
  for (const r of roots) visit(r, id4)
  if (!I.length) throw new Error('ไม่พบรูปทรงในไฟล์')
  const hasN = N.some((v) => v !== 0)
  const mpu = json.extras?.units === 'studs' ? 0.28 : 1 // ไฟล์จากแอปนี้ใช้หน่วย studs
  return { name, kind: 'mesh', mesh: { pos: new Float32Array(P), nrm: hasN ? new Float32Array(N) : undefined, col: new Float32Array(C), idx: new Uint32Array(I) }, metersPerUnit: mpu, warnings: [...new Set(warnings)], triCount: tris }
}

// ================= OBJ =================
async function readOBJ(main: File, files: File[]): Promise<ImportResult> {
  const text = await main.text()
  const mtls = new Map<string, [number, number, number]>()
  const warnings: string[] = []
  for (const line of text.split('\n')) {
    const m = /^mtllib\s+(.+)$/.exec(line.trim())
    if (!m) continue
    const f = files.find((x) => x.name === m[1].trim().split(/[\\/]/).pop())
    if (!f) { warnings.push(`ไม่พบไฟล์ ${m[1].trim()} — เลือกมาพร้อมกันเพื่อให้ได้สี`); continue }
    let cur = ''
    for (const l of (await f.text()).split('\n')) {
      const t = l.trim().split(/\s+/)
      if (t[0] === 'newmtl') cur = t.slice(1).join(' ')
      else if (t[0] === 'Kd' && cur) mtls.set(cur, [+t[1], +t[2], +t[3]])
    }
  }
  return parseOBJText(text, mtls, base(main.name), warnings)
}
export function parseOBJText(text: string, mtls: Map<string, [number, number, number]>, name: string, warnings: string[]): ImportResult {
  const v: number[] = [], vcol: number[] = [], vn: number[] = []
  const P: number[] = [], N: number[] = [], C: number[] = [], I: number[] = []
  const map = new Map<string, number>()
  let color: [number, number, number] = [0.8, 0.8, 0.8], anyN = false
  let tris = 0
  for (const raw of text.split('\n')) {
    const t = raw.trim().split(/\s+/)
    if (t[0] === 'v') { v.push(+t[1], +t[2], +t[3]); vcol.push(t.length >= 7 ? +t[4] : NaN, t.length >= 7 ? +t[5] : NaN, t.length >= 7 ? +t[6] : NaN) }
    else if (t[0] === 'vn') vn.push(+t[1], +t[2], +t[3])
    else if (t[0] === 'usemtl') color = mtls.get(t.slice(1).join(' ')) ?? color
    else if (t[0] === 'f') {
      const corner = t.slice(1).filter(Boolean).map((s) => {
        const [a, , c] = s.split('/')
        let vi = parseInt(a), ni = c ? parseInt(c) : 0
        if (vi < 0) vi = v.length / 3 + vi + 1
        if (ni < 0) ni = vn.length / 3 + ni + 1
        const key = `${vi}/${ni}/${color.join(',')}`
        let id = map.get(key)
        if (id == null) {
          id = P.length / 3; map.set(key, id)
          P.push(v[(vi - 1) * 3], v[(vi - 1) * 3 + 1], v[(vi - 1) * 3 + 2])
          if (ni) { N.push(vn[(ni - 1) * 3], vn[(ni - 1) * 3 + 1], vn[(ni - 1) * 3 + 2]); anyN = true } else N.push(0, 0, 0)
          const vc = isNaN(vcol[(vi - 1) * 3]) ? color : [vcol[(vi - 1) * 3], vcol[(vi - 1) * 3 + 1], vcol[(vi - 1) * 3 + 2]]
          C.push(vc[0], vc[1], vc[2])
        }
        return id
      })
      for (let k = 1; k + 1 < corner.length; k++) { I.push(corner[0], corner[k], corner[k + 1]); tris++ }
    }
  }
  if (!I.length) throw new Error('ไม่พบหน้า (f) ในไฟล์ OBJ')
  const mpu = /NEO LUMINA[^\n]*studs/.test(text.slice(0, 300)) ? 0.28 : 1
  return { name, kind: 'mesh', mesh: { pos: new Float32Array(P), nrm: anyN ? new Float32Array(N) : undefined, col: new Float32Array(C), idx: new Uint32Array(I) }, metersPerUnit: mpu, warnings, triCount: tris }
}

// ================= FBX (binary) =================
interface FNode { name: string; props: any[]; children: FNode[] }
async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate')
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(ds)
  return new Uint8Array(await new Response(stream).arrayBuffer())
}
export async function readFBX(buf: Uint8Array, name: string): Promise<ImportResult> {
  const head = new TextDecoder().decode(buf.subarray(0, 20))
  if (!head.startsWith('Kaydara FBX Binary')) {
    if (new TextDecoder().decode(buf.subarray(0, 200)).includes('FBXHeaderExtension')) throw new Error('ไฟล์ FBX แบบข้อความ (ASCII) ยังไม่รองรับ — export ใหม่เป็นแบบ Binary หรือ .glb')
    throw new Error('ไม่ใช่ไฟล์ FBX')
  }
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const version = dv.getUint32(23, true)
  const wide = version >= 7500
  const pending: Promise<void>[] = []
  const readNode = (o: number): [FNode | null, number] => {
    const end = wide ? Number(dv.getBigUint64(o, true)) : dv.getUint32(o, true)
    const nProps = wide ? Number(dv.getBigUint64(o + 8, true)) : dv.getUint32(o + 4, true)
    const hdr = wide ? 25 : 13
    const nameLen = dv.getUint8(o + hdr - 1)
    if (end === 0) return [null, o + hdr]
    const nm = new TextDecoder().decode(buf.subarray(o + hdr, o + hdr + nameLen))
    let p = o + hdr + nameLen
    const props: any[] = []
    for (let i = 0; i < nProps; i++) {
      const t = String.fromCharCode(dv.getUint8(p)); p++
      switch (t) {
        case 'Y': props.push(dv.getInt16(p, true)); p += 2; break
        case 'C': props.push(dv.getUint8(p) !== 0); p += 1; break
        case 'I': props.push(dv.getInt32(p, true)); p += 4; break
        case 'F': props.push(dv.getFloat32(p, true)); p += 4; break
        case 'D': props.push(dv.getFloat64(p, true)); p += 8; break
        case 'L': props.push(Number(dv.getBigInt64(p, true))); p += 8; break
        case 'S': case 'R': { const len = dv.getUint32(p, true); p += 4; const raw = buf.subarray(p, p + len); props.push(t === 'S' ? new TextDecoder().decode(raw) : raw); p += len; break }
        case 'f': case 'd': case 'l': case 'i': case 'b': {
          const n = dv.getUint32(p, true), enc = dv.getUint32(p + 4, true), clen = dv.getUint32(p + 8, true); p += 12
          const raw = buf.slice(p, p + clen); p += clen
          const slot: { v: number[] } = { v: [] }
          props.push(slot)
          const decode = (u: Uint8Array) => {
            const d2 = new DataView(u.buffer, u.byteOffset, u.byteLength)
            const sz = t === 'd' || t === 'l' ? 8 : t === 'b' ? 1 : 4
            for (let k = 0; k < n; k++) {
              const q = k * sz
              slot.v.push(t === 'f' ? d2.getFloat32(q, true) : t === 'd' ? d2.getFloat64(q, true) : t === 'l' ? Number(d2.getBigInt64(q, true)) : t === 'i' ? d2.getInt32(q, true) : d2.getUint8(q))
            }
          }
          if (enc === 1) pending.push(inflate(raw).then(decode)); else decode(raw)
          break
        }
        default: throw new Error('FBX: ไม่รู้จักชนิดข้อมูล ' + t)
      }
    }
    const children: FNode[] = []
    while (p < end) { const [c, np] = readNode(p); p = np; if (!c) break; children.push(c) }
    return [{ name: nm, props, children }, end]
  }
  const top: FNode[] = []
  let o = 27
  while (o < buf.length - 13) { const [n, np] = readNode(o); if (!n) break; top.push(n); o = np }
  await Promise.all(pending)
  const arr = (x: any): number[] => (x && Array.isArray(x.v) ? x.v : [])
  const child = (n: FNode | undefined, nm: string) => n?.children.find((c) => c.name === nm)
  const p70 = (n: FNode | undefined): Map<string, any[]> => { const m = new Map<string, any[]>(); for (const c of child(n, 'Properties70')?.children ?? []) if (c.name === 'P') m.set(c.props[0], c.props.slice(4)); return m }
  const gs = p70(top.find((n) => n.name === 'GlobalSettings'))
  const unitCm = gs.get('UnitScaleFactor')?.[0] ?? 1
  const upAxis = gs.get('UpAxis')?.[0] ?? 1
  const objects = top.find((n) => n.name === 'Objects')
  const conns = top.find((n) => n.name === 'Connections')?.children.filter((c) => c.name === 'C') ?? []
  const byId = new Map<number, FNode>()
  for (const c of objects?.children ?? []) byId.set(c.props[0], c)
  const parentOf = new Map<number, number>()
  const childrenOf = new Map<number, number[]>()
  for (const c of conns) {
    if (c.props[0] !== 'OO') continue
    const [, ch, pa] = c.props
    if (byId.get(ch)?.name === 'Model' && (pa === 0 || byId.get(pa)?.name === 'Model')) parentOf.set(ch, pa)
    if (!childrenOf.has(pa)) childrenOf.set(pa, [])
    childrenOf.get(pa)!.push(ch)
  }
  const D = Math.PI / 180
  const eulerXYZ = (r: number[]): M3 => {
    const [x, y, z] = r.map((v) => v * D)
    const cx = Math.cos(x), sx = Math.sin(x), cy = Math.cos(y), sy = Math.sin(y), cz = Math.cos(z), sz = Math.sin(z)
    const Rx: M3 = [1, 0, 0, 0, cx, -sx, 0, sx, cx], Ry: M3 = [cy, 0, sy, 0, 1, 0, -sy, 0, cy], Rz: M3 = [cz, -sz, 0, sz, cz, 0, 0, 0, 1]
    return m3mul(Rz, m3mul(Ry, Rx))
  }
  type Xf = { R: M3; S: V3; T: V3 }
  const local = (m: FNode): Xf => {
    const p = p70(m)
    const T = (p.get('Lcl Translation') ?? [0, 0, 0]) as V3, Rl = (p.get('Lcl Rotation') ?? [0, 0, 0]) as V3, S = (p.get('Lcl Scaling') ?? [1, 1, 1]) as V3, Pre = (p.get('PreRotation') ?? [0, 0, 0]) as V3
    return { R: m3mul(eulerXYZ(Pre), eulerXYZ(Rl)), S, T }
  }
  const apply = (xs: Xf[], v: V3): V3 => {
    let r = v
    for (const x of xs) { // จากลูกไปพ่อ
      const s: V3 = [r[0] * x.S[0], r[1] * x.S[1], r[2] * x.S[2]]
      const q = [x.R[0] * s[0] + x.R[1] * s[1] + x.R[2] * s[2], x.R[3] * s[0] + x.R[4] * s[1] + x.R[5] * s[2], x.R[6] * s[0] + x.R[7] * s[1] + x.R[8] * s[2]]
      r = [q[0] + x.T[0], q[1] + x.T[1], q[2] + x.T[2]]
    }
    return r
  }
  const chain = (mid: number): Xf[] => { const out: Xf[] = []; let c: number | undefined = mid; let g = 0; while (c && byId.get(c) && g++ < 100) { out.push(local(byId.get(c)!)); c = parentOf.get(c) } return out }
  const P: number[] = [], C: number[] = [], I: number[] = []
  let tris = 0
  const warnings: string[] = []
  for (const [gid, g] of byId) {
    if (g.name !== 'Geometry' || g.props[2] !== 'Mesh') continue
    const verts = arr(child(g, 'Vertices')?.props[0]), poly = arr(child(g, 'PolygonVertexIndex')?.props[0])
    if (!verts.length || !poly.length) continue
    const models = [...childrenOf.entries()].filter(([, cs]) => cs.includes(gid)).map(([pa]) => pa).filter((pa) => byId.get(pa)?.name === 'Model')
    for (const mid of models.length ? models : [0]) {
      const xs = mid ? chain(mid) : []
      const mats = (childrenOf.get(mid) ?? []).filter((c) => byId.get(c)?.name === 'Material').map((c) => {
        const p = p70(byId.get(c)); const d = (p.get('DiffuseColor') ?? p.get('Diffuse') ?? [0.8, 0.8, 0.8]) as number[]; return [d[0], d[1], d[2]] as V3
      })
      const lem = child(g, 'LayerElementMaterial')
      const mapping = child(lem, 'MappingInformationType')?.props[0]
      const matIdx = arr(child(lem, 'Materials')?.props[0])
      const baseV = P.length / 3
      for (let i = 0; i < verts.length; i += 3) {
        let w = apply(xs, [verts[i], verts[i + 1], verts[i + 2]])
        if (upAxis === 2) w = [w[0], w[2], -w[1]]
        P.push(w[0], w[1], w[2])
      }
      // สีต่อจุด: ใช้สีวัสดุของหน้าที่จุดนั้นอยู่ (ประมาณ)
      const vcol = new Array((verts.length / 3) * 3).fill(0.8)
      let face: number[] = [], fi = 0
      for (const raw of poly) {
        const end = raw < 0
        face.push(end ? -raw - 1 : raw)
        if (end) {
          const mi = mapping === 'ByPolygon' ? matIdx[fi] ?? 0 : matIdx[0] ?? 0
          const col = mats[mi] ?? mats[0] ?? [0.8, 0.8, 0.8]
          for (const vi of face) { vcol[vi * 3] = col[0]; vcol[vi * 3 + 1] = col[1]; vcol[vi * 3 + 2] = col[2] }
          for (let k = 1; k + 1 < face.length; k++) { I.push(baseV + face[0], baseV + face[k], baseV + face[k + 1]); tris++ }
          face = []; fi++
        }
      }
      C.push(...vcol)
    }
  }
  if (!I.length) throw new Error('ไม่พบรูปทรง (Geometry) ในไฟล์ FBX')
  warnings.push('FBX: อ่านรูปทรง ตำแหน่ง/หมุน/ย่อขยาย และสีวัสดุ (ไม่อ่าน texture/กระดูก/แอนิเมชัน)')
  return { name, kind: 'mesh', mesh: { pos: new Float32Array(P), col: new Float32Array(C), idx: new Uint32Array(I) }, metersPerUnit: unitCm / 100, warnings, triCount: tris }
}

// ================= Roblox .rbxmx =================
export function readRbxmx(text: string, name: string): ImportResult {
  const doc = new DOMParser().parseFromString(text, 'application/xml')
  if (doc.querySelector('parsererror')) throw new Error('อ่านไฟล์ .rbxmx ไม่ได้')
  const warnings: string[] = []
  const parts: Part[] = []
  let unknown = 0, approx = 0, n = 1
  const matByToken = new Map(MATERIALS.map(([k, , t]) => [t, k]))
  for (const item of Array.from(doc.getElementsByTagName('Item'))) {
    const cls = item.getAttribute('class') || ''
    const known = ['Part', 'WedgePart', 'CornerWedgePart', 'TrussPart', 'SpawnLocation', 'Seat', 'VehicleSeat', 'MeshPart', 'UnionOperation', 'Platform']
    if (!known.includes(cls)) { if (/Part$|Operation$/.test(cls)) unknown++; continue }
    const props = Array.from(item.children).find((c) => c.tagName === 'Properties')
    if (!props) continue
    const get = (nm: string) => Array.from(props.children).find((c) => (c.getAttribute('name') || '').toLowerCase() === nm.toLowerCase())
    const num = (el: Element | undefined, tag: string) => parseFloat(el?.getElementsByTagName(tag)[0]?.textContent ?? '0')
    const cf = get('CFrame')
    if (!cf) continue
    const pos: V3 = [num(cf, 'X'), num(cf, 'Y'), num(cf, 'Z')]
    let R: M3 = ['R00', 'R01', 'R02', 'R10', 'R11', 'R12', 'R20', 'R21', 'R22'].map((t) => num(cf, t))
    const sz = get('size') ?? get('Size')
    let size: V3 = sz ? [num(sz, 'X'), num(sz, 'Y'), num(sz, 'Z')] : [4, 1, 2]
    let shape: Part['shape'] = 'Block'
    const shapeTok = parseInt(get('shape')?.textContent ?? '1')
    if (cls === 'WedgePart') shape = 'Wedge'
    else if (cls === 'CornerWedgePart') shape = 'CornerWedge'
    else if (cls === 'Part') shape = shapeTok === 0 ? 'Ball' : shapeTok === 2 ? 'Cylinder' : shapeTok === 3 ? 'Wedge' : shapeTok === 4 ? 'CornerWedge' : 'Block'
    else if (cls === 'MeshPart' || cls === 'UnionOperation') approx++
    if (shape === 'Cylinder') { R = m3mul(R, rotZ(-Math.PI / 2)); const d = Math.min(size[1], size[2]); size = [d, size[0], d] }
    let color = '#a3a2a5'
    const c8 = get('Color3uint8'), c3 = get('Color')
    if (c8) { const v = parseInt(c8.textContent ?? '0') >>> 0; color = '#' + (v & 0xffffff).toString(16).padStart(6, '0') }
    else if (c3) { color = '#' + ['R', 'G', 'B'].map((t) => Math.round(clamp01(num(c3, t)) * 255).toString(16).padStart(2, '0')).join('') }
    const mt = parseInt(get('Material')?.textContent ?? '256')
    const nm = get('Name')?.textContent || cls
    parts.push({
      id: 'p' + n, name: (cls === 'MeshPart' || cls === 'UnionOperation' ? `[${cls}] ` : '') + nm, shape, pos, size, rot: m3ToEuler(R),
      color, material: matByToken.get(mt) ?? 'Plastic', transparency: parseFloat(get('Transparency')?.textContent ?? '0') || 0,
      anchored: get('Anchored')?.textContent !== 'false', canCollide: get('CanCollide')?.textContent !== 'false',
    })
    n++
  }
  if (!parts.length) throw new Error('ไม่พบ Part ในไฟล์ .rbxmx')
  if (approx) warnings.push(`MeshPart/Union ${approx} ชิ้นถูกแทนด้วยกล่องขนาดเท่ากัน (ไฟล์ไม่มีข้อมูลรูปทรงจริง)`)
  if (unknown) warnings.push(`ข้ามชิ้นที่ไม่รู้จัก ${unknown} ชิ้น`)
  // จัดให้กึ่งกลางอยู่ที่ (0, ฐาน=0, 0)
  let mn: V3 = [Infinity, Infinity, Infinity], mx: V3 = [-Infinity, -Infinity, -Infinity]
  for (const p of parts) for (let k = 0; k < 3; k++) { const e = Math.max(...p.size) / 2; mn[k] = Math.min(mn[k], p.pos[k] - (k === 1 ? p.size[1] / 2 : e)); mx[k] = Math.max(mx[k], p.pos[k] + e) }
  const off: V3 = [-(mn[0] + mx[0]) / 2, -mn[1], -(mn[2] + mx[2]) / 2]
  for (const p of parts) p.pos = p.pos.map((v, k) => Math.round((v + off[k]) * 1000) / 1000) as V3
  return { name, kind: 'parts', parts, warnings, triCount: 0 }
}

// ================= ทำเป็นชิ้น Mesh =================
/** ปรับหน่วย จัดกึ่งกลาง ทำกรอบหน่วย และคำนวณนอร์มอลถ้าไม่มี */
export function meshToAsset(raw: RawMesh, studsPerUnit: number, name: string): { asset: MeshAsset; dims: V3 } {
  const n = raw.pos.length / 3
  const P = new Float32Array(raw.pos.length)
  let mn: V3 = [Infinity, Infinity, Infinity], mx: V3 = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) { const v = raw.pos[i * 3 + k] * studsPerUnit; P[i * 3 + k] = v; mn[k] = Math.min(mn[k], v); mx[k] = Math.max(mx[k], v) }
  const dims: V3 = [0, 1, 2].map((k) => Math.max(0.01, mx[k] - mn[k])) as V3
  const c: V3 = [0, 1, 2].map((k) => (mn[k] + mx[k]) / 2) as V3
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) P[i * 3 + k] = (P[i * 3 + k] - c[k]) / dims[k]
  let N = raw.nrm
  let pos = P, col = raw.col, idx = raw.idx
  if (!N) {
    // ไม่มีนอร์มอล → แตกจุดให้แต่ละหน้า (เงาแบน) ถ้าไม่ใหญ่เกิน ไม่งั้นเฉลี่ยแบบเรียบ
    if (idx.length <= 600000) {
      const np = new Float32Array(idx.length * 3), nc = new Float32Array(idx.length * 3), nn = new Float32Array(idx.length * 3)
      for (let t = 0; t < idx.length; t += 3) {
        const ia = idx[t] * 3, ib = idx[t + 1] * 3, ic = idx[t + 2] * 3
        // คำนวณนอร์มอลในหน่วยจริง (ก่อนทำกรอบหน่วย)
        const A = [raw.pos[ia], raw.pos[ia + 1], raw.pos[ia + 2]], B = [raw.pos[ib], raw.pos[ib + 1], raw.pos[ib + 2]], Cc = [raw.pos[ic], raw.pos[ic + 1], raw.pos[ic + 2]]
        const u = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], v = [Cc[0] - A[0], Cc[1] - A[1], Cc[2] - A[2]]
        const nr = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
        for (let k = 0; k < 3; k++) {
          const src = idx[t + k] * 3, dst = (t + k) * 3
          np[dst] = P[src]; np[dst + 1] = P[src + 1]; np[dst + 2] = P[src + 2]
          nc[dst] = col[src]; nc[dst + 1] = col[src + 1]; nc[dst + 2] = col[src + 2]
          nn[dst] = nr[0]; nn[dst + 1] = nr[1]; nn[dst + 2] = nr[2]
        }
      }
      pos = np; col = nc; N = nn; idx = new Uint32Array(idx.length).map((_, i) => i)
    } else {
      N = new Float32Array(raw.pos.length)
      for (let t = 0; t < idx.length; t += 3) {
        const ia = idx[t] * 3, ib = idx[t + 1] * 3, ic = idx[t + 2] * 3
        const u = [raw.pos[ib] - raw.pos[ia], raw.pos[ib + 1] - raw.pos[ia + 1], raw.pos[ib + 2] - raw.pos[ia + 2]], v = [raw.pos[ic] - raw.pos[ia], raw.pos[ic + 1] - raw.pos[ia + 1], raw.pos[ic + 2] - raw.pos[ia + 2]]
        const nr = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
        for (const q of [ia, ib, ic]) { N[q] += nr[0]; N[q + 1] += nr[1]; N[q + 2] += nr[2] }
      }
    }
  }
  // นอร์มอลในกรอบหน่วย = n · dims (แล้ว normalize)
  const NN = new Float32Array(N.length)
  for (let i = 0; i < N.length; i += 3) {
    const x = N[i] * dims[0], y = N[i + 1] * dims[1], z = N[i + 2] * dims[2], l = Math.hypot(x, y, z) || 1
    NN[i] = x / l; NN[i + 1] = y / l; NN[i + 2] = z / l
  }
  const r3 = (v: number) => Math.round(v * 1000) / 1000
  return { asset: { id: newAssetId(), name, pos, nrm: NN, col, idx, dims: dims.map(r3) as V3 }, dims: dims.map(r3) as V3 }
}
