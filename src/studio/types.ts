import type { V3 } from './math'

export type Shape = 'Block' | 'Wedge' | 'CornerWedge' | 'Cylinder' | 'Ball' | 'Prism' | 'Pyramid' | 'Cone' | 'HalfCylinder' | 'Arch' | 'Tube' | 'Mesh'

export interface Part {
  id: string
  name: string
  shape: Shape
  /** ตำแหน่งจุดกึ่งกลาง (studs) · +X ตะวันออก, +Y ขึ้น, +Z ใต้ */
  pos: V3
  /** ขนาด (studs) · Cylinder: แกนตั้ง = Y, เส้นผ่านศูนย์กลาง = min(X,Z) · Ball: เส้นผ่านศูนย์กลาง = min(X,Y,Z) */
  size: V3
  /** มุมแบบ Roblox Orientation (องศา, ลำดับ Y-X-Z) */
  rot: V3
  color: string
  material: string
  transparency: number
  anchored: boolean
  canCollide: boolean
  /** Prism: รูปฐานในกรอบ [-0.5,0.5] (แกน X,Z ของชิ้น) */
  profile?: [number, number][]
  /** Tube: ความหนาผนัง (studs) · Arch: ความหนาขา/คานซุ้ม (studs) */
  param?: number
  /** Mesh: id ของโมเดลที่ import (ในคลัง IndexedDB) */
  assetId?: string
  locked?: boolean
  hidden?: boolean
}

export interface StudioDoc {
  name: string
  parts: Part[]
  nextId: number
  /** ผูกกับตึกในผัง 2D (ถ้ามี) */
  link?: { buildingId?: string; objectId?: string; footprint?: string }
}

export const MATERIALS: [string, string, number][] = [
  ['Plastic', 'พลาสติก', 256], ['SmoothPlastic', 'พลาสติกเรียบ', 272], ['Concrete', 'คอนกรีต', 816], ['Brick', 'อิฐ', 848],
  ['Glass', 'กระจก', 1568], ['Metal', 'โลหะ', 1088], ['DiamondPlate', 'แผ่นเหล็กลาย', 1056], ['Wood', 'ไม้', 512],
  ['WoodPlanks', 'ไม้กระดาน', 528], ['Marble', 'หินอ่อน', 784], ['Slate', 'หินชนวน', 800], ['Granite', 'แกรนิต', 832],
  ['Cobblestone', 'หินปูถนน', 880], ['Neon', 'นีออน', 288], ['Fabric', 'ผ้า', 1312], ['Grass', 'หญ้า', 1280], ['Sand', 'ทราย', 1296],
]
export const SHAPES: { key: Shape; label: string; icon: string }[] = [
  { key: 'Block', label: 'บล็อก', icon: '◼' },
  { key: 'Wedge', label: 'ลิ่ม', icon: '◢' },
  { key: 'Cylinder', label: 'ทรงกระบอก', icon: '⬭' },
  { key: 'Ball', label: 'ทรงกลม', icon: '●' },
  { key: 'Prism', label: 'ปริซึม (ฐานหลายเหลี่ยม)', icon: '⬟' },
  { key: 'CornerWedge', label: 'ลิ่มมุม (หลังคาปั้นหยา)', icon: '◤' },
  { key: 'Pyramid', label: 'พีระมิด', icon: '▲' },
  { key: 'Cone', label: 'กรวย', icon: '▵' },
  { key: 'HalfCylinder', label: 'ครึ่งทรงกระบอก (หลังคาโค้ง)', icon: '◓' },
  { key: 'Arch', label: 'ซุ้มโค้ง (ประตูโค้ง)', icon: '∩' },
  { key: 'Tube', label: 'ท่อ / วงแหวน', icon: '◎' },
  { key: 'Mesh', label: 'โมเดลที่ import', icon: '📦' },
]
export const DEFAULT_SIZE: Record<Shape, [number, number, number]> = {
  Block: [8, 4, 8], Wedge: [8, 4, 8], CornerWedge: [8, 4, 8], Cylinder: [4, 8, 4], Ball: [4, 4, 4], Prism: [8, 4, 8],
  Pyramid: [8, 8, 8], Cone: [6, 8, 6], HalfCylinder: [8, 4, 12], Arch: [12, 10, 2], Tube: [8, 8, 8], Mesh: [4, 4, 4],
}
export const DEFAULT_PARAM: Partial<Record<Shape, number>> = { Tube: 1, Arch: 2 }
