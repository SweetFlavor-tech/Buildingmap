// จัดกลุ่มตึก + รวมตึกแบบ Pathfinder ของ Illustrator (Unite / Minus Front / Intersect)
import polygonClipping from 'polygon-clipping'
import type { Building, Vec } from './types'
import { commit, getState, isEditable, setUI, toast } from './store'
import { ensureCW, roundV } from './geometry'
import { polyArea, simplify } from './clip'
import { copyName } from './naming'

const selectedEditable = () => {
  const s = getState()
  return s.doc.buildings.filter((b) => s.ui.selected.includes(b.id) && isEditable(b))
}

// ================= กลุ่ม =================
export function groupSelection() {
  const s = getState()
  const list = selectedEditable()
  if (list.length < 2) { toast('เลือกตึกอย่างน้อย 2 ชิ้นเพื่อจัดกลุ่ม'); return }
  const g = 'g' + Date.now().toString(36)
  const ids = new Set(list.map((b) => b.id))
  commit({ ...s.doc, buildings: s.doc.buildings.map((b) => (ids.has(b.id) ? { ...b, group: g } : b)) })
  setUI({ groupEdit: null })
  toast(`🔗 จัดกลุ่ม ${ids.size} ตึกแล้ว · ดับเบิลคลิกเพื่อแก้ทีละตึก · Ctrl+Shift+G เลิกกลุ่ม`)
}

export function ungroupSelection() {
  const s = getState()
  const ids = new Set(s.ui.selected)
  const groups = new Set(s.doc.buildings.filter((b) => ids.has(b.id) && b.group).map((b) => b.group!))
  if (!groups.size) { toast('ตึกที่เลือกไม่ได้อยู่ในกลุ่ม'); return }
  commit({ ...s.doc, buildings: s.doc.buildings.map((b) => (b.group && groups.has(b.group) ? (({ group: _g, ...rest }) => rest)(b) as Building : b)) })
  setUI({ groupEdit: null })
  toast(`เลิกกลุ่มแล้ว ${groups.size} กลุ่ม`)
}

/** ตอนทำสำเนา/วาง: ให้สำเนาได้ id กลุ่มใหม่ (ไม่ไปปนกับกลุ่มเดิม) */
export function remapGroups(copies: Building[]): Building[] {
  const map = new Map<string, string>()
  let n = 0
  return copies.map((b) => {
    if (!b.group) return b
    if (!map.has(b.group)) map.set(b.group, 'g' + Date.now().toString(36) + (n++).toString(36))
    return { ...b, group: map.get(b.group)! }
  })
}

// ================= Pathfinder =================
type Ring = [number, number][]
type MultiPoly = Ring[][]
export type PathOp = 'unite' | 'minusFront' | 'intersect'
export const PATH_OPS: { op: PathOp; label: string; icon: string; title: string }[] = [
  { op: 'unite', label: 'รวม', icon: '⬛', title: 'Unite — รวมตึกที่เลือกเป็นชิ้นเดียว (ใช้ค่าของตึกล่างสุด)' },
  { op: 'minusFront', label: 'เจาะ', icon: '◩', title: 'Minus Front — เอาตึกบนสุดไปเจาะตึกที่อยู่ข้างใต้' },
  { op: 'intersect', label: 'ส่วนทับ', icon: '◧', title: 'Intersect — เหลือเฉพาะส่วนที่ทับกันทุกชิ้น' },
]

const toPoly = (b: Building): Ring[] => [b.points.map(([x, z]) => [x, z] as [number, number])]

/** แปลงผลลัพธ์เป็นรายการรูปหลายเหลี่ยม (ตัดรูข้างใน, ลบจุดซ้ำ/จุดบนเส้นตรง) */
function outers(mp: MultiPoly): { polys: Vec[][]; holes: number } {
  const polys: Vec[][] = []
  let holes = 0
  for (const poly of mp) {
    if (!poly.length) continue
    holes += poly.length - 1
    let ring = poly[0].map(([x, z]) => roundV([x, z]))
    if (ring.length > 1) { const a = ring[0], b = ring[ring.length - 1]; if (a[0] === b[0] && a[1] === b[1]) ring = ring.slice(0, -1) }
    ring = simplify(ring, 0.01)
    if (ring.length >= 3 && polyArea(ring) >= 1) polys.push(ensureCW(ring))
  }
  return { polys, holes }
}

export function pathfinder(op: PathOp) {
  const s = getState()
  const order = new Map(s.doc.buildings.map((b, i) => [b.id, i]))
  const list = selectedEditable().sort((a, b) => order.get(a.id)! - order.get(b.id)!) // ล่าง → บน
  if (list.length < 2) { toast('เลือกตึกที่ทับกันอย่างน้อย 2 ชิ้น'); return }
  const bottom = list[0], top = list[list.length - 1]
  const used = new Set(list.map((b) => b.id))
  let next = s.doc.nextId
  const taken = new Set(s.doc.buildings.map((b) => b.name))
  const mk = (src: Building, pts: Vec[], keepId: boolean): Building => ({ ...src, id: keepId ? src.id : 'b' + next++, name: keepId ? src.name : copyName(src.name, taken), points: pts, modelRot: undefined })

  let created: Building[] = []
  let holes = 0
  try {
    if (op === 'unite' || op === 'intersect') {
      const [first, ...rest] = list.map(toPoly)
      const res = (op === 'unite' ? polygonClipping.union(first, ...rest) : polygonClipping.intersection(first, ...rest)) as MultiPoly
      const o = outers(res); holes = o.holes
      if (!o.polys.length) { toast(op === 'intersect' ? 'ตึกที่เลือกไม่ได้ทับกัน' : 'รวมไม่สำเร็จ'); return }
      created = o.polys.map((p, i) => mk(bottom, p, i === 0))
    } else {
      const cutter = toPoly(top)
      for (const b of list.slice(0, -1)) {
        const o = outers(polygonClipping.difference(toPoly(b), cutter) as MultiPoly)
        holes += o.holes
        o.polys.forEach((p, i) => created.push(mk(b, p, i === 0)))
      }
    }
  } catch (e) {
    toast('คำนวณรูปไม่สำเร็จ: ' + (e as Error).message)
    return
  }

  // วางผลลัพธ์แทนตำแหน่งของตึกล่างสุด (คงลำดับบน-ล่าง)
  const out: Building[] = []
  for (const b of s.doc.buildings) {
    if (b.id === bottom.id) out.push(...created)
    else if (!used.has(b.id)) out.push(b)
  }
  commit({ ...s.doc, nextId: next, buildings: out })
  setUI({ selected: created.map((b) => b.id), selVertex: null })
  const name = PATH_OPS.find((x) => x.op === op)!.label
  toast(`${name}แล้ว → ${created.length} ชิ้น${holes ? ` · ⚠ มีรูข้างใน ${holes} รู ถูกตัดทิ้ง (ตึกเก็บได้แค่เส้นรอบนอก)` : ''}`)
}
