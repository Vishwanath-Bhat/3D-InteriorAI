import { useCallback, useEffect, useRef, useState } from 'react'
import { MOUSE } from 'three'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js'
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js'
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js'
import { FurniturePreview } from './components/FurniturePreview'
import { fetchElectricalPlan, type ElectricalPlan } from './services/electricalPlan'
import { fetchFurnitureCatalog, furnitureModelUrl, type FurnitureCatalogItem } from './services/furnitureCatalog'
import { createCablingOverlay, disposeCablingOverlay, setShellCablingTransparency } from './three/cablingOverlay'
import { loadFurnitureFromUrl } from './three/furnitureLoader'
import { paintSingleTriangleVertexColor } from './three/meshTrianglePaint'

type Props = {
  objUrl: string
  mtlUrl: string
  electricalPlanVersion?: number
}

type ViewerMode = 'view' | 'paint' | 'place'
type GizmoMode = 'translate' | 'rotate' | 'scale'
type AxisKey = 'x' | 'y' | 'z'
type AxisValues = Record<AxisKey, number>
type TransformSnapshot = {
  position: AxisValues
  rotation: AxisValues
  scale: AxisValues
}

const PAINT_SWATCHES = [
  '#e8dcc8',
  '#c4a882',
  '#7eb8da',
  '#6bbf8a',
  '#d88a8a',
  '#9b8ad4',
  '#2d3748',
  '#f5f2eb',
]

const TRANSFORM_CONTROL_ROWS: { kind: keyof TransformSnapshot; label: string; step: string }[] = [
  { kind: 'position', label: 'Position', step: '0.1' },
  { kind: 'rotation', label: 'Rotation', step: '1' },
  { kind: 'scale', label: 'Scale', step: '0.05' },
]

const TRANSFORM_AXES: AxisKey[] = ['x', 'y', 'z']

function resourceBase(url: string): string {
  const noQuery = url.split('?')[0] ?? url
  try {
    if (noQuery.startsWith('http://') || noQuery.startsWith('https://')) {
      const u = new URL(noQuery)
      const p = u.pathname
      const slash = p.lastIndexOf('/')
      const dir = slash >= 0 ? p.slice(0, slash + 1) : '/'
      return `${u.origin}${dir}`
    }
  } catch {
    /* ignore */
  }
  const slash = noQuery.lastIndexOf('/')
  return slash >= 0 ? noQuery.slice(0, slash + 1) : '/'
}

function resourceFile(url: string): string {
  const noQuery = url.split('?')[0] ?? url
  const slash = noQuery.lastIndexOf('/')
  return slash >= 0 ? noQuery.slice(slash + 1) : noQuery
}

function patchShellMaterials(object: THREE.Object3D) {
  object.traverse((child) => {
    if (!(child instanceof THREE.Mesh) || !child.material) return

    const geo = child.geometry
    if (geo && typeof geo.computeVertexNormals === 'function') {
      geo.computeVertexNormals()
    }

    const upgrade = (m: THREE.Material): THREE.Material => {
      if (m instanceof THREE.MeshPhongMaterial) {
        const map = m.map
        const normalMap = m.normalMap
        m.map = null
        m.normalMap = null
        const std = new THREE.MeshStandardMaterial({
          name: m.name,
          color: m.color.clone(),
          map: map ?? undefined,
          normalMap: normalMap ?? undefined,
          ...(m.normalScale ? { normalScale: m.normalScale.clone() } : {}),
          emissive: m.emissive?.clone() ?? new THREE.Color(0),
          emissiveIntensity: m.emissiveIntensity,
          roughness: 0.82,
          metalness: 0.06,
          side: THREE.DoubleSide,
          transparent: m.transparent,
          opacity: m.opacity,
        })
        m.dispose()
        return std
      }
      m.side = THREE.DoubleSide
      return m
    }

    if (Array.isArray(child.material)) {
      child.material = child.material.map(upgrade)
    } else {
      child.material = upgrade(child.material)
    }
  })
}

