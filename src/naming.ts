// ตั้งชื่อตึกอัตโนมัติ: ตึกใหม่ได้ "ตึก N" · สำเนา/ชิ้นที่แตกออก ได้ "ชื่อ-2" · ปุ่มตั้งชื่อใหม่ทั้งชุด (ลำดับ / โซน / ประเภท)
import type { Building, Doc } from './types'
import { centroid } from './geometry'
import { roleLabel } from './constants'

export const DEFAULT_PREFIX = 'ตึก'
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** ชื่อถัดไปแบบ "prefix N" ที่ยังไม่มีใครใช้ */
export function nextNumbered(names: Iterable<string>, prefix = DEFAULT_PREFIX): string {
  const re = new RegExp(`^${esc(prefix)} (\\d+)$`)
  let max = 0
  for (const n of names) { const m = re.exec(n); if (m) max = Math.max(max, +m[1]) }
  return `${prefix} ${max + 1}`
}

/** ชื่อสำหรับสำเนา: "ร้าน A" → "ร้าน A-2", "ร้าน A-2" → "ร้าน A-3" (ข้ามชื่อที่มีแล้ว) */
export function copyName(name: string, taken: Set<string>): string {
  if (!name) return name
  const base = name.replace(/-\d+$/, '')
  let k = 2
  while (taken.has(`${base}-${k}`)) k++
  const out = `${base}-${k}`
  taken.add(out)
  return out
}

/** ตั้งชื่อสำเนาทั้งชุด (ชื่อไม่ซ้ำกับตึกที่มีอยู่และกันเอง) */
export function nameCopies(doc: Doc, copies: Building[]): Building[] {
  const taken = new Set(doc.buildings.map((b) => b.name))
  return copies.map((b) => ({ ...b, name: copyName(b.name, taken) }))
}

export type NameMode = 'number' | 'zone' | 'role'
export type NameTarget = 'selected' | 'unnamed' | 'all'

const colLetter = (i: number) => { let s = ''; i++; while (i > 0) { const r = (i - 1) % 26; s = String.fromCharCode(65 + r) + s; i = Math.floor((i - 1) / 26) } return s }

/**
 * คืนชื่อใหม่ของตึกเป้าหมาย (map id → ชื่อ) เรียงจากซ้ายบน → ขวาล่าง
 * - number: "prefix 1, 2, 3…"
 * - zone: แบ่งแผนที่เป็นช่องละ cell studs → คอลัมน์ = ตัวอักษร, แถว = ตัวเลข เช่น "B3-01"
 * - role: ตามประเภท เช่น "ร้านค้า 1", "บ้านซื้อได้ 2"
 */
export function planNames(doc: Doc, targets: Building[], mode: NameMode, prefix: string, cell: number): Map<string, string> {
  const out = new Map<string, string>()
  if (!targets.length) return out
  const tset = new Set(targets.map((b) => b.id))
  const keep = doc.buildings.filter((b) => !tset.has(b.id)).map((b) => b.name)
  const pos = (b: Building) => centroid(b.points)
  const rowSize = Math.max(20, cell / 2)
  const order = (a: Building, b: Building) => { const p = pos(a), q = pos(b); const ra = Math.floor(p[1] / rowSize), rb = Math.floor(q[1] / rowSize); return ra - rb || p[0] - q[0] }
  const sorted = [...targets].sort(order)

  if (mode === 'number') {
    const p = prefix.trim() || DEFAULT_PREFIX
    const names = [...keep]
    for (const b of sorted) { const n = nextNumbered(names, p); names.push(n); out.set(b.id, n) }
  } else if (mode === 'role') {
    const names = [...keep]
    for (const b of sorted) { const n = nextNumbered(names, roleLabel(b.role)); names.push(n); out.set(b.id, n) }
  } else {
    const c = Math.max(10, cell)
    const x0 = -doc.size.w / 2, z0 = -doc.size.h / 2
    const zones = new Map<string, Building[]>()
    for (const b of sorted) {
      const [x, z] = pos(b)
      const code = colLetter(Math.max(0, Math.floor((x - x0) / c))) + (Math.max(0, Math.floor((z - z0) / c)) + 1)
      if (!zones.has(code)) zones.set(code, [])
      zones.get(code)!.push(b)
    }
    const taken = new Set(keep)
    for (const [code, list] of zones) {
      let k = 1
      for (const b of list) {
        let n: string
        do { n = `${code}-${String(k++).padStart(2, '0')}` } while (taken.has(n))
        taken.add(n); out.set(b.id, n)
      }
    }
  }
  return out
}

export const zoneGridInfo = (doc: Doc, cell: number) => {
  const c = Math.max(10, cell)
  return { cols: Math.ceil(doc.size.w / c), rows: Math.ceil(doc.size.h / c) }
}
