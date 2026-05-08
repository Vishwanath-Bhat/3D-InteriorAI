import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'

const loader = new GLTFLoader()

/**
 * After load, the model is scaled so its largest bounding-box axis equals this (world units).
 * Increase for bigger furniture in the scene; decrease for smaller.
 */
export const FURNITURE_TARGET_MAX_EXTENT = 4.0

/**
 * Load a GLB/GLTF URL, clone the scene, align typical Y-up assets to our Z-up floor (XY plane),
 * scale to a sensible size, and put the bottom of the bounding box on z = 0.
 */
export async function loadFurnitureFromUrl(url: string): Promise<THREE.Group> {
  const gltf = await loader.loadAsync(url)
  const root = gltf.scene.clone(true)
  root.name = 'furniture_glb'

  root.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.castShadow = o.receiveShadow = true
      o.frustumCulled = true
    }
  })

  // Most glTF assets are Y-up; our blueprint shell uses Z-up (floor in XY).
  root.rotation.x = Math.PI / 2

  root.updateMatrixWorld(true)
  const box = new THREE.Box3().setFromObject(root)
  const size = box.getSize(new THREE.Vector3())
  const max = Math.max(size.x, size.y, size.z, 1e-6)
  root.scale.multiplyScalar(FURNITURE_TARGET_MAX_EXTENT / max)

  root.updateMatrixWorld(true)
  box.setFromObject(root)
  const center = box.getCenter(new THREE.Vector3())
  root.position.sub(new THREE.Vector3(center.x, center.y, box.min.z))

  root.userData.furnitureSourceUrl = url
  return root
}
