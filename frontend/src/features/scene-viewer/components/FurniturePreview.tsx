import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import { loadFurnitureFromUrl } from '../three/furnitureLoader'

type Props = {
  /** Full URL to a .glb (e.g. /api/furniture-model/chair.glb) */
  modelUrl: string | null
  className?: string
}

/** Small rotating GL preview for the furnish catalog. */
export function FurniturePreview({ modelUrl, className }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const wrap = wrapRef.current
    const canvas = canvasRef.current
    if (!wrap || !canvas || !modelUrl) return

    let cancelled = false
    const scene = new THREE.Scene()
    const renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'low-power',
    })
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))

    const camera = new THREE.PerspectiveCamera(42, 1, 0.05, 80)
    camera.up.set(0, 0, 1)

    scene.add(new THREE.AmbientLight(0xffffff, 0.55))
    const key = new THREE.DirectionalLight(0xffffff, 0.85)
    key.position.set(4, 5, 7)
    scene.add(key)
    const fill = new THREE.DirectionalLight(0xb8c8e8, 0.35)
    fill.position.set(-5, -3, -2)
    scene.add(fill)

    let group: THREE.Group | null = null
    let raf = 0

    const fit = () => {
      if (!group) return
      const w = Math.max(1, wrap.clientWidth)
      const h = Math.max(1, wrap.clientHeight)
      camera.aspect = w / h
      camera.updateProjectionMatrix()
      renderer.setSize(w, h, false)

      const box = new THREE.Box3().setFromObject(group)
      const sphere = new THREE.Sphere()
      box.getBoundingSphere(sphere)
      const dist = Math.max(sphere.radius * 2.4, 0.35)
      const off = new THREE.Vector3(0.65, 0.55, 0.42).normalize().multiplyScalar(dist)
      camera.position.copy(sphere.center.clone().add(off))
      camera.lookAt(sphere.center)
    }

    const tick = () => {
      raf = requestAnimationFrame(tick)
      if (group) group.rotation.z += 0.006
      renderer.render(scene, camera)
    }

    const ro = new ResizeObserver(() => {
      if (group) fit()
    })
    ro.observe(wrap)

    void loadFurnitureFromUrl(modelUrl).then((g) => {
      if (cancelled) {
        g.traverse((ch) => {
          if (ch instanceof THREE.Mesh) {
            ch.geometry?.dispose()
            const m = ch.material
            if (Array.isArray(m)) m.forEach((x) => x.dispose())
            else m?.dispose()
          }
        })
        return
      }
      group = g
      scene.add(group)
      fit()
      tick()
    })

    return () => {
      cancelled = true
      cancelAnimationFrame(raf)
      ro.disconnect()
      if (group) {
        scene.remove(group)
        group.traverse((ch) => {
          if (ch instanceof THREE.Mesh) {
            ch.geometry?.dispose()
            const m = ch.material
            if (Array.isArray(m)) m.forEach((x) => x.dispose())
            else m?.dispose()
          }
        })
      }
      renderer.dispose()
    }
  }, [modelUrl])

  return (
    <div ref={wrapRef} className={className ?? 'furniture-preview-wrap'}>
      {!modelUrl ? (
        <div className="furniture-preview-empty">Hover or select an item</div>
      ) : (
        <canvas ref={canvasRef} className="furniture-preview-canvas" />
      )}
    </div>
  )
}
