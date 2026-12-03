import { useEffect, useState } from 'react'
import type { Part } from './types'
import type { ImportResult } from './importers'
import { meshToAsset, readImport, STUDS_PER_M } from './importers'
import { putAsset } from './assets'
import { MESH_TRI_LIMIT } from './export'

export interface ImportAction { key: string; label: string; primary?: boolean }
const UNITS: [string, string, number | null][] = [
  ['auto', 'อัตโนมัติ (ตามไฟล์)', null], ['m', 'เมตร', STUDS_PER_M], ['cm', 'เซนติเมตร', STUDS_PER_M / 100], ['mm', 'มิลลิเมตร', STUDS_PER_M / 1000],
  ['studs', 'studs (หน่วย Roblox)', 1], ['in', 'นิ้ว', (0.0254 * STUDS_PER_M)], ['ft', 'ฟุต', 0.3048 * STUDS_PER_M],
]

/** หน้าต่างนำเข้าโมเดล: เลือกไฟล์ → ดูขนาด/หน่วย → เลือกการใช้งาน */
export default function ImportDialog({ actions, onDone, onClose }: { actions: ImportAction[]; onDone: (r: { name: string; parts: Part[]; action: string }) => void; onClose: () => void }) {
  const [res, setRes] = useState<ImportResult | null>(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [unit, setUnit] = useState('auto')
  const [fit, setFit] = useState('')
  const [names, setNames] = useState('')
  useEffect(() => { setFit('') }, [unit])

  const pick = async (files: FileList | null) => {
    if (!files?.length) return
    setErr(''); setRes(null); setBusy(true); setNames([...files].map((f) => f.name).join(', '))
    try { setRes(await readImport([...files])) } catch (e) { setErr((e as Error).message) }
    setBusy(false)
  }
  const factor = () => {
    const u = UNITS.find((x) => x[0] === unit)!
    return u[2] ?? (res?.metersPerUnit ?? 1) * STUDS_PER_M
  }
  // ขนาดก่อนย่อ (studs)
  const rawDims = (() => {
    if (!res?.mesh) return null
    const p = res.mesh.pos, mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity]
    for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], p[i + k]); mx[k] = Math.max(mx[k], p[i + k]) }
    const f = factor()
    return [0, 1, 2].map((k) => (mx[k] - mn[k]) * f)
  })()
  const fitH = parseFloat(fit)
  const scaleFit = rawDims && fitH > 0 ? fitH / Math.max(0.001, rawDims[1]) : 1
  const dims = rawDims?.map((v) => Math.round(v * scaleFit * 100) / 100)

  const run = async (action: string) => {
    if (!res) return
    if (res.kind === 'parts') { onDone({ name: res.name, parts: res.parts!, action }); return }
    const { asset, dims: d } = meshToAsset(res.mesh!, factor() * scaleFit, res.name)
    await putAsset(asset)
    const part: Part = { id: 'p1', name: res.name, shape: 'Mesh', assetId: asset.id, pos: [0, d[1] / 2, 0], size: d, rot: [0, 0, 0], color: '#ffffff', material: 'SmoothPlastic', transparency: 0, anchored: true, canCollide: true }
    onDone({ name: res.name, parts: [part], action })
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="max-h-[88vh] w-full max-w-lg overflow-y-auto rounded-xl bg-white p-5 shadow-xl">
        <div className="mb-3 flex items-center"><h2 className="flex-1 text-base font-semibold">⬆ Import โมเดล</h2><button className="rounded-md border border-neutral-300 px-3 py-1 text-sm" onClick={onClose}>ปิด</button></div>
        <label className="flex cursor-pointer flex-col items-center gap-1 rounded-lg border-2 border-dashed border-neutral-300 p-5 text-center text-sm hover:border-lumina hover:bg-orange-50"
          onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); pick(e.dataTransfer.files) }}>
          <span className="text-2xl">📦</span>
          <span><b>เลือกไฟล์</b> หรือลากมาวางตรงนี้</span>
          <span className="text-xs text-neutral-500">.glb · .gltf · .obj (+ .mtl) · .fbx (binary) · .rbxmx — เลือกหลายไฟล์พร้อมกันได้ (เช่น .obj กับ .mtl)</span>
          <input type="file" multiple hidden accept=".glb,.gltf,.bin,.obj,.mtl,.fbx,.rbxmx" onChange={(e) => pick(e.target.files)} />
        </label>
        {busy && <p className="mt-3 text-sm">กำลังอ่าน {names}…</p>}
        {err && <p className="mt-3 rounded-md bg-red-50 p-2 text-sm text-red-700">{err}</p>}
        {res && (
          <div className="mt-3 text-sm">
            <div className="rounded-md bg-neutral-100 p-2 leading-6">
              <b>{res.name}</b> · {res.kind === 'parts' ? `${res.parts!.length} ชิ้น (Part ของ Roblox — แก้ทีละชิ้นได้)` : `${res.triCount.toLocaleString()} สามเหลี่ยม`}
              {dims && <><br />ขนาด: {dims[0]} × {dims[1]} × {dims[2]} studs (กว้าง × สูง × ลึก) ≈ {Math.round(dims[1] * 0.28 * 10) / 10} ม. สูง</>}
            </div>
            {res.kind === 'mesh' && (
              <>
                <label className="mt-2 flex items-center gap-2"><span className="w-28 text-xs text-neutral-600">หน่วยในไฟล์</span>
                  <select className="flex-1 rounded-md border border-neutral-300 px-2 py-1" value={unit} onChange={(e) => setUnit(e.target.value)}>
                    {UNITS.map(([k, l]) => <option key={k} value={k}>{l}{k === 'auto' && res.metersPerUnit != null ? ` = ${res.metersPerUnit} ม.` : ''}</option>)}
                  </select></label>
                <label className="mt-2 flex items-center gap-2"><span className="w-28 text-xs text-neutral-600">ย่อให้สูง (studs)</span>
                  <input type="number" min={0} placeholder="ไม่ย่อ" className="flex-1 rounded-md border border-neutral-300 px-2 py-1" value={fit} onChange={(e) => setFit(e.target.value)} /></label>
                {res.triCount > MESH_TRI_LIMIT && <p className="mt-2 text-xs text-amber-700">⚠ เกิน {MESH_TRI_LIMIT.toLocaleString()} สามเหลี่ยม: ตอนส่งออก .rbxmx จะเป็นกล่องครอบแทน (ใช้ .glb นำเข้า Roblox เป็น MeshPart แทน) · .glb/.obj ส่งออกได้ครบ</p>}
              </>
            )}
            {res.warnings.map((w, i) => <p key={i} className="mt-1 text-xs text-neutral-500">• {w}</p>)}
            <div className="mt-3 flex flex-wrap gap-2">
              {actions.map((a) => (
                <button key={a.key} onClick={() => run(a.key)} className={`rounded-md px-3 py-1.5 text-sm ${a.primary ? 'bg-lumina font-semibold text-white hover:bg-lumina-dark' : 'border border-neutral-300 hover:bg-neutral-50'}`}>{a.label}</button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
