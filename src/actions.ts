import type { Building, Vec } from './types'
import { commit, getState, isEditable, mapBuildings, replaceDocSilently, setUI, toast } from './store'
import { footprintKey, readModels, writeModels } from './studio/store'
import { bbox, ensureCW, rotatePts, roundV } from './geometry'
import { remapGroups } from './groups'
import { nameCopies } from './naming'

const selectedEditable = () => {
  const s = getState()
  return s.doc.buildings.filter((b) => s.ui.selected.includes(b.id) && isEditable(b))
}

export function deleteSelection() {
  const s = getState()
  const del = selectedEditable()
  if (!del.length) {
    if (s.ui.selected.length) toast('ชิ้นที่เลือกถูกล็อกอยู่')
    return
  }
  const ids = new Set(del.map((b) => b.id))
  commit({ ...s.doc, buildings: s.doc.buildings.filter((b) => !ids.has(b.id)) })
  setUI({ selected: s.ui.selected.filter((id) => !ids.has(id)), selVertex: null })
  toast(`ลบแล้ว ${ids.size} ชิ้น`)
}

export function duplicateSelection() {
  const s = getState()
  const src = s.doc.buildings.filter((b) => s.ui.selected.includes(b.id) && !b.hidden)
  if (!src.length) return
  const off = Math.max(s.ui.snapOn ? s.ui.snap : 0, 10)
  let next = s.doc.nextId
  const copies: Building[] = nameCopies(s.doc, remapGroups(src.map((b) => ({ ...b, id: 'b' + next++, locked: false, points: b.points.map((p) => [p[0] + off, p[1] + off] as Vec) }))))
  commit({ ...s.doc, nextId: next, buildings: [...s.doc.buildings, ...copies] })
  setUI({ selected: copies.map((b) => b.id), selVertex: null, tool: 'select' })
  toast(`ทำสำเนา ${copies.length} ชิ้น`)
}

/** สะท้อน: axis 'x' = ซ้าย↔ขวา, 'z' = บน↔ล่าง (รอบกึ่งกลางกลุ่มที่เลือก) */
export function mirrorSelection(axis: 'x' | 'z') {
  const s = getState()
  const list = selectedEditable()
  if (!list.length) return
  const bb = bbox(list.map((b) => b.points))
  const cx = (bb.minX + bb.maxX) / 2, cz = (bb.minZ + bb.maxZ) / 2
  commit(mapBuildings(s.doc, list.map((b) => b.id), (b) => ({
    ...b,
    points: ensureCW(b.points.map(([x, z]) => roundV(axis === 'x' ? [2 * cx - x, z] : [x, 2 * cz - z]))),
  })))
}

/** แก้ค่าพร้อมกันทุกชิ้นที่เลือก (ชิ้นที่ล็อกจะแก้ได้แค่ช่อง ล็อก/ซ่อน) */
export function patchSelected(patch: Partial<Building>) {
  const s = getState()
  const onlyFlags = Object.keys(patch).every((k) => k === 'locked' || k === 'hidden')
  const ids = s.doc.buildings.filter((b) => s.ui.selected.includes(b.id) && (onlyFlags || isEditable(b))).map((b) => b.id)
  if (!ids.length) { toast('ชิ้นที่เลือกถูกล็อกอยู่'); return }
  commit(mapBuildings(s.doc, ids, (b) => ({ ...b, ...patch })))
}

// ================= คัดลอก / ตัด / วาง =================
const CLIP_KEY = 'neolumina.clipboard.v1'
let clip: Building[] | null = null

