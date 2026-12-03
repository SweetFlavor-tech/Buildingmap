// คลังโมเดลที่ import (เก็บใน IndexedDB เพราะไฟล์อาจใหญ่เกิน localStorage)
export interface MeshAsset {
  id: string
  name: string
  /** จุดยอดในกรอบหน่วย [-0.5,0.5]^3 */
  pos: Float32Array
  nrm: Float32Array
  col: Float32Array // rgb ต่อจุด (0..1)
  idx: Uint32Array
  /** ขนาดจริงตอน import (studs) */
  dims: [number, number, number]
}

const assets = new Map<string, MeshAsset>()
export const getAsset = (id?: string) => (id ? assets.get(id) : undefined)
export const allAssets = () => [...assets.values()]

const DB = 'neolumina', STORE = 'meshes'
function open(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    if (typeof indexedDB === 'undefined') { rej(new Error('no indexedDB')); return }
    const r = indexedDB.open(DB, 1)
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE, { keyPath: 'id' }) }
    r.onsuccess = () => res(r.result)
    r.onerror = () => rej(r.error)
  })
}
export async function putAsset(a: MeshAsset) {
  assets.set(a.id, a)
  window.dispatchEvent(new Event('nl-assets-changed'))
  try {
    const db = await open()
    await new Promise<void>((res, rej) => { const tx = db.transaction(STORE, 'readwrite'); tx.objectStore(STORE).put(a); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error) })
  } catch { /* เก็บไว้ในหน่วยความจำอย่างเดียว */ }
}
let loaded: Promise<void> | null = null
export function loadAssets(): Promise<void> {
  if (loaded) return loaded
  loaded = (async () => {
    try {
      const db = await open()
      const list = await new Promise<MeshAsset[]>((res, rej) => { const tx = db.transaction(STORE, 'readonly'); const q = tx.objectStore(STORE).getAll(); q.onsuccess = () => res(q.result as MeshAsset[]); q.onerror = () => rej(q.error) })
      for (const a of list) assets.set(a.id, a)
      if (list.length) window.dispatchEvent(new Event('nl-assets-changed'))
    } catch { /* ไม่มี IndexedDB */ }
  })()
  return loaded
}
export const newAssetId = () => 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
