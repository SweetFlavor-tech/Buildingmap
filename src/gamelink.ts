// ส่งเมืองเข้าโฟลเดอร์เกม (neolumina/src/map/City.rbxmx) ผ่าน File System Access API
// เลือกไฟล์ครั้งแรกครั้งเดียว จำ handle ไว้ใน IndexedDB ครั้งต่อไปเขียนทับได้ทันที
// ใช้ได้ใน Chrome / Edge (Firefox, Safari ยังไม่รองรับ)

/* eslint-disable @typescript-eslint/no-explicit-any */
type Handle = any

const DB = 'nl-gamelink'
const STORE = 'handles'
const KEY = 'city'

function openDB(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const rq = indexedDB.open(DB, 1)
    rq.onupgradeneeded = () => rq.result.createObjectStore(STORE)
    rq.onsuccess = () => res(rq.result)
    rq.onerror = () => rej(rq.error)
  })
}

async function idb<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await openDB()
  return new Promise((res, rej) => {
    const rq = fn(db.transaction(STORE, mode).objectStore(STORE))
    rq.onsuccess = () => res(rq.result as T)
    rq.onerror = () => rej(rq.error)
  })
}

export const canLinkGame = () => typeof window !== 'undefined' && 'showSaveFilePicker' in window

export async function linkedFileName(): Promise<string | null> {
  try { const h = await idb<Handle | undefined>('readonly', (s) => s.get(KEY)); return h?.name ?? null } catch { return null }
}

async function pickFile(): Promise<Handle> {
  const h = await (window as any).showSaveFilePicker({
    suggestedName: 'City.rbxmx',
    types: [{ description: 'Roblox model (.rbxmx)', accept: { 'application/xml': ['.rbxmx'] } }],
  })
  await idb('readwrite', (s) => s.put(h, KEY))
  return h
}

/** เขียนข้อความลงไฟล์ในโฟลเดอร์เกม · repick = เลือกไฟล์ใหม่ · คืนชื่อไฟล์ หรือ null ถ้าผู้ใช้ยกเลิก */
export async function writeToGame(text: string, repick = false): Promise<string | null> {
  if (!canLinkGame()) throw new Error('เบราว์เซอร์นี้ไม่รองรับ — ใช้ Chrome หรือ Edge')
  try {
    let h: Handle | undefined = repick ? undefined : await idb<Handle | undefined>('readonly', (s) => s.get(KEY))
    if (h) {
      const opt = { mode: 'readwrite' }
      if ((await h.queryPermission(opt)) !== 'granted' && (await h.requestPermission(opt)) !== 'granted') h = undefined
    }
    if (!h) h = await pickFile()
    const w = await h.createWritable()
    await w.write(text)
    await w.close()
    return h.name as string
  } catch (e) {
    if ((e as Error).name === 'AbortError') return null
    throw e
  }
}