export function copySelection(silent = false): number {
  const s = getState()
  const list = s.doc.buildings.filter((b) => s.ui.selected.includes(b.id) && !b.hidden)
  if (!list.length) return 0
  clip = list.map((b) => ({ ...b, points: b.points.map((p) => [p[0], p[1]] as Vec) }))
  try { localStorage.setItem(CLIP_KEY, JSON.stringify(clip)) } catch { /* ไม่เป็นไร */ }
  if (!silent) toast(`คัดลอก ${list.length} ชิ้น`)
  return list.length
}
export function cutSelection() {
  const n = copySelection(true)
  if (!n) return
  deleteSelection()
  toast(`ตัด ${n} ชิ้น (Ctrl+V เพื่อวาง)`)
}
/** วาง: ถ้ามีตำแหน่งเมาส์ วางให้กึ่งกลางอยู่ที่เมาส์, inPlace = วางที่เดิม */
export function paste(at: Vec | null, inPlace = false) {
  let src = clip
  if (!src) { try { src = JSON.parse(localStorage.getItem(CLIP_KEY) || 'null') } catch { src = null } }
  if (!src || !src.length) { toast('คลิปบอร์ดว่าง — เลือกตึกแล้วกด Ctrl+C ก่อน'); return }
  const s = getState()
  const step = s.ui.snapOn && s.ui.snap ? s.ui.snap : 0
  const bb = bbox(src.map((b) => b.points))
  let dx = 0, dz = 0
  if (!inPlace) {
    if (at) {
      dx = at[0] - (bb.minX + bb.maxX) / 2
      dz = at[1] - (bb.minZ + bb.maxZ) / 2
      if (step) { dx = Math.round(dx / step) * step; dz = Math.round(dz / step) * step }
    } else { dx = dz = Math.max(step, 10) }
  }
  let next = s.doc.nextId
  const copies: Building[] = nameCopies(s.doc, remapGroups(src.map((b) => ({ ...b, id: 'b' + next++, locked: false, hidden: false, points: b.points.map((p) => roundV([p[0] + dx, p[1] + dz])) }))))
  commit({ ...s.doc, nextId: next, buildings: [...s.doc.buildings, ...copies] })
  setUI({ selected: copies.map((b) => b.id), selVertex: null, tool: 'select' })
  toast(`วาง ${copies.length} ชิ้น`)
}

// ================= ย้าย / หมุน / ลำดับ / ความสูง =================
export function nudge(dx: number, dz: number) {
  const list = selectedEditable()
  if (!list.length) return
  commit(mapBuildings(getState().doc, list.map((b) => b.id), (b) => ({ ...b, points: b.points.map((p) => roundV([p[0] + dx, p[1] + dz])) })))
}
export function rotateSelection(deg: number) {
  const list = selectedEditable()
  if (!list.length) return
  const bb = bbox(list.map((b) => b.points))
  const c: Vec = [(bb.minX + bb.maxX) / 2, (bb.minZ + bb.maxZ) / 2]
  const a = (deg * Math.PI) / 180
  commit(mapBuildings(getState().doc, list.map((b) => b.id), (b) => ({ ...b, points: rotatePts(b.points, c, a).map(roundV) })))
  noteModelRotation(list.map((b) => b.id), deg)
}
/** หมุนตึกในผัง (องศา 2D) → หมุนโมเดล 3D ที่ผูกไว้ตาม และอัปเดตรูปฐานที่จำไว้ (ไม่ให้ขึ้น ⚠ ผิด ๆ) */
export function noteModelRotation(ids: string[], deg2d: number) {
  const models = readModels()
  const withModel = ids.filter((id) => models[id])
  if (!withModel.length || !deg2d) return
  replaceDocSilently(mapBuildings(getState().doc, withModel, (b) => ({ ...b, modelRot: Math.round(((b.modelRot ?? 0) - deg2d) * 1000) / 1000 })))
  for (const id of withModel) {
    const b = getState().doc.buildings.find((x) => x.id === id)
    if (b && models[id].link) models[id] = { ...models[id], link: { ...models[id].link!, footprint: footprintKey(b.points) } }
  }
  writeModels(models)
}
/** dir: 'front' | 'back' — ลำดับการวาด (ตึกที่อยู่หลังสุดวาดทับ) */
export function reorder(dir: 'front' | 'back') {
  const s = getState()
  const ids = new Set(s.ui.selected)
  if (!ids.size) return
  const sel = s.doc.buildings.filter((b) => ids.has(b.id)), rest = s.doc.buildings.filter((b) => !ids.has(b.id))
  commit({ ...s.doc, buildings: dir === 'front' ? [...rest, ...sel] : [...sel, ...rest] })
  toast(dir === 'front' ? 'ย้ายขึ้นบนสุด' : 'ย้ายลงล่างสุด')
}
export function heightStep(floors: number) {
  const s = getState()
  const fh = s.doc.settings.floorHeight
  const list = selectedEditable()
  if (!list.length) return
  commit(mapBuildings(s.doc, list.map((b) => b.id), (b) => ({ ...b, height: Math.max(0, Math.round((b.height + floors * fh) * 100) / 100) })))
  const h = getState().doc.buildings.find((b) => b.id === list[0].id)?.height ?? 0
  toast(list.length === 1 ? `ความสูง ${h} studs (${Math.round((h / fh) * 10) / 10} ชั้น)` : `ความสูง ${floors > 0 ? '+' : ''}${floors} ชั้น · ${list.length} ตึก`)
}
export function toggleFlag(flag: 'locked' | 'hidden') {
  const s = getState()
  const list = s.doc.buildings.filter((b) => s.ui.selected.includes(b.id))
  if (!list.length) return
  const v = !list.every((b) => b[flag])
  patchSelected({ [flag]: v } as Partial<Building>)
  toast(flag === 'locked' ? (v ? '🔒 ล็อกแล้ว' : 'ปลดล็อกแล้ว') : (v ? 'ซ่อนแล้ว (แสดงคืนได้ที่แผงเลเยอร์)' : 'แสดงแล้ว'))
}

