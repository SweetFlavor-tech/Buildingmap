// ชนิดแบบย่อของไลบรารี polygon-clipping (ใช้เฉพาะที่เรียก)
declare module 'polygon-clipping' {
  type Pair = [number, number]
  type Geom = Pair[][] | Pair[][][]
  const polygonClipping: {
    union(geom: Geom, ...geoms: Geom[]): Pair[][][]
    intersection(geom: Geom, ...geoms: Geom[]): Pair[][][]
    difference(subject: Geom, ...clips: Geom[]): Pair[][][]
    xor(geom: Geom, ...geoms: Geom[]): Pair[][][]
  }
  export default polygonClipping
}
