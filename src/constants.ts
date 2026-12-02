import type { Role } from './types'

export const ROLES: { key: Role; label: string; color: string }[] = [
  { key: 'normal', label: 'ทั่วไป', color: '#d3d7de' },
  { key: 'landmark', label: 'หอจุดสังเกต', color: '#bfaef2' },
  { key: 'hub', label: 'ที่รวมคน', color: '#9ccaf5' },
  { key: 'shop', label: 'ร้านค้า', color: '#f6d77f' },
  { key: 'house', label: 'บ้านซื้อได้', color: '#a5dba0' },
  { key: 'trialStart', label: 'จุดเริ่มด่าน', color: '#f5a3a3' },
]
export const roleColor = (r: Role) => ROLES.find((x) => x.key === r)?.color ?? '#d3d7de'
export const roleLabel = (r: Role) => ROLES.find((x) => x.key === r)?.label ?? r

export const DEFAULT_ACCENT = '#ff7a1a'
export const DEFAULT_HEIGHT = 80
export const ANGLE_STEP_DEG = 15
export const SNAP_PX = 10
export const HISTORY_LIMIT = 200
export const AUTOSAVE_MS = 10_000
export const STORAGE_KEY = 'neolumina.blockout.draft.v1'
