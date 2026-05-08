import * as THREE from 'three'
import type { ElectricalPlan, ElectricalPort } from '../services/electricalPlan'

type MaterialState = {
  transparent: boolean
  opacity: number
  depthWrite: boolean
}

const shellMaterialState = new WeakMap<THREE.Material, MaterialState>()

function validBox(box: THREE.Box3): boolean {
  return Number.isFinite(box.min.x) && Number.isFinite(box.max.x) && !box.isEmpty()
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function addCylinderBetween(
  group: THREE.Group,
  start: THREE.Vector3,
  end: THREE.Vector3,
  radius: number,
  material: THREE.Material,
) {
  const delta = new THREE.Vector3().subVectors(end, start)
  const length = delta.length()
  if (length < 0.001) return

  const geometry = new THREE.CylinderGeometry(radius, radius, length, 14, 1)
  const mesh = new THREE.Mesh(geometry, material)
  mesh.name = 'electrical_cable_segment'
  mesh.position.copy(start).add(end).multiplyScalar(0.5)
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.normalize())
  group.add(mesh)
}

function addCablePath(group: THREE.Group, points: THREE.Vector3[], radius: number, material: THREE.Material) {
  for (let i = 1; i < points.length; i++) {
    addCylinderBetween(group, points[i - 1], points[i], radius, material)
  }
}

function addJunction(group: THREE.Group, position: THREE.Vector3, radius: number, material: THREE.Material) {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 18, 12), material)
  mesh.name = 'electrical_junction'
  mesh.position.copy(position)
  group.add(mesh)
}

function circuitMaterials(plan: ElectricalPlan): Map<string, THREE.MeshStandardMaterial> {
  const materials = new Map<string, THREE.MeshStandardMaterial>()
  plan.circuits.forEach((circuit) => {
    const color = new THREE.Color(circuit.color)
    materials.set(
      circuit.id,
      new THREE.MeshStandardMaterial({
        name: `electrical_${circuit.id}`,
        color,
        emissive: color.clone().multiplyScalar(0.55),
        emissiveIntensity: 1.45,
        roughness: 0.28,
      }),
    )
  })
  return materials
}

function fallbackMaterial(name: string, color: number): THREE.MeshStandardMaterial {
  const base = new THREE.Color(color)
  return new THREE.MeshStandardMaterial({
    name,
    color: base,
    emissive: base.clone().multiplyScalar(0.5),
    emissiveIntensity: 1.2,
    roughness: 0.3,
  })
}

function materialName(mesh: THREE.Mesh): string {
  const material = mesh.material
  if (Array.isArray(material)) return material.map((item) => item.name).join(' ')
  return material?.name ?? ''
}

function structureBoundsFromShell(shellRoot: THREE.Object3D): THREE.Box3 {
  const bounds = new THREE.Box3()
  let found = false

  shellRoot.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return
    const names = materialName(child)
    if (names.includes('floor_finish') || names.includes('stair_finish')) return

    child.updateWorldMatrix(true, false)
    const meshBounds = new THREE.Box3().setFromObject(child)
    if (!validBox(meshBounds)) return
    if (found) bounds.union(meshBounds)
    else bounds.copy(meshBounds)
    found = true
  })

  return found ? bounds : new THREE.Box3().setFromObject(shellRoot)
}

function pixelToWorldFactory(shellBounds: THREE.Box3, plan: ElectricalPlan) {
  const [px0, py0, px1, py1] = plan.mask.bounds
  const widthPx = Math.max(1, px1 - px0)
  const heightPx = Math.max(1, py1 - py0)
  const size = shellBounds.getSize(new THREE.Vector3())
  const floorZ = shellBounds.min.z
  const wallHeight = Math.max(size.z, 1)

  return ([px, py]: [number, number], heightRatio: number) => {
    const tx = (px - px0) / widthPx
    const ty = (py - py0) / heightPx
    return new THREE.Vector3(
      THREE.MathUtils.lerp(shellBounds.min.x, shellBounds.max.x, tx),
      THREE.MathUtils.lerp(shellBounds.max.y, shellBounds.min.y, ty),
      floorZ + wallHeight * clamp(heightRatio, 0, 1),
    )
  }
}

