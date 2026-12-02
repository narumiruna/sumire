import type { ThreeSceneSpec } from "@narumitw/sumire-contracts/three-scenes"
import {
  BoxGeometry,
  BufferGeometry,
  CapsuleGeometry,
  CircleGeometry,
  ConeGeometry,
  CylinderGeometry,
  DodecahedronGeometry,
  DoubleSide,
  ExtrudeGeometry,
  Float32BufferAttribute,
  FrontSide,
  Group,
  IcosahedronGeometry,
  type Material,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  MeshToonMaterial,
  OctahedronGeometry,
  PlaneGeometry,
  RingGeometry,
  Shape,
  SphereGeometry,
  TetrahedronGeometry,
  TorusGeometry,
  TorusKnotGeometry,
} from "three"

type SceneObject = ThreeSceneSpec["objects"][number]

/** Fixed tessellation, no dynamic constructors, scripts, URLs, or asset loaders. */
export function createSceneGeometry(shape: Exclude<SceneObject["shape"], "mesh">): BufferGeometry {
  let geometry: BufferGeometry
  switch (shape) {
    case "box":
      geometry = new BoxGeometry(1, 1, 1)
      break
    case "sphere":
      geometry = new SphereGeometry(0.5, 32, 16)
      break
    case "cylinder":
      geometry = new CylinderGeometry(0.5, 0.5, 1, 32)
      break
    case "cone":
      geometry = new ConeGeometry(0.5, 1, 32)
      break
    case "capsule":
      geometry = new CapsuleGeometry(0.25, 0.5, 8, 16)
      break
    case "plane":
      geometry = new PlaneGeometry(1, 1)
      break
    case "circle":
      geometry = new CircleGeometry(0.5, 32)
      break
    case "ring":
      geometry = new RingGeometry(0.25, 0.5, 32)
      break
    case "torus":
      geometry = new TorusGeometry(0.35, 0.15, 12, 48)
      break
    case "torusKnot":
      geometry = new TorusKnotGeometry(0.3, 0.1, 64, 8)
      break
    case "tetrahedron":
      geometry = new TetrahedronGeometry(0.5)
      break
    case "octahedron":
      geometry = new OctahedronGeometry(0.5)
      break
    case "icosahedron":
      geometry = new IcosahedronGeometry(0.5)
      break
    case "dodecahedron":
      geometry = new DodecahedronGeometry(0.5)
      break
    case "roof": {
      const roof = new Shape()
      roof.moveTo(-0.5, -0.5)
      roof.lineTo(0, 0.5)
      roof.lineTo(0.5, -0.5)
      roof.closePath()
      geometry = new ExtrudeGeometry(roof, { depth: 1, bevelEnabled: false }).translate(0, 0, -0.5)
      break
    }
  }
  // All built-ins use a unit bounding box; size remains [width,height,depth].
  // Plane/circle/ring lie in XY and retain their zero-depth geometry.
  geometry.computeBoundingBox()
  const bounds = geometry.boundingBox
  if (bounds) {
    const x = bounds.max.x - bounds.min.x
    const y = bounds.max.y - bounds.min.y
    const z = bounds.max.z - bounds.min.z
    geometry.translate(
      -(bounds.min.x + bounds.max.x) / 2,
      -(bounds.min.y + bounds.max.y) / 2,
      -(bounds.min.z + bounds.max.z) / 2,
    )
    geometry.scale(x ? 1 / x : 1, y ? 1 / y : 1, z ? 1 / z : 1)
  }
  return geometry
}

export function createSceneMaterial(object: SceneObject): Material {
  const input = object.material
  const options = {
    color: object.color,
    opacity: input?.opacity ?? 1,
    transparent: (input?.opacity ?? 1) < 1,
    wireframe: input?.wireframe ?? false,
    side: input?.doubleSided ? DoubleSide : FrontSide,
    vertexColors: Boolean(object.geometry?.colors),
  }
  const lit = { ...options, emissive: input?.emissive ?? "#000000" }
  const shaded = { ...lit, flatShading: input?.flatShading ?? false }
  const pbr = { ...shaded, roughness: input?.roughness ?? 0.8, metalness: input?.metalness ?? 0 }
  switch (input?.model) {
    case "basic":
      return new MeshBasicMaterial(options)
    case "standard":
      return new MeshStandardMaterial(pbr)
    case "physical":
      return new MeshPhysicalMaterial({ ...pbr, clearcoat: input?.clearcoat ?? 0 })
    case "toon":
      return new MeshToonMaterial(lit)
    default:
      return new MeshLambertMaterial(shaded)
  }
}

export function buildSceneObjects(data: ThreeSceneSpec) {
  const content = new Group()
  const shared = new Map<string, BufferGeometry>()
  const geometries = new Set<BufferGeometry>()
  const materials = new Set<Material>()
  const moving: Array<{ mesh: Mesh; axis: "x" | "y" | "z"; speed: number; initial: number }> = []
  for (const object of data.objects) {
    let geometry: BufferGeometry
    if (object.shape === "mesh" && object.geometry) {
      geometry = new BufferGeometry()
      geometry.setAttribute("position", new Float32BufferAttribute(object.geometry.positions, 3))
      if (object.geometry.indices) geometry.setIndex(object.geometry.indices)
      if (object.geometry.colors)
        geometry.setAttribute("color", new Float32BufferAttribute(object.geometry.colors, 3))
      geometry.computeVertexNormals()
    } else if (object.shape !== "mesh") {
      geometry = shared.get(object.shape) ?? createSceneGeometry(object.shape)
      shared.set(object.shape, geometry)
    } else {
      throw new Error("A mesh requires validated vertex data")
    }
    geometries.add(geometry)
    const material = createSceneMaterial(object)
    materials.add(material)
    const mesh = new Mesh(geometry, material)
    mesh.position.set(...object.position)
    mesh.scale.set(...object.size)
    if (object.rotation) mesh.rotation.set(...object.rotation)
    mesh.castShadow = material.opacity > 0
    mesh.receiveShadow = true
    content.add(mesh)
    if (object.spin && object.spin.speed !== 0)
      moving.push({ mesh, ...object.spin, initial: mesh.rotation[object.spin.axis] })
  }
  return {
    content,
    animated: moving.length > 0,
    update(seconds: number) {
      for (const item of moving)
        item.mesh.rotation[item.axis] = item.initial + ((seconds * item.speed) % (2 * Math.PI))
    },
    dispose() {
      content.clear()
      for (const geometry of geometries) geometry.dispose()
      for (const material of materials) material.dispose()
      geometries.clear()
      materials.clear()
      shared.clear()
      moving.length = 0
    },
  }
}
