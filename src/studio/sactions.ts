import type { Part, Shape, StudioDoc } from './types'
import { DEFAULT_SIZE } from './types'
import type { V3 } from './math'
import { footprintKey, makePart, mapParts, scommit, sget, stoast, sui } from './store'
import type { Building } from '../types'
import { roleColor } from '../constants'
import { bbox } from '../geometry'

const sel = () => { const s = sget(); return s.doc.parts.filter((p) => s.ui.selected.includes(p.id)) }

export function addShape(shape: Shape, at?: V3) {
  const s = sget()
  const step = s.ui.snap || 1
  const p = at ?? [0, 0, 0]
  const size: V3 = [...DEFAULT_SIZE[shape]]
  const pos: V3 = [Math.round(p[0] / step) * step, size[1] / 2, Math.round(p[2] / step) * step]
  const { doc, part } = makePart(s.doc, shape, pos, size)
  scommit(doc)
  sui({ selected: [part.id] })
}
export function deleteSel() {
  const s = sget()
  const ids = new Set(sel().filter((p) => !p.locked).map((p) => p.id))
  if (!ids.size) return
  scommit({ ...s.doc, parts: s.doc.parts.filter((p) => !ids.has(p.id)) })
  sui({ selected: [] })
  stoast(`ลบ ${ids.size} ชิ้น`)
}
function cloneInto(doc: StudioDoc, src: Part[], off: V3): { doc: StudioDoc; ids: string[] } {
  let n = doc.nextId
  const copies = src.map((p) => ({ ...p, id: 'p' + n, name: p.name.replace(/\d+$/, '') + n++, locked: false, pos: [p.pos[0] + off[0], p.pos[1] + off[1], p.pos[2] + off[2]] as V3, profile: p.profile?.map((q) => [...q] as [number, number]) }))
  return { doc: { ...doc, nextId: n, parts: [...doc.parts, ...copies] }, ids: copies.map((p) => p.id) }
}
export function duplicateSel(offset = true) {
  const src = sel()
  if (!src.length) return false
  const s = sget()
  const o = offset ? Math.max(s.ui.snap, 1) * 2 : 0
  const r = cloneInto(s.doc, src, [o, 0, o])
  scommit(r.doc)
  sui({ selected: r.ids })
  return true
}
let clip: Part[] = []
export function copySel() { clip = sel().map((p) => ({ ...p })); if (clip.length) { try { localStorage.setItem('neolumina.studio.clip', JSON.stringify(clip)) } catch { /* */ } stoast(`คัดลอก ${clip.length} ชิ้น`) } }
export function cutSel() { copySel(); deleteSel() }
export function pasteClip() {
  let src = clip
  if (!src.length) { try { src = JSON.parse(localStorage.getItem('neolumina.studio.clip') || '[]') } catch { src = [] } }
  if (!src.length) { stoast('คลิปบอร์ดว่าง'); return }
  const s = sget()
  const o = Math.max(s.ui.snap, 1) * 2
  const r = cloneInto(s.doc, src, [o, 0, o])
  scommit(r.doc)
  sui({ selected: r.ids })
  stoast(`วาง ${r.ids.length} ชิ้น`)
}
export function nudgeSel(d: V3) {
  const s = sget()
  const ids = sel().filter((p) => !p.locked).map((p) => p.id)
  if (!ids.length) return
  scommit(mapParts(s.doc, ids, (p) => ({ ...p, pos: [p.pos[0] + d[0], p.pos[1] + d[1], p.pos[2] + d[2]].map((v) => Math.round(v * 1000) / 1000) as V3 })))
}
export function setHidden(ids: string[], v: boolean) { scommit(mapParts(sget().doc, ids, (p) => ({ ...p, hidden: v }))); if (v) sui({ selected: sget().ui.selected.filter((i) => !ids.includes(i)) }) }
export function patchSel(patch: Partial<Part>) {
  const s = sget()
  const ids = sel().filter((p) => !p.locked || Object.keys(patch).every((k) => k === 'locked' || k === 'hidden')).map((p) => p.id)
  if (!ids.length) { stoast('ชิ้นที่เลือกถูกล็อก'); return }
  scommit(mapParts(s.doc, ids, (p) => ({ ...p, ...patch })))
}
/** วางชิ้นที่เลือกให้ฐานแตะพื้น (Y = 0) */
export function dropToGround() {
  const s = sget()
  const ids = sel().filter((p) => !p.locked).map((p) => p.id)
  scommit(mapParts(s.doc, ids, (p) => ({ ...p, pos: [p.pos[0], p.size[1] / 2, p.pos[2]] })))
}