function wallNormalFor(point: [number, number], plan: ElectricalPlan): THREE.Vector3 {
  const [x0, y0, x1, y1] = plan.mask.bounds
  const [x, y] = point
  const distances = [
    { value: Math.abs(x - x0), normal: new THREE.Vector3(-1, 0, 0) },
    { value: Math.abs(x - x1), normal: new THREE.Vector3(1, 0, 0) },
    { value: Math.abs(y - y0), normal: new THREE.Vector3(0, 1, 0) },
    { value: Math.abs(y - y1), normal: new THREE.Vector3(0, -1, 0) },
  ].sort((a, b) => a.value - b.value)
  return distances[0].normal
}

function addWallPort(
  group: THREE.Group,
  port: ElectricalPort,
  position: THREE.Vector3,
  normal: THREE.Vector3,
  material: THREE.Material,
) {
  const onXWall = Math.abs(normal.x) > Math.abs(normal.y)
  const size =
    port.kind === 'ac_point'
      ? [0.08, 0.55, 0.34]
      : port.kind.includes('washing') || port.kind.includes('fridge')
        ? [0.07, 0.46, 0.3]
        : [0.05, 0.34, 0.22]
  const geometry = onXWall
    ? new THREE.BoxGeometry(size[0], size[1], size[2])
    : new THREE.BoxGeometry(size[1], size[0], size[2])
  const plate = new THREE.Mesh(geometry, material)
  plate.name = `electrical_${port.kind}`
  plate.position.copy(position).addScaledVector(normal, 0.055)
  group.add(plate)

  const indicator = new THREE.Mesh(new THREE.SphereGeometry(port.kind === 'ac_point' ? 0.095 : 0.065, 14, 10), material)
  indicator.name = `electrical_${port.kind}_indicator`
  indicator.position.copy(position).addScaledVector(normal, 0.115)
  group.add(indicator)
}

function addCeilingLight(group: THREE.Group, position: THREE.Vector3, material: THREE.Material) {
  const disk = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.045, 24), material)
  disk.name = 'electrical_ceiling_light'
  disk.rotation.x = Math.PI / 2
  disk.position.copy(position)
  group.add(disk)
}

function addFan(group: THREE.Group, position: THREE.Vector3, material: THREE.Material) {
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.06, 20), material)
  hub.name = 'electrical_ceiling_fan_hub'
  hub.rotation.x = Math.PI / 2
  hub.position.copy(position)
  group.add(hub)

  for (let i = 0; i < 3; i++) {
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.08, 0.03), material)
    blade.name = 'electrical_ceiling_fan_blade'
    blade.position.copy(position)
    blade.rotation.z = (Math.PI * 2 * i) / 3
    group.add(blade)
  }
}

function addPanel(group: THREE.Group, position: THREE.Vector3, normal: THREE.Vector3, material: THREE.Material) {
  const onXWall = Math.abs(normal.x) > Math.abs(normal.y)
  const panel = new THREE.Mesh(
    onXWall ? new THREE.BoxGeometry(0.08, 0.62, 0.86) : new THREE.BoxGeometry(0.62, 0.08, 0.86),
    material,
  )
  panel.name = 'electrical_service_panel'
  panel.position.copy(position).addScaledVector(normal, 0.08)
  group.add(panel)
}

function createFallbackOverlay(shellBounds: THREE.Box3): THREE.Group {
  const group = new THREE.Group()
  group.name = 'electrical_cabling_overlay'
  group.visible = false
  if (!validBox(shellBounds)) return group

  const size = shellBounds.getSize(new THREE.Vector3())
  const material = fallbackMaterial('electrical_fallback', 0x20d7ff)
  const z = shellBounds.min.z + size.z * 0.78
  const inset = clamp(Math.min(size.x, size.y) * 0.035, 0.25, 0.9)
  const points = [
    new THREE.Vector3(shellBounds.min.x + inset, shellBounds.min.y + inset, z),
    new THREE.Vector3(shellBounds.max.x - inset, shellBounds.min.y + inset, z),
    new THREE.Vector3(shellBounds.max.x - inset, shellBounds.max.y - inset, z),
    new THREE.Vector3(shellBounds.min.x + inset, shellBounds.max.y - inset, z),
    new THREE.Vector3(shellBounds.min.x + inset, shellBounds.min.y + inset, z),
  ]
  addCablePath(group, points, 0.055, material)
  points.slice(0, -1).forEach((point) => addJunction(group, point, 0.11, material))
  return group
}