// ================= จัดตำแหน่ง =================
export type AlignMode = 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom'
/** ≥2 ชิ้น = เทียบกับกรอบรวมของกลุ่ม · 1 ชิ้น = เทียบกับแผนที่ */
export function align(mode: AlignMode) {
  const s = getState()
  const list = selectedEditable()
  if (!list.length) return
  const ref = list.length > 1 ? bbox(list.map((b) => b.points)) : { minX: -s.doc.size.w / 2, maxX: s.doc.size.w / 2, minZ: -s.doc.size.h / 2, maxZ: s.doc.size.h / 2 }
  commit(mapBuildings(s.doc, list.map((b) => b.id), (b) => {
    const bb = bbox([b.points])
    let dx = 0, dz = 0
    if (mode === 'left') dx = ref.minX - bb.minX
    if (mode === 'right') dx = ref.maxX - bb.maxX
    if (mode === 'hcenter') dx = (ref.minX + ref.maxX) / 2 - (bb.minX + bb.maxX) / 2
    if (mode === 'top') dz = ref.minZ - bb.minZ
    if (mode === 'bottom') dz = ref.maxZ - bb.maxZ
    if (mode === 'vcenter') dz = (ref.minZ + ref.maxZ) / 2 - (bb.minZ + bb.maxZ) / 2
    if (!dx && !dz) return b
    return { ...b, points: b.points.map((p) => roundV([p[0] + dx, p[1] + dz])) }
  }))
}

/** กระจายระยะห่างให้เท่ากัน (axis x = แนวนอน, z = แนวตั้ง) · gap = ระยะห่างที่ต้องการ (ไม่ใส่ = เฉลี่ยในช่วงเดิม) */
export function distribute(axis: 'x' | 'z', gap?: number) {
  const s = getState()
  const list = selectedEditable()
  const need = gap != null ? 2 : 3
  if (list.length < need) { toast(gap != null ? 'เลือกอย่างน้อย 2 ชิ้น' : 'เลือกอย่างน้อย 3 ชิ้น (หรือใส่ระยะห่าง)'); return }
  const k = axis === 'x' ? 0 : 1
  const items = list.map((b) => { const bb = bbox([b.points]); const min = k ? bb.minZ : bb.minX, max = k ? bb.maxZ : bb.maxX; return { b, min, max, c: (min + max) / 2 } }).sort((a, b) => a.c - b.c)
  const total = items.reduce((t, it) => t + (it.max - it.min), 0)
  const g = gap ?? (items[items.length - 1].max - items[0].min - total) / (items.length - 1)
  let cur = items[0].min
  const shift = new Map<string, number>()
  for (const it of items) { shift.set(it.b.id, cur - it.min); cur += it.max - it.min + g }
  commit(mapBuildings(s.doc, list.map((b) => b.id), (b) => {
    const d = shift.get(b.id) ?? 0
    if (!d) return b
    return { ...b, points: b.points.map((p) => roundV(k ? [p[0], p[1] + d] : [p[0] + d, p[1]])) }
  }))
  toast(`จัดระยะห่าง ${Math.round(g * 10) / 10} studs เท่ากัน`)
}

