import type { Building, Vec } from './types'
import { commit, getState, isEditable, mapBuildings, setUI, toast } from './store'
import { bbox, ensureCW, roundV } from './geometry'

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
  const copies: Building[] = src.map((b) => ({ ...b, id: 'b' + next++, locked: false, points: b.points.map((p) => [p[0] + off, p[1] + off] as Vec) }))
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
