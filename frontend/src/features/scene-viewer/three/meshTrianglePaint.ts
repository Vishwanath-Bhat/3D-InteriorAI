import * as THREE from 'three'

/**
 * OBJLoader often outputs non-indexed BufferGeometry. Per-triangle paint needs an index buffer.
 * Builds a trivial 0..N-1 index (one index per corner vertex).
 */
export function ensureIndexedForPainting(geo: THREE.BufferGeometry) {
  if (geo.index) return
  const pos = geo.attributes.position
  if (!pos) return
  const n = pos.count
  const arr = new Uint32Array(n)
  for (let i = 0; i < n; i++) arr[i] = i
  geo.setIndex(new THREE.Uint32BufferAttribute(arr, 1))
}

/** Turn on vertex-color multiply on shell materials (in-place; materials may be shared across slots). */
export function enableVertexColorPaint(mesh: THREE.Mesh) {
  const mats = mesh.material
  const list = Array.isArray(mats) ? mats : [mats]
  for (const m of list) {
    if (m instanceof THREE.MeshStandardMaterial && !m.vertexColors) {
      m.vertexColors = true
      m.needsUpdate = true
    }
  }
}

/**
 * Colors only the single clicked triangle (one side of a thin wall), by duplicating
 * that triangle's three vertices and assigning vertex colors on the new corners.
 * Requires indexed BufferGeometry (Three's OBJ path).
 */
export function paintSingleTriangleVertexColor(mesh: THREE.Mesh, hit: THREE.Intersection, hex: string): boolean {
  const fi = hit.faceIndex ?? -1
  if (fi < 0) return false

  const geo = mesh.geometry as THREE.BufferGeometry
  ensureIndexedForPainting(geo)
  const index = geo.index
  if (!index) return false

  const ia = index.getX(fi * 3)
  const ib = index.getX(fi * 3 + 1)
  const ic = index.getX(fi * 3 + 2)

  const pos = geo.attributes.position as THREE.BufferAttribute
  const nor = geo.attributes.normal as THREE.BufferAttribute | undefined
  const uv = geo.attributes.uv as THREE.BufferAttribute | undefined

  const oldCount = pos.count
  const n0 = oldCount
  const n1 = oldCount + 1
  const n2 = oldCount + 2
  const newCount = oldCount + 3

  const expandVec3 = (attr: THREE.BufferAttribute | undefined): THREE.BufferAttribute | undefined => {
    if (!attr) return undefined
    const arr = new Float32Array(newCount * 3)
    arr.set(attr.array as Float32Array)
    let w = oldCount * 3
    for (const vi of [ia, ib, ic]) {
      arr[w++] = attr.getX(vi)
      arr[w++] = attr.getY(vi)
      arr[w++] = attr.getZ(vi)
    }
    const na = new THREE.BufferAttribute(arr, 3)
    na.needsUpdate = true
    return na
  }

  const expandVec2 = (attr: THREE.BufferAttribute | undefined): THREE.BufferAttribute | undefined => {
    if (!attr) return undefined
    const arr = new Float32Array(newCount * 2)
    arr.set(attr.array as Float32Array)
    let w = oldCount * 2
    for (const vi of [ia, ib, ic]) {
      arr[w++] = attr.getX(vi)
      arr[w++] = attr.getY(vi)
    }
    const na = new THREE.BufferAttribute(arr, 2)
    na.needsUpdate = true
    return na
  }

  const newPos = expandVec3(pos)!
  geo.setAttribute('position', newPos)

  const newNor = expandVec3(nor)
  if (newNor) geo.setAttribute('normal', newNor)

  const newUv = expandVec2(uv)
  if (newUv) geo.setAttribute('uv', newUv)

  const paint = new THREE.Color().setStyle(hex)
  paint.convertSRGBToLinear()
  const colArr = new Float32Array(newCount * 3)
  const oldCol = geo.getAttribute('color') as THREE.BufferAttribute | undefined
  if (oldCol && oldCol.count === oldCount) {
    colArr.set(oldCol.array as Float32Array)
  } else {
    for (let i = 0; i < oldCount * 3; i++) colArr[i] = 1
  }
  for (let j = 0; j < 3; j++) {
    const o = (oldCount + j) * 3
    colArr[o] = paint.r
    colArr[o + 1] = paint.g
    colArr[o + 2] = paint.b
  }
  const colAttr = new THREE.BufferAttribute(colArr, 3)
  colAttr.needsUpdate = true
  geo.setAttribute('color', colAttr)

  const newIdx = new Uint32Array(index.count)
  for (let i = 0; i < index.count; i++) {
    newIdx[i] = index.getX(i)
  }
  newIdx[fi * 3] = n0
  newIdx[fi * 3 + 1] = n1
  newIdx[fi * 3 + 2] = n2
  geo.setIndex(new THREE.Uint32BufferAttribute(newIdx, 1))

  geo.computeBoundingSphere()
  geo.computeBoundingBox()
  geo.computeVertexNormals()

  enableVertexColorPaint(mesh)
  return true
}