/** บันได: กว้าง w, สูงรวม h, จำนวนขั้น n, ความลึกต่อขั้น run — ขึ้นไปทางทิศเหนือ (−Z) */
export function addStairs(w: number, h: number, n: number, run: number, at: V3) {
  let doc = sget().doc
  const rise = h / n
  const ids: string[] = []
  for (let i = 0; i < n; i++) {
    const r = makePart(doc, 'Block', [at[0], rise * (i + 0.5), at[2] - run * (i + 0.5)], [w, rise * (i + 1), run].map((v) => Math.round(v * 1000) / 1000) as V3, { name: `ขั้นบันได${i + 1}`, color: '#b9bcc4', material: 'Concrete' })
    // ให้แต่ละขั้นตันถึงพื้น (ทำ blockout ง่าย ไม่มีช่องโหว่)
    r.part.pos = [at[0], (rise * (i + 1)) / 2, at[2] - run * (i + 0.5)]
    doc = r.doc; ids.push(r.part.id)
  }
  scommit(doc)
  sui({ selected: ids })
  stoast(`สร้างบันได ${n} ขั้น สูงขั้นละ ${Math.round(rise * 100) / 100} studs`)
}

// ================= เชื่อมกับผัง 2D =================
/** สร้างชิ้นจากตึกในผัง (จุด 0,0,0 = กึ่งกลางกรอบของตึกบนพื้น) */
export function partsFromBuilding(b: Building, mode: 'solid' | 'floors', floorHeight: number): StudioDoc {
  let doc: StudioDoc = { name: b.name || b.id, parts: [], nextId: 1, link: { buildingId: b.id, footprint: footprintKey(b.points) } }
  const bb = bbox([b.points])
  const cx = (bb.minX + bb.maxX) / 2, cz = (bb.minZ + bb.maxZ) / 2
  const w = Math.max(0.1, bb.maxX - bb.minX), d = Math.max(0.1, bb.maxZ - bb.minZ)
  const h = Math.max(1, b.height)
  const color = roleColor(b.role)
  // ฐานแบบสี่เหลี่ยม (หมุนได้) → Block, อื่น ๆ → Prism
  const rect = rectOf(b.points)
  const body = (y: number, hh: number, extra: Partial<Part>) => {
    if (rect) return makePart(doc, 'Block', [rect.c[0] - cx, y, rect.c[1] - cz], [rect.w, hh, rect.d], { rot: [0, rect.angle, 0], ...extra })
    const profile = b.points.map(([x, z]) => [Math.round(((x - cx) / w) * 1e5) / 1e5, Math.round(((z - cz) / d) * 1e5) / 1e5] as [number, number])
    return makePart(doc, 'Prism', [0, y, 0], [w, hh, d], { profile, ...extra })
  }
  if (mode === 'solid') {
    const r = body(h / 2, h, { name: 'ตัวตึก', color, material: 'Concrete' }); doc = r.doc
  } else {
    const floors = Math.max(1, Math.round(h / floorHeight))
    const fh = h / floors
    for (let i = 0; i <= floors; i++) {
      const r = body(i * fh + 0.5, 1, { name: i === 0 ? 'พื้นชั้นล่าง' : i === floors ? 'ดาดฟ้า' : `พื้นชั้น ${i + 1}`, color: i === floors ? color : '#c9ccd2', material: 'Concrete' })
      doc = r.doc
    }
    const r = body(h / 2, h, { name: 'ผนัง (ร่าง)', color: '#9fc3e6', material: 'Glass', transparency: 0.75, canCollide: false })
    doc = r.doc
  }
  return doc
}
function rectOf(pts: [number, number][]): { c: [number, number]; w: number; d: number; angle: number } | null {
  if (pts.length !== 4) return null
  for (let i = 0; i < 4; i++) {
    const a = pts[i], b = pts[(i + 1) % 4], c = pts[(i + 2) % 4]
    const u = [b[0] - a[0], b[1] - a[1]], v = [c[0] - b[0], c[1] - b[1]]
    const lu = Math.hypot(u[0], u[1]), lv = Math.hypot(v[0], v[1])
    if (lu < 1e-6 || lv < 1e-6 || Math.abs(u[0] * v[0] + u[1] * v[1]) / (lu * lv) > 1e-3) return null
  }
  const [a, b, , d] = pts
  const ex = [b[0] - a[0], b[1] - a[1]]
  const w = Math.hypot(ex[0], ex[1]), dd = Math.hypot(d[0] - a[0], d[1] - a[1])
  // Roblox Ry(θ): แกน X ของชิ้นชี้ไปที่ (cosθ, 0, −sinθ)
  let angle = (Math.atan2(-ex[1], ex[0]) * 180) / Math.PI
  angle = Math.round(angle * 1000) / 1000
  if (Math.abs(angle) < 1e-6) angle = 0
  const c: [number, number] = [(pts[0][0] + pts[2][0]) / 2, (pts[0][1] + pts[2][1]) / 2]
  return { c, w, d: dd, angle }
}
export const buildingCenter = (b: Building): V3 => { const bb = bbox([b.points]); return [(bb.minX + bb.maxX) / 2, 0, (bb.minZ + bb.maxZ) / 2] }