/** จัดตึกที่เลือกเป็นตาราง (cols คอลัมน์ เว้น gap studs) เรียงตามตำแหน่งเดิม บนลงล่าง ซ้ายไปขวา */
export function arrangeGrid(cols: number, gap: number) {
  const s = getState()
  const list = selectedEditable()
  if (list.length < 2) { toast('เลือกอย่างน้อย 2 ชิ้น'); return }
  cols = Math.max(1, Math.floor(cols))
  const items = list.map((b) => ({ b, bb: bbox([b.points]) }))
  const rowTol = Math.max(...items.map((i) => i.bb.maxZ - i.bb.minZ)) / 2
  items.sort((a, b) => (Math.abs(a.bb.minZ - b.bb.minZ) > rowTol ? a.bb.minZ - b.bb.minZ : a.bb.minX - b.bb.minX))
  const cw = Math.max(...items.map((i) => i.bb.maxX - i.bb.minX)), ch = Math.max(...items.map((i) => i.bb.maxZ - i.bb.minZ))
  const g0 = bbox(list.map((b) => b.points))
  const shift = new Map<string, Vec>()
  items.forEach((it, i) => {
    const col = i % cols, row = Math.floor(i / cols)
    const cx = g0.minX + col * (cw + gap) + cw / 2, cz = g0.minZ + row * (ch + gap) + ch / 2
    shift.set(it.b.id, [cx - (it.bb.minX + it.bb.maxX) / 2, cz - (it.bb.minZ + it.bb.maxZ) / 2])
  })
  commit(mapBuildings(s.doc, list.map((b) => b.id), (b) => { const d = shift.get(b.id)!; return { ...b, points: b.points.map((p) => roundV([p[0] + d[0], p[1] + d[1]])) } }))
  toast(`จัดเป็นตาราง ${cols} คอลัมน์ เว้น ${gap} studs`)
}

/** ทำสำเนากลุ่มที่เลือกเป็นตาราง nx × nz ชุด เว้นระยะ gap studs ระหว่างชุด */
export function arrayDuplicate(nx: number, nz: number, gap: number) {
  const s = getState()
  const src = s.doc.buildings.filter((b) => s.ui.selected.includes(b.id) && !b.hidden)
  nx = Math.max(1, Math.floor(nx)); nz = Math.max(1, Math.floor(nz))
  if (!src.length || nx * nz < 2) return
  if (nx * nz * src.length > 2000) { toast('จำนวนมากเกินไป'); return }
  const bb = bbox(src.map((b) => b.points))
  const ox = bb.maxX - bb.minX + gap, oz = bb.maxZ - bb.minZ + gap
  let next = s.doc.nextId
  let copies: Building[] = []
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    if (!i && !j) continue
    copies.push(...remapGroups(src.map((b) => ({ ...b, id: 'b' + next++, locked: false, points: b.points.map((p) => roundV([p[0] + i * ox, p[1] + j * oz])) }))))
  }
  copies = nameCopies(s.doc, copies)
  commit({ ...s.doc, nextId: next, buildings: [...s.doc.buildings, ...copies] })
  setUI({ selected: [...src.map((b) => b.id), ...copies.map((b) => b.id)], selVertex: null })
  toast(`สร้างสำเนา ${copies.length} ชิ้น (${nx} × ${nz} ชุด)`)
}

/** ปัดทุกจุดยอดของที่เลือกเข้ากริด */
export function snapSelectionToGrid() {
  const s = getState()
  const step = s.ui.snap || 1
  const list = selectedEditable()
  if (!list.length) return
  commit(mapBuildings(s.doc, list.map((b) => b.id), (b) => {
    const pts: Vec[] = []
    for (const p of b.points) {
      const q: Vec = [Math.round(p[0] / step) * step, Math.round(p[1] / step) * step]
      const last = pts[pts.length - 1]
      if (!last || last[0] !== q[0] || last[1] !== q[1]) pts.push(q)
    }
    if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop()
    return pts.length >= 3 ? { ...b, points: ensureCW(pts) } : b
  }))
  toast(`ปัดจุดยอดเข้ากริด ${step} studs`)
}
