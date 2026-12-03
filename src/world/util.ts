import type { Building, Doc, WorldObj } from '../types'
import type { Part, StudioDoc } from '../studio/types'
import type { V3 } from '../studio/math'
import { eulerToM3, m3ToEuler, m3apply, m3mul, rotY, v3 } from '../studio/math'
import { buildingCenter, partsFromBuilding } from '../studio/sactions'

/** ย้าย/หมุน (รอบ Y แบบ Roblox, องศา)/ย่อขยาย ชุดชิ้นเข้าตำแหน่งบนแมพ */
export function transformParts(parts: Part[], pos: V3, rotDeg: number, scale: number, idPrefix = ''): Part[] {
  const Ry = rotY((rotDeg * Math.PI) / 180)
  return parts.map((p) => ({
    ...p,
    id: idPrefix + p.id,
    pos: v3.add(pos, m3apply(Ry, v3.mul(p.pos, scale))),
    rot: rotDeg ? m3ToEuler(m3mul(Ry, eulerToM3(p.rot))) : p.rot,
    size: v3.mul(p.size, scale),
    param: p.param != null ? p.param * scale : undefined,
  }))
}

const blockCache = new WeakMap<Building, Part[]>()
/** ชิ้นของตึก (โมเดลถ้ามี ไม่งั้นก้อน blockout) ในพิกัดแมพ */
export function buildingParts(b: Building, models: Record<string, StudioDoc>, floorH: number, idPrefix = ''): Part[] {
  const m = models[b.id]
  if (m) return transformParts(m.parts.filter((p) => !p.hidden), buildingCenter(b), b.modelRot ?? 0, 1, idPrefix)
  let base = blockCache.get(b)
  if (!base) { base = partsFromBuilding(b, 'solid', floorH).parts; blockCache.set(b, base) }
  return transformParts(base, buildingCenter(b), 0, 1, idPrefix)
}
export const objectParts = (o: WorldObj, idPrefix = '') => transformParts(o.parts.filter((p) => !p.hidden), o.pos, o.rot, o.scale, idPrefix)

/** ทุกชิ้นในเมือง พร้อมเจ้าของ (สำหรับวาด/เลือก) */
export function cityParts(doc: Doc, models: Record<string, StudioDoc>): { parts: Part[]; owner: Map<string, string> } {
  const parts: Part[] = [], owner = new Map<string, string>()
  for (const b of doc.buildings) {
    if (b.hidden) continue
    for (const p of buildingParts(b, models, doc.settings.floorHeight, `B:${b.id}:`)) { parts.push(p); owner.set(p.id, 'B:' + b.id) }
  }
  for (const o of doc.objects) for (const p of objectParts(o, `O:${o.id}:`)) { parts.push(p); owner.set(p.id, 'O:' + o.id) }
  return { parts, owner }
}
