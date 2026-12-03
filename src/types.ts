export type Vec = [number, number]

export type Role = 'normal' | 'landmark' | 'hub' | 'shop' | 'house' | 'trialStart'

export interface Building {
  id: string
  name: string
  /** จุดยอดตามเข็มนาฬิกา (มองจากบน, +x ตะวันออก, +z ใต้) หน่วย studs */
  points: Vec[]
  height: number
  role: Role
  accent: string
  parapet: boolean
  climbable: boolean
  note: string
  // ค่าเฉพาะในตัวแก้ไข (ไม่ส่งออกใน JSON)
  locked: boolean
  hidden: boolean
  layer: 'buildings'
  /** การหมุนสะสมของโมเดล 3D ที่ผูกไว้ (องศา แบบ Roblox รอบแกน Y) */
  modelRot?: number
  /** id กลุ่ม (ตึกในกลุ่มเดียวกันถูกเลือก/ย้ายไปด้วยกัน) — เก็บในบันทึกอัตโนมัติ ไม่อยู่ใน JSON ส่งออก */
  group?: string
}

/** วัตถุ 3D ที่วางบนแมพ (เช่นโมเดลที่ import) */
export interface WorldObj {
  id: string
  name: string
  pos: [number, number, number]
  /** หมุนรอบแกน Y (องศา แบบ Roblox) */
  rot: number
  scale: number
  /** ชิ้นส่วนในพิกัดของวัตถุ (ฐานอยู่ที่ y = 0) */
  parts: import('./studio/types').Part[]
  source?: string
}

export interface Settings {
  floorHeight: number
  maxJump: number
  climbHeight: number
}

export interface Doc {
  size: { w: number; h: number }
  settings: Settings
  buildings: Building[]
  nextId: number
  backgroundOpacity: number
  objects: WorldObj[]
  /** ข้อมูลส่วนอื่นจากไฟล์ที่นำเข้า (ถนน น้ำ ฯลฯ) เก็บไว้ส่งออกต่อ ไม่ให้หาย */
  extras: Record<string, unknown>
}

export type Tool = 'select' | 'polygon' | 'rect' | 'circle' | 'pen' | 'cut'

export interface LayerState {
  visible: boolean
  locked: boolean
  opacity: number
}

export type SnapStep = 0 | 1 | 5 | 10