function findShellMesh(root: THREE.Object3D): THREE.Mesh | null {
  let best: THREE.Mesh | null = null
  let bestScore = -1
  root.traverse((c) => {
    if (!(c instanceof THREE.Mesh) || !c.geometry?.attributes?.position) return
    const groups = c.geometry.groups?.length ?? 0
    const vc = c.geometry.attributes.position.count
    const score = groups * 1e15 + vc
    if (score > bestScore) {
      bestScore = score
      best = c
    }
  })
  return best
}

function isVisibleThroughRoot(object: THREE.Object3D, root: THREE.Object3D): boolean {
  let current: THREE.Object3D | null = object
  while (current) {
    if (!current.visible) return false
    if (current === root) return true
    current = current.parent
  }
  return false
}

function roundForInput(value: number, digits = 2): number {
  return Number(value.toFixed(digits))
}

function snapshotTransform(object: THREE.Object3D): TransformSnapshot {
  return {
    position: {
      x: roundForInput(object.position.x),
      y: roundForInput(object.position.y),
      z: roundForInput(object.position.z),
    },
    rotation: {
      x: roundForInput(THREE.MathUtils.radToDeg(object.rotation.x), 1),
      y: roundForInput(THREE.MathUtils.radToDeg(object.rotation.y), 1),
      z: roundForInput(THREE.MathUtils.radToDeg(object.rotation.z), 1),
    },
    scale: {
      x: roundForInput(object.scale.x),
      y: roundForInput(object.scale.y),
      z: roundForInput(object.scale.z),
    },
  }
}

function objectLabel(object: THREE.Object3D): string {
  const label = object.userData.furnitureLabel
  if (typeof label === 'string' && label.trim()) return label
  const file = object.userData.furnitureFile
  if (typeof file === 'string' && file.trim()) return file
  return object.name || `Item ${object.id}`
}

