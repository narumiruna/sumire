import { threeSceneShapes, threeSceneSpecSchema } from "@narumitw/sumire-contracts/three-scenes"
import {
  Box3,
  type Mesh,
  MeshLambertMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  MeshToonMaterial,
  Vector3,
} from "three"
import { describe, expect, it, vi } from "vitest"
import { buildSceneObjects, createSceneGeometry } from "./three-scene-objects.js"

const item = { shape: "box", position: [0, 0, 0], size: [1, 1, 1], color: "#abcdef" }
const scene = {
  title: "Geometry",
  description: "",
  background: "#ffffff",
  camera: { position: [3, 4, 5], target: [0, 0, 0] },
  objects: [item],
}
const parse = (objects: unknown[]) => threeSceneSpecSchema.parse({ ...scene, objects })

describe("declarative three scene objects", () => {
  it.each(threeSceneShapes.filter((shape) => shape !== "mesh"))(
    "builds a centered unit %s without external assets",
    (shape) => {
      const geometry = createSceneGeometry(shape)
      geometry.computeBoundingBox()
      const box = geometry.boundingBox ?? new Box3()
      expect(box.getCenter(new Vector3()).length()).toBeLessThan(0.00001)
      const size = box.getSize(new Vector3())
      expect(size.x).toBeCloseTo(1)
      expect(size.y).toBeCloseTo(1)
      expect(size.z).toBeCloseTo(["plane", "circle", "ring"].includes(shape) ? 0 : 1)
      expect(geometry.getAttribute("position").count).toBeLessThan(3000)
      geometry.dispose()
    },
  )
  it("keeps the roof ridge parallel to Z", () => {
    const roof = createSceneGeometry("roof")
    const position = roof.getAttribute("position")
    const ridge = Array.from({ length: position.count }, (_, i) => i).filter(
      (i) => position.getY(i) === 0.5,
    )
    expect(new Set(ridge.map((i) => position.getX(i)))).toEqual(new Set([0]))
    expect(new Set(ridge.map((i) => position.getZ(i)))).toEqual(new Set([-0.5, 0.5]))
    roof.dispose()
  })
  it("does not pass unsupported shading options to toon materials or cast invisible shadows", () => {
    using warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const result = buildSceneObjects(
      parse([{ ...item, material: { model: "toon", flatShading: true, opacity: 0 } }]),
    )
    const [mesh] = result.content.children as Mesh[]
    expect(mesh?.material).toBeInstanceOf(MeshToonMaterial)
    expect(mesh?.castShadow).toBe(false)
    expect(warn).not.toHaveBeenCalled()
    result.dispose()
  })
  it("preserves legacy Lambert defaults and reuses built-in geometry", () => {
    const result = buildSceneObjects(parse([item, item]))
    const [a, b] = result.content.children as Mesh[]
    expect(a?.geometry).toBe(b?.geometry)
    expect(a?.material).toBeInstanceOf(MeshLambertMaterial)
    expect(result.animated).toBe(false)
    if (!a) throw new Error("Expected a scene mesh")
    const dispose = vi.spyOn(a.geometry, "dispose")
    result.dispose()
    result.dispose()
    expect(dispose).toHaveBeenCalledTimes(1)
  })
  it("builds indexed colored meshes with computed normals and physical materials", () => {
    const object = {
      ...item,
      shape: "mesh",
      geometry: {
        positions: [-0.5, -0.5, 0, 0.5, -0.5, 0, 0, 0.5, 0],
        indices: [0, 1, 2],
        colors: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      },
      material: {
        model: "physical",
        roughness: 0.2,
        metalness: 0.6,
        opacity: 0.5,
        clearcoat: 0.8,
        doubleSided: true,
      },
    }
    const result = buildSceneObjects(parse([object]))
    const mesh = result.content.children[0] as Mesh
    expect(mesh.material).toBeInstanceOf(MeshPhysicalMaterial)
    const material = mesh.material as MeshPhysicalMaterial
    expect(material.roughness).toBe(0.2)
    expect(material.metalness).toBe(0.6)
    expect(material.transparent).toBe(true)
    expect(material.vertexColors).toBe(true)
    expect(mesh.geometry.getIndex()?.count).toBe(3)
    expect(mesh.geometry.getAttribute("normal").getZ(0)).toBeCloseTo(1)
    result.dispose()
  })
  it("applies PBR properties and deterministic bounded motion from the original pose", () => {
    const result = buildSceneObjects(
      parse([
        {
          ...item,
          rotation: [0, 0.5, 0],
          material: { model: "standard" },
          spin: { axis: "y", speed: 1 },
        },
      ]),
    )
    const mesh = result.content.children[0] as Mesh
    expect(mesh.material).toBeInstanceOf(MeshStandardMaterial)
    expect(result.animated).toBe(true)
    result.update(2)
    expect(mesh.rotation.y).toBeCloseTo(2.5)
    result.update(2)
    expect(mesh.rotation.y).toBeCloseTo(2.5)
    result.update(100000)
    expect(Math.abs(mesh.rotation.y)).toBeLessThan(7)
    result.dispose()
  })
})