export function createCablingOverlay(shellRoot: THREE.Object3D, plan: ElectricalPlan | null): THREE.Group {
  const shellBounds = structureBoundsFromShell(shellRoot)
  if (!plan) return createFallbackOverlay(shellBounds)

  const group = new THREE.Group()
  group.name = 'electrical_cabling_overlay'
  group.visible = false
  if (!validBox(shellBounds)) return group

  const materials = circuitMaterials(plan)
  const panelMaterial = fallbackMaterial('electrical_panel', 0xff6b6b)
  const toWorld = pixelToWorldFactory(shellBounds, plan)
  const ports = new Map(plan.ports.map((port) => [port.id, port]))

  const sourcePosition = toWorld(plan.source_panel.position, plan.source_panel.height_ratio)
  addPanel(group, sourcePosition, wallNormalFor(plan.source_panel.position, plan), panelMaterial)

  plan.routes.forEach((route) => {
    const material = materials.get(route.circuit) ?? fallbackMaterial(`electrical_${route.circuit}`, 0x20d7ff)
    const routePoints = route.points.map((point) => toWorld(point, route.height_ratio))
    addCablePath(group, routePoints, route.circuit === 'lighting' ? 0.035 : 0.045, material)
    if (routePoints.length > 0) addJunction(group, routePoints[routePoints.length - 1], 0.075, material)

    const port = ports.get(route.port_id)
    if (!port || routePoints.length === 0) return

    const anchor = routePoints[routePoints.length - 1]
    const portPosition = toWorld(port.position, port.height_ratio)
    const wallPosition = toWorld(port.wall_position, port.height_ratio)

    if (port.kind === 'ceiling_light' || port.kind === 'ceiling_fan') {
      addCablePath(group, [anchor, wallPosition, portPosition], 0.028, material)
      if (port.kind === 'ceiling_fan') addFan(group, portPosition, material)
      else addCeilingLight(group, portPosition, material)
      return
    }

    addCablePath(group, [anchor, wallPosition], 0.03, material)
    addWallPort(group, port, portPosition, wallNormalFor(port.wall_position, plan), material)
  })

  return group
}

export function setShellCablingTransparency(shellRoot: THREE.Object3D | null, enabled: boolean) {
  if (!shellRoot) return

  shellRoot.traverse((child) => {
    if (!(child instanceof THREE.Mesh) || !child.material) return
    const materials = Array.isArray(child.material) ? child.material : [child.material]

    materials.forEach((material) => {
      if (enabled) {
        if (!shellMaterialState.has(material)) {
          shellMaterialState.set(material, {
            transparent: material.transparent,
            opacity: material.opacity,
            depthWrite: material.depthWrite,
          })
        }
        material.transparent = true
        material.opacity = material.name.includes('window') ? 0.26 : material.name.includes('floor') ? 0.2 : 0.32
        material.depthWrite = false
      } else {
        const state = shellMaterialState.get(material)
        if (state) {
          material.transparent = state.transparent
          material.opacity = state.opacity
          material.depthWrite = state.depthWrite
          shellMaterialState.delete(material)
        }
      }
      material.needsUpdate = true
    })
  })
}

export function disposeCablingOverlay(group: THREE.Object3D | null) {
  if (!group) return

  const materials = new Set<THREE.Material>()
  group.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return
    child.geometry?.dispose()
    const material = child.material
    if (Array.isArray(material)) material.forEach((item) => materials.add(item))
    else if (material) materials.add(material)
  })
  materials.forEach((material) => material.dispose())
}