export function ObjMtlViewer({ objUrl, mtlUrl, electricalPlanVersion }: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const fullscreenRef = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [errMsg, setErrMsg] = useState('')

  const [mode, setMode] = useState<ViewerMode>('view')
  const [paintColor, setPaintColor] = useState('#7eb8da')
  const [catalog, setCatalog] = useState<FurnitureCatalogItem[]>([])
  const [placeFile, setPlaceFile] = useState<string | null>(null)
  const [hoverFile, setHoverFile] = useState<string | null>(null)
  const [fullscreenActive, setFullscreenActive] = useState(false)
  const [gizmoMode, setGizmoMode] = useState<GizmoMode>('translate')
  const [selectedLabel, setSelectedLabel] = useState<string | null>(null)
  const [selectedTransform, setSelectedTransform] = useState<TransformSnapshot | null>(null)
  const [cablingView, setCablingView] = useState(false)
  const [electricalPlan, setElectricalPlan] = useState<ElectricalPlan | null>(null)
  const [electricalPlanStatus, setElectricalPlanStatus] = useState<'loading' | 'ready' | 'fallback'>('loading')

  const setModeRef = useRef(setMode)
  const setGizmoModeRef = useRef(setGizmoMode)

  const modeRef = useRef<ViewerMode>('view')
  const paintColorRef = useRef(paintColor)
  const placeFileRef = useRef<string | null>(null)
  const gizmoModeRef = useRef(gizmoMode)
  const isTransformDraggingRef = useRef(false)

  const controlsRef = useRef<OrbitControls | null>(null)
  const transformRef = useRef<TransformControls | null>(null)
  const sceneRef = useRef<THREE.Scene | null>(null)
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null)
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null)
  const shellRef = useRef<THREE.Mesh | null>(null)
  const decorRef = useRef<THREE.Group | null>(null)
  const shellRootRef = useRef<THREE.Object3D | null>(null)
  const selectedRef = useRef<THREE.Object3D | null>(null)
  const catalogRef = useRef<FurnitureCatalogItem[]>([])
  const cablingViewRef = useRef(false)
  const cablingOverlayRef = useRef<THREE.Group | null>(null)
  const electricalPlanRef = useRef<ElectricalPlan | null>(null)

  useEffect(() => {
    modeRef.current = mode
    paintColorRef.current = paintColor
    placeFileRef.current = placeFile
    gizmoModeRef.current = gizmoMode
  }, [mode, paintColor, placeFile, gizmoMode])

  useEffect(() => {
    catalogRef.current = catalog
  }, [catalog])

  useEffect(() => {
    let cancelled = false
    void fetchElectricalPlan(electricalPlanVersion)
      .then((plan) => {
        if (cancelled) return
        setElectricalPlan(plan)
        setElectricalPlanStatus('ready')
      })
      .catch(() => {
        if (cancelled) return
        setElectricalPlan(null)
        setElectricalPlanStatus('fallback')
      })
    return () => {
      cancelled = true
    }
  }, [electricalPlanVersion])

  const syncControlsEnabled = useCallback(() => {
    const c = controlsRef.current
    if (!c) return
    const m = modeRef.current
    if (m === 'paint' || m === 'place') {
      c.enabled = false
      return
    }
    // view: camera moves unless actively dragging a transform handle
    c.enabled = !isTransformDraggingRef.current
  }, [])

  const updateSelectedTransform = useCallback(() => {
    const object = selectedRef.current
    setSelectedTransform(object ? snapshotTransform(object) : null)
    setSelectedLabel(object ? objectLabel(object) : null)
  }, [])

  const selectObject = useCallback(
    (object: THREE.Object3D | null) => {
      selectedRef.current = object
      if (object) {
        transformRef.current?.attach(object)
      } else {
        transformRef.current?.detach()
      }
      updateSelectedTransform()
      syncControlsEnabled()
    },
    [syncControlsEnabled, updateSelectedTransform],
  )

  const rebuildCablingOverlay = useCallback((plan: ElectricalPlan | null) => {
    const scene = sceneRef.current
    const shellRoot = shellRootRef.current
    if (!scene || !shellRoot) return

    if (cablingOverlayRef.current) {
      scene.remove(cablingOverlayRef.current)
      disposeCablingOverlay(cablingOverlayRef.current)
      cablingOverlayRef.current = null
    }

    const overlay = createCablingOverlay(shellRoot, plan)
    overlay.visible = cablingViewRef.current
    scene.add(overlay)
    cablingOverlayRef.current = overlay
    setShellCablingTransparency(shellRoot, cablingViewRef.current)
  }, [])

  useEffect(() => {
    electricalPlanRef.current = electricalPlan
    rebuildCablingOverlay(electricalPlan)
  }, [electricalPlan, rebuildCablingOverlay])

  const applySelectedTransform = useCallback(
    (kind: keyof TransformSnapshot, axis: AxisKey, rawValue: string) => {
      const object = selectedRef.current
      const value = Number(rawValue)
      if (!object || rawValue.trim() === '' || !Number.isFinite(value)) return

      if (kind === 'position') {
        object.position[axis] = value
      } else if (kind === 'rotation') {
        object.rotation[axis] = THREE.MathUtils.degToRad(value)
      } else {
        object.scale[axis] = Math.max(0.01, value)
      }

      object.updateMatrixWorld(true)
      transformRef.current?.getHelper().updateMatrixWorld(true)
      updateSelectedTransform()
    },
    [updateSelectedTransform],
  )

  const toggleCablingView = useCallback(() => {
    const next = !cablingView
    if (next) {
      modeRef.current = 'view'
      setMode('view')
      selectObject(null)
    }
    setCablingView(next)
  }, [cablingView, selectObject])

  useEffect(() => {
    cablingViewRef.current = cablingView
    if (cablingOverlayRef.current) {
      cablingOverlayRef.current.visible = cablingView
    }
    setShellCablingTransparency(shellRootRef.current, cablingView)

    return () => setShellCablingTransparency(shellRootRef.current, false)
  }, [cablingView])

  useEffect(() => {
    syncControlsEnabled()
  }, [mode, syncControlsEnabled])

  useEffect(() => {
    const onFs = () => setFullscreenActive(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', onFs)
    return () => document.removeEventListener('fullscreenchange', onFs)
  }, [])

  useEffect(() => {
    void fetchFurnitureCatalog().then(setCatalog)
  }, [])

  useEffect(() => {
    transformRef.current?.setMode(gizmoMode)
  }, [gizmoMode])

  const previewFile = hoverFile ?? placeFile
  const previewUrl = previewFile ? furnitureModelUrl(previewFile) : null
  const placeLabel = catalog.find((c) => c.file === placeFile)?.label

  const toggleFullscreen = useCallback(() => {
    const el = fullscreenRef.current
    if (!el) return
    if (document.fullscreenElement) void document.exitFullscreen()
    else void el.requestFullscreen().catch(() => {})
  }, [])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    setStatus('loading')
    setErrMsg('')

    const base = resourceBase(objUrl)
    const mtlName = resourceFile(mtlUrl)
    const objName = resourceFile(objUrl)

    const scene = new THREE.Scene()
    scene.background = new THREE.Color(0x0a0e14)
    sceneRef.current = scene

    const camera = new THREE.PerspectiveCamera(50, 1, 0.01, 5000)
    camera.up.set(0, 0, 1)
    cameraRef.current = camera

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.08
    rendererRef.current = renderer

    const hemi = new THREE.HemisphereLight(0xcfe8ff, 0x1a1a22, 0.55)
    scene.add(hemi)
    scene.add(new THREE.AmbientLight(0xffffff, 0.2))
    const dirLight = new THREE.DirectionalLight(0xffffff, 0.75)
    dirLight.position.set(18, 14, 24)
    scene.add(dirLight)
    const fillLight = new THREE.DirectionalLight(0xc4d8ff, 0.38)
    fillLight.position.set(-22, -16, -10)
    scene.add(fillLight)

    host.appendChild(renderer.domElement)

    const decor = new THREE.Group()
    decor.name = 'decor'
    scene.add(decor)
    decorRef.current = decor

    const transformControls = new TransformControls(camera, renderer.domElement)
    transformControls.setSpace('world')
    transformControls.setSize(0.72)
    transformControls.setMode(gizmoModeRef.current)
    transformControls.addEventListener('mouseDown', () => {
      isTransformDraggingRef.current = true
      syncControlsEnabled()
    })
    transformControls.addEventListener('mouseUp', () => {
      isTransformDraggingRef.current = false
      updateSelectedTransform()
      syncControlsEnabled()
    })
    transformControls.addEventListener('objectChange', updateSelectedTransform)
    const transformHelper = transformControls.getHelper()
    scene.add(transformHelper)
    transformRef.current = transformControls

    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true
    controls.dampingFactor = 0.06
    // Orbit: right-drag to rotate, middle = zoom, pan on right+modifier. Left = furniture / paint.
    // Werkzeug/Three typings omit “no op” for left; -1 = ignore (Orbit onMouseDown default case).
    controls.mouseButtons = { LEFT: -1 as never, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.ROTATE }
    controlsRef.current = controls

    const raycaster = new THREE.Raycaster()
    const pointerNdc = new THREE.Vector2()

    let root: THREE.Object3D | null = null
    let raf = 0
    let disposed = false

    const tick = () => {
      if (disposed) return
      raf = requestAnimationFrame(tick)
      controls.update()
      renderer.render(scene, camera)
    }

    const resize = () => {
      const w = Math.max(1, host.clientWidth)
      const h = Math.max(1, host.clientHeight)
      camera.aspect = w / h
      camera.updateProjectionMatrix()
      renderer.setSize(w, h)
    }
    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(host)

    const ndcFromClient = (clientX: number, clientY: number) => {
      const rect = renderer.domElement.getBoundingClientRect()
      pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1
      pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1
    }

    const tryAttachDecor = (ev: PointerEvent) => {
      if (decor.children.length === 0) return false
      const decorHits = raycaster.intersectObjects(decor.children, true)
      const dh = decorHits[0]
      if (!dh) return false
      let o: THREE.Object3D | null = dh.object
      while (o && o.parent !== decor) o = o.parent
      if (!o || o.parent !== decor) return false
      selectObject(o)
      ev.preventDefault()
      ev.stopPropagation()
      return true
    }

    const onPointerDown = (ev: PointerEvent) => {
      if (ev.button !== 0) return
      ndcFromClient(ev.clientX, ev.clientY)
      raycaster.setFromCamera(pointerNdc, camera)
      const shell = shellRef.current
      const m = modeRef.current

      if (cablingViewRef.current) return

      if (m === 'paint' && shell) {
        const hits = raycaster.intersectObject(shell, false)
        const hit = hits[0]
        if (hit && paintSingleTriangleVertexColor(shell, hit, paintColorRef.current)) {
          ev.preventDefault()
          ev.stopPropagation()
        }
        return
      }

      if (m === 'place' && tryAttachDecor(ev)) {
        modeRef.current = 'view'
        setModeRef.current('view')
        return
      }

      if (m === 'place' && placeFileRef.current && shell) {
        const rootPick = shellRootRef.current ?? shell
        const hits = raycaster.intersectObject(rootPick, true)
        const hit = hits[0]
        if (hit) {
          const file = placeFileRef.current
          const url = furnitureModelUrl(file)
          void loadFurnitureFromUrl(url).then((piece) => {
            if (disposed) {
              piece.traverse((ch) => {
                if (ch instanceof THREE.Mesh) {
                  ch.geometry?.dispose()
                  const m = ch.material
                  if (Array.isArray(m)) m.forEach((x) => x.dispose())
                  else m?.dispose()
                }
              })
              return
            }
            const label = catalogRef.current.find((item) => item.file === file)?.label
            piece.userData.furnitureFile = file
            if (label) piece.userData.furnitureLabel = label
            piece.position.copy(hit.point)
            decor.add(piece)
            selectObject(piece)
            modeRef.current = 'view'
            setModeRef.current('view')
          })
          ev.preventDefault()
          ev.stopPropagation()
        }
        return
      }

      if (m === 'view') {
        if (selectedRef.current && transformHelper.visible) {
          const gizmoHit = raycaster
            .intersectObject(transformHelper, true)
            .find((hit) => isVisibleThroughRoot(hit.object, transformHelper))
          if (gizmoHit || transformControls.dragging) return
        }
        if (tryAttachDecor(ev)) return
        const pickRoot = shellRootRef.current ?? shellRef.current
        if (pickRoot) {
          const shellHits = raycaster.intersectObject(pickRoot, true)
          if (shellHits.length > 0) {
            selectObject(null)
            return
          }
        }
        selectObject(null)
        return
      }
    }

    const onKeyDown = (e: KeyboardEvent) => {
      const t = e.target
      if (t instanceof HTMLElement) {
        if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable) return
      }
      if (e.key === 'Escape') {
        modeRef.current = 'view'
        setModeRef.current('view')
        selectObject(null)
        return
      }
      if (e.key === 'g' || e.key === 'G') {
        modeRef.current = 'view'
        setModeRef.current('view')
        setGizmoModeRef.current('translate')
        e.preventDefault()
      } else if (e.key === 'r' || e.key === 'R') {
        modeRef.current = 'view'
        setModeRef.current('view')
        setGizmoModeRef.current('rotate')
        e.preventDefault()
      } else if (e.key === 's' || e.key === 'S') {
        modeRef.current = 'view'
        setModeRef.current('view')
        setGizmoModeRef.current('scale')
        e.preventDefault()
      } else if (e.key === '1') {
        modeRef.current = 'view'
        setModeRef.current('view')
        setGizmoModeRef.current('translate')
        e.preventDefault()
      } else if (e.key === '2') {
        modeRef.current = 'view'
        setModeRef.current('view')
        setGizmoModeRef.current('rotate')
        e.preventDefault()
      } else if (e.key === '3') {
        modeRef.current = 'view'
        setModeRef.current('view')
        setGizmoModeRef.current('scale')
        e.preventDefault()
      }
    }

    renderer.domElement.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)

    const onDragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('application/x-furniture-file')) {
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
      }
    }

    const onDrop = (e: DragEvent) => {
      const file = e.dataTransfer?.getData('application/x-furniture-file')
      if (!file || !shellRef.current) return
      e.preventDefault()
      ndcFromClient(e.clientX, e.clientY)
      raycaster.setFromCamera(pointerNdc, camera)
      const pickRoot = shellRootRef.current ?? shellRef.current
      if (!pickRoot) return
      const hits = raycaster.intersectObject(pickRoot, true)
      const hit = hits[0]
      if (!hit) return
      const url = furnitureModelUrl(file)
      void loadFurnitureFromUrl(url).then((piece) => {
        if (disposed) {
          piece.traverse((ch) => {
            if (ch instanceof THREE.Mesh) {
              ch.geometry?.dispose()
              const m = ch.material
              if (Array.isArray(m)) m.forEach((x) => x.dispose())
              else m?.dispose()
            }
          })
          return
        }
        const label = catalogRef.current.find((item) => item.file === file)?.label
        piece.userData.furnitureFile = file
        if (label) piece.userData.furnitureLabel = label
        piece.position.copy(hit.point)
        decor.add(piece)
        selectObject(piece)
        modeRef.current = 'view'
        setModeRef.current('view')
      })
    }

    renderer.domElement.addEventListener('dragover', onDragOver)
    renderer.domElement.addEventListener('drop', onDrop)

    const disposeObject = (object: THREE.Object3D) => {
      object.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          child.geometry?.dispose()
          const mat = child.material
          if (Array.isArray(mat)) mat.forEach((mm) => mm.dispose())
          else mat?.dispose()
        }
      })
    }

    const mtlLoader = new MTLLoader()
    mtlLoader.setPath(base)
    mtlLoader.load(
      mtlName,
      (materials) => {
        if (disposed) return
        materials.preload()
        const objLoader = new OBJLoader()
        objLoader.setMaterials(materials)
        objLoader.setPath(base)
        objLoader.load(
          objName,
          (object) => {
            if (disposed) return
            root = object
            object.rotation.set(0, 0, 0)
            scene.add(object)
            shellRootRef.current = object

            patchShellMaterials(object)
            rebuildCablingOverlay(electricalPlanRef.current)

            const shell = findShellMesh(object)
            shellRef.current = shell

            const box = new THREE.Box3().setFromObject(object)
            const sphere = new THREE.Sphere()
            box.getBoundingSphere(sphere)
            if (!Number.isFinite(sphere.radius) || sphere.radius < 1e-6) {
              camera.position.set(12, 14, 22)
              controls.target.set(0, 0, 0)
            } else {
              const dist = Math.max(sphere.radius * 2.35, 2)
              const offset = new THREE.Vector3(0.72, 0.62, 0.38).normalize().multiplyScalar(dist)
              camera.position.copy(sphere.center.clone().add(offset))
              controls.target.copy(sphere.center)
            }
            controls.update()
            resize()
            syncControlsEnabled()

            setStatus('ready')
            tick()
          },
          undefined,
          (err) => {
            if (!disposed) {
              setErrMsg(err instanceof Error ? err.message : 'Could not load OBJ')
              setStatus('error')
            }
          },
        )
      },
      undefined,
      (err) => {
        if (!disposed) {
          setErrMsg(err instanceof Error ? err.message : 'Could not load MTL')
          setStatus('error')
        }
      },
    )

    return () => {
      disposed = true
      cancelAnimationFrame(raf)
      ro.disconnect()
      selectObject(null)
      scene.remove(transformHelper)
      transformControls.removeEventListener('objectChange', updateSelectedTransform)
      transformControls.dispose()
      controls.dispose()
      controlsRef.current = null
      transformRef.current = null
      sceneRef.current = null
      cameraRef.current = null
      rendererRef.current = null
      shellRef.current = null
      setShellCablingTransparency(shellRootRef.current, false)
      shellRootRef.current = null
      decorRef.current = null
      selectedRef.current = null
      if (cablingOverlayRef.current) {
        scene.remove(cablingOverlayRef.current)
        disposeCablingOverlay(cablingOverlayRef.current)
        cablingOverlayRef.current = null
      }
      renderer.domElement.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
      renderer.domElement.removeEventListener('dragover', onDragOver)
      renderer.domElement.removeEventListener('drop', onDrop)
      if (root) {
        disposeObject(root)
        scene.remove(root)
      }
      while (decor.children.length > 0) {
        const ch = decor.children[0]
        disposeObject(ch)
        decor.remove(ch)
      }
      scene.remove(decor)
      renderer.dispose()
      if (renderer.domElement.parentNode === host) {
        host.removeChild(renderer.domElement)
      }
    }
  }, [objUrl, mtlUrl, rebuildCablingOverlay, selectObject, syncControlsEnabled, updateSelectedTransform])

  return (
    <div ref={fullscreenRef} className="viewer-with-tools">
      <aside className="viewer-tools" aria-label="Scene tools">
        <div className="viewer-tools-section">
          <h4 className="viewer-tools-title">Electrical cabling</h4>
          <button
            type="button"
            className={cablingView ? 'viewer-cabling-toggle viewer-cabling-toggle--on' : 'viewer-cabling-toggle'}
            aria-pressed={cablingView}
            onClick={toggleCablingView}
          >
            {cablingView ? 'Cabling view on' : 'Cabling view'}
          </button>
          <p className="viewer-tools-hint">
            {cablingView
              ? 'The shell is transparent while wall-routed circuits, outlets, switches, appliances, lights, and fans stay highlighted.'
              : 'Preview a wall-mask routed electrical suggestion for sockets, appliances, AC, lighting, and fans.'}
          </p>
          <p className="viewer-tools-hint">
            {electricalPlanStatus === 'ready'
              ? 'Using backend wall-mask plan.'
              : electricalPlanStatus === 'loading'
                ? 'Generating wall-aware plan...'
                : 'Using local fallback until the API plan is available.'}
          </p>
        </div>

        <div className="viewer-tools-section">
          <h4 className="viewer-tools-title">View &amp; furniture</h4>
          <p className="viewer-tools-hint">
            <strong>Right-drag</strong> on the canvas to move the camera. <strong>Left-click</strong> a placed item to select it, then
            use the gizmo. <strong>Left-click</strong> a wall or the room to deselect. <strong>Scroll</strong> to zoom. Shortcuts:{' '}
            <strong>G / 1</strong> position, <strong>R / 2</strong> rotate, <strong>S / 3</strong> scale.
          </p>
          <div className="viewer-mode-row">
            <button
              type="button"
              className={mode === 'view' ? 'vm-btn vm-btn--on' : 'vm-btn'}
              disabled={cablingView}
              onClick={() => setMode('view')}
            >
              View
            </button>
          </div>
          <p className="viewer-tools-hint">Gizmo (when a piece is selected):</p>
          <div className="viewer-gizmo-row">
            <button
              type="button"
              className={gizmoMode === 'translate' ? 'vm-btn vm-btn--on' : 'vm-btn'}
              disabled={cablingView}
              onClick={() => setGizmoMode('translate')}
            >
              Position
            </button>
            <button
              type="button"
              className={gizmoMode === 'rotate' ? 'vm-btn vm-btn--on' : 'vm-btn'}
              disabled={cablingView}
              onClick={() => setGizmoMode('rotate')}
            >
              Rotate
            </button>
            <button
              type="button"
              className={gizmoMode === 'scale' ? 'vm-btn vm-btn--on' : 'vm-btn'}
              disabled={cablingView}
              onClick={() => setGizmoMode('scale')}
            >
              Scale
            </button>
          </div>
          {selectedTransform ? (
            <div className="viewer-transform-panel">
              <div className="viewer-transform-head">
                <span>Selected</span>
                <strong>{selectedLabel}</strong>
              </div>
              {TRANSFORM_CONTROL_ROWS.map((row) => (
                <div className="viewer-transform-group" key={row.kind}>
                  <span className="viewer-transform-label">{row.label}</span>
                  <div className="viewer-axis-grid">
                    {TRANSFORM_AXES.map((axis) => (
                      <label className="viewer-axis-field" key={`${row.kind}-${axis}`}>
                        <span>{axis.toUpperCase()}</span>
                        <input
                          type="number"
                          value={selectedTransform[row.kind][axis]}
                          step={row.step}
                          min={row.kind === 'scale' ? 0.01 : undefined}
                          onChange={(e) => applySelectedTransform(row.kind, axis, e.target.value)}
                        />
                      </label>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="viewer-tools-hint">No furniture selected.</p>
          )}
        </div>

        <div className="viewer-tools-section">
          <h4 className="viewer-tools-title">Paint walls &amp; surfaces</h4>
          <p className="viewer-tools-hint">
            Choose <strong>Paint</strong>, pick a color, then click a <strong>single face</strong> — only that clicked side of the
            wall is tinted (vertex paint). Switch to <strong>View</strong> to move the camera again.
          </p>
          <button
            type="button"
            className={mode === 'paint' ? 'vm-btn vm-btn--on vm-btn--block' : 'vm-btn vm-btn--block'}
            disabled={cablingView}
            onClick={() => setMode('paint')}
          >
            Paint mode
          </button>
          <div className="viewer-swatch-row">
            {PAINT_SWATCHES.map((c) => (
              <button
                key={c}
                type="button"
                className={`viewer-swatch ${paintColor === c ? 'viewer-swatch--on' : ''}`}
                style={{ background: c }}
                title={c}
                disabled={cablingView}
                onClick={() => setPaintColor(c)}
                aria-label={`Color ${c}`}
              />
            ))}
          </div>
          <label className="viewer-custom-color">
            <span>Custom</span>
            <input
              type="color"
              value={paintColor}
              disabled={cablingView}
              onChange={(e) => setPaintColor(e.target.value)}
            />
          </label>
        </div>

        <div className="viewer-tools-section">
          <h4 className="viewer-tools-title">Furnish</h4>
          <p className="viewer-tools-hint">
            Drag an item onto the model, or pick one and choose <strong>Place</strong>, then click the floor or a wall inside the shell.
            The list is built from every <code>.glb</code> in <code>3d-models/furniture/</code>. Hover a row to preview.
          </p>
          <FurniturePreview modelUrl={previewUrl} />
          <button
            type="button"
            className={mode === 'place' ? 'vm-btn vm-btn--on vm-btn--block' : 'vm-btn vm-btn--block'}
            disabled={cablingView}
            onClick={() => setMode('place')}
          >
            Place mode {placeLabel ? `(${placeLabel})` : placeFile ? `(${placeFile})` : ''}
          </button>
          {catalog.length === 0 ? (
            <p className="viewer-tools-hint">No .glb files in <code>3d-models/furniture/</code>. Add models and refresh the page.</p>
          ) : (
            <ul className="viewer-catalog">
              {catalog.map((item) => (
                <li key={item.file}>
                  <button
                    type="button"
                    disabled={cablingView}
                    draggable={!cablingView}
                    className={`viewer-catalog-item ${placeFile === item.file ? 'viewer-catalog-item--on' : ''}`}
                    onClick={() => {
                      setPlaceFile(item.file)
                      setMode('place')
                    }}
                    onMouseEnter={() => setHoverFile(item.file)}
                    onMouseLeave={() => setHoverFile(null)}
                    onDragStart={(e) => {
                      e.dataTransfer.setData('application/x-furniture-file', item.file)
                      e.dataTransfer.effectAllowed = 'copy'
                    }}
                  >
                    {item.label}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </aside>

      <div className="viewer-3d-wrap viewer-3d-wrap--grow">
        <div className="viewer-3d-head">
          <h3 className="side-title">3D preview</h3>
          <div className="viewer-3d-head-actions">
            <span className="viewer-3d-hint">Right-drag orbit · left-click room &amp; furniture · scroll zoom</span>
            <button
              type="button"
              className={cablingView ? 'viewer-cabling-toggle viewer-cabling-toggle--on' : 'viewer-cabling-toggle'}
              aria-pressed={cablingView}
              onClick={toggleCablingView}
            >
              {cablingView ? 'Exit cabling' : 'Cabling view'}
            </button>
            <button type="button" className="viewer-fs-btn" onClick={() => void toggleFullscreen()}>
              {fullscreenActive ? 'Exit fullscreen' : 'Fullscreen'}
            </button>
          </div>
        </div>
        <div className="viewer-3d-stage">
          <div ref={hostRef} className="viewer-3d-host" role="presentation" />
          {status === 'loading' && (
            <div className="viewer-3d-overlay" aria-busy="true">
              Loading OBJ + MTL…
            </div>
          )}
          {status === 'error' && <div className="viewer-3d-overlay viewer-3d-overlay--err">{errMsg}</div>}
        </div>
      </div>
    </div>
  )
}
