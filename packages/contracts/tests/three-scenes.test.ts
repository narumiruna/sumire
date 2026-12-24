import { expect, it } from "vitest"
import {
  THREE_SCENE_MAX_BYTES,
  THREE_SCENE_MAX_OBJECTS,
  threeScenePatchSchema,
  threeSceneShapes,
  threeSceneSpecSchema,
  threeSceneUrl,
} from "../src/three-scenes.js"

const box = { shape: "box", position: [0, 1, 0], size: [4, 2, 3], color: "#ffbb99" }
const spec = {
  title: "Small house",
  description: "House with four primitive shapes",
  camera: { position: [8, 5, 7], target: [0, 1.5, 0] },
  background: "#d0e0ff",
  objects: [
    box,
    { ...box, shape: "roof", position: [0, 2.5, 0], rotation: [0, Math.PI, 0] },
    { ...box, shape: "sphere" },
    { ...box, shape: "cylinder" },
  ],
  light: { ambient: 1, directional: 2, position: [3, 6, 4] },
}

it("validates a house with all supported primitives and preserves text as data", () => {
  const value = { ...spec, description: "<script> is text, not markup" }
  expect(threeSceneSpecSchema.parse(value)).toEqual(value)
  expect(threeSceneUrl("https://sumire.example.test", "a".repeat(32))).toBe(
    `https://sumire.example.test/three/${"a".repeat(32)}`,
  )
  expect(() => threeSceneUrl("https://sumire.example.test", "../other")).toThrow()
})

it.each([
  ["unknown top-level field", { ...spec, script: "alert(1)" }],
  ["unknown nested field", { ...spec, objects: [{ ...box, assetUrl: "https://example.test" }] }],
  ["unknown camera field", { ...spec, camera: { ...spec.camera, roll: 1 } }],
  ["unknown light field", { ...spec, light: { ...spec.light, shader: "code" } }],
  ["unknown shape", { ...spec, objects: [{ ...box, shape: "imported_model" }] }],
  ["non-finite position", { ...spec, objects: [{ ...box, position: [Infinity, 0, 0] }] }],
  ["extra axis", { ...spec, objects: [{ ...box, size: [1, 2, 3, 4] }] }],
  ["negative size", { ...spec, objects: [{ ...box, size: [-1, 1, 1] }] }],
  ["extreme rotation", { ...spec, objects: [{ ...box, rotation: [100, 0, 0] }] }],
  ["wrong color syntax", { ...spec, background: "rgb(0,0,0)" }],
  ["camera matches its target", { ...spec, camera: { position: [0, 0, 0], target: [0, 0, 0] } }],
  ["excess lighting", { ...spec, light: { ...spec.light, ambient: 200 } }],
  ["excess objects", { ...spec, objects: Array(THREE_SCENE_MAX_OBJECTS + 1).fill(box) }],
])("rejects %s", (_name, value) => {
  expect(threeSceneSpecSchema.safeParse(value).success).toBe(false)
})

it("accepts 2048 objects and more than 68 KiB", () => {
  const value = { ...spec, objects: Array(2048).fill(box) }
  expect(Buffer.byteLength(JSON.stringify(value))).toBeGreaterThan(68 * 1024)
  expect(threeSceneSpecSchema.parse(value).objects).toHaveLength(2048)
})

it("rejects more than 2 MiB of UTF-8 even within object and mesh budgets", () => {
  const precise = 1.2345678901234567e-100
  const item = {
    ...box,
    position: Array(3).fill(-precise),
    size: Array(3).fill(1.2345678901234567),
    rotation: Array(3).fill(-precise),
    material: { model: "physical", roughness: precise, metalness: precise, opacity: precise },
    spin: { axis: "y", speed: precise },
  }
  const mesh = {
    ...item,
    shape: "mesh",
    geometry: {
      positions: Array(2048 * 3).fill(-precise),
      colors: Array(2048 * 3).fill(precise),
      indices: Array(4096 * 3).fill(2047),
    },
  }
  const value = {
    ...spec,
    description: "屋".repeat(4000),
    objects: [...Array(4).fill(mesh), ...Array(1370).fill(item)],
  }
  expect(THREE_SCENE_MAX_BYTES).toBe(2 * 1024 * 1024)
  expect(JSON.stringify(value).length).toBeLessThan(THREE_SCENE_MAX_BYTES)
  expect(Buffer.byteLength(JSON.stringify(value))).toBeGreaterThan(THREE_SCENE_MAX_BYTES)
  const result = threeSceneSpecSchema.safeParse(value)
  expect(result.error?.issues).toMatchObject([{ message: "Scene exceeds the byte limit" }])
})

it("accepts sparse object and scene changes, removals, resets and complete additions", () => {
  const patch = {
    title: "New roof",
    light: null,
    editObjects: [{ index: 1, set: { color: "#aabbcc", spin: null } }],
    removeObjects: [0],
    addObjects: [box],
  }
  expect(threeScenePatchSchema.parse(patch)).toEqual(patch)
})

it.each([
  {},
  { objects: [box] },
  { script: "code" },
  { camera: { position: [1, 2, 3] } },
  { title: null },
  { addObjects: [] },
  { addObjects: [{ color: "#aabbcc" }] },
  { removeObjects: [-1] },
  { removeObjects: [1.5] },
  { removeObjects: [THREE_SCENE_MAX_OBJECTS] },
  { removeObjects: [1, 1] },
  { editObjects: [{ index: 0, set: {} }] },
  { editObjects: [{ index: 0, set: { size: null } }] },
  { editObjects: [{ index: 0, set: { material: { url: "https://example.test" } } }] },
  { editObjects: [{ index: 0, set: { material: { shader: "code" } } }] },
  { editObjects: [{ index: 0, set: JSON.parse('{"__proto__":{"x":1}}') }] },
  { editObjects: [{ index: 0, set: { constructor: { prototype: { x: 1 } } } }] },
  { editObjects: Array(2).fill({ index: 1, set: { spin: null } }) },
  { editObjects: [{ index: 1, set: { spin: null } }], removeObjects: [1] },
])("rejects empty, ambiguous or unsafe scene patch %#", (patch) => {
  expect(threeScenePatchSchema.safeParse(patch).success).toBe(false)
})

const triangle = { positions: [-0.5, -0.5, 0, 0.5, -0.5, 0, 0, 0.5, 0], indices: [0, 1, 2] }
it.each(threeSceneShapes)("accepts bounded %s geometry", (shape) => {
  const item = { ...box, shape, ...(shape === "mesh" ? { geometry: triangle } : {}) }
  expect(threeSceneSpecSchema.parse({ ...spec, objects: [item] }).objects).toEqual([item])
})
it("roundtrips PBR, custom vertex colors, motion, lights, fog and shadows", () => {
  const value = {
    ...spec,
    shadows: true,
    fog: { color: "#eeeeee", near: 10, far: 100 },
    lights: [
      {
        type: "spot",
        position: [2, 3, 4],
        target: [0, 0, 0],
        intensity: 3,
        color: "#ffffff",
        angle: 0.5,
      },
    ],
    objects: [
      {
        ...box,
        shape: "mesh",
        geometry: { ...triangle, colors: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
        material: {
          model: "physical",
          roughness: 0.4,
          metalness: 0.7,
          opacity: 0.8,
          clearcoat: 1,
          doubleSided: true,
        },
        spin: { axis: "y", speed: 0.4 },
      },
    ],
  }
  expect(threeSceneSpecSchema.parse(value)).toEqual(value)
})
it.each([
  ["missing vertices", { ...box, shape: "mesh" }],
  ["vertices on a primitive", { ...box, geometry: triangle }],
  [
    "incomplete vertex",
    { ...box, shape: "mesh", geometry: { positions: [...triangle.positions, 0] } },
  ],
  [
    "incomplete triangle",
    { ...box, shape: "mesh", geometry: { ...triangle, indices: [0, 1, 2, 0] } },
  ],
  [
    "incomplete unindexed triangle",
    { ...box, shape: "mesh", geometry: { positions: [...triangle.positions, 0, 0, 0] } },
  ],
  ["index overflow", { ...box, shape: "mesh", geometry: { ...triangle, indices: [0, 1, 3] } }],
  ["negative index", { ...box, shape: "mesh", geometry: { ...triangle, indices: [-1, 1, 2] } }],
  [
    "out of bounds vertex",
    {
      ...box,
      shape: "mesh",
      geometry: { ...triangle, positions: [2, 0, 0, ...triangle.positions.slice(3)] },
    },
  ],
  [
    "nonfinite vertex",
    {
      ...box,
      shape: "mesh",
      geometry: { ...triangle, positions: [NaN, 0, 0, ...triangle.positions.slice(3)] },
    },
  ],
  [
    "mismatched colors",
    { ...box, shape: "mesh", geometry: { ...triangle, colors: Array(12).fill(1) } },
  ],
  ["asset URL", { ...box, material: { url: "https://example.test/private" } }],
  ["shader source", { ...box, material: { fragmentShader: "code" } }],
  ["material overflow", { ...box, material: { roughness: 2 } }],
  ["motion overflow", { ...box, spin: { axis: "y", speed: 100 } }],
])("rejects unsafe or malformed extended objects: %s", (_name, object) => {
  expect(threeSceneSpecSchema.safeParse({ ...spec, objects: [object] }).success).toBe(false)
})
it("bounds aggregate geometry, even with compact zero-valued vertices", () => {
  const mesh = { ...box, shape: "mesh", geometry: { positions: Array(2046 * 3).fill(0) } }
  const result = threeSceneSpecSchema.safeParse({ ...spec, objects: Array(5).fill(mesh) })
  expect(result.error?.issues.some((issue) => issue.message.includes("mesh budget"))).toBe(true)
})
it("accepts exactly 4096 triangles per mesh and rejects individual and aggregate overflow", () => {
  const mesh = (count: number) => ({
    ...box,
    shape: "mesh",
    geometry: { ...triangle, indices: Array.from({ length: count * 3 }, (_, i) => i % 3) },
  })
  expect(threeSceneSpecSchema.safeParse({ ...spec, objects: [mesh(4096)] }).success).toBe(true)
  expect(threeSceneSpecSchema.safeParse({ ...spec, objects: [mesh(4097)] }).success).toBe(false)
  const result = threeSceneSpecSchema.safeParse({ ...spec, objects: Array(5).fill(mesh(4096)) })
  expect(result.error?.issues).toContainEqual(
    expect.objectContaining({ message: "Scene exceeds the custom mesh budget" }),
  )
})
it("bounds additional lights and rejects inverted fog", () => {
  const light = { type: "point", position: [1, 2, 3], intensity: 1, color: "#ffffff" }
  expect(threeSceneSpecSchema.safeParse({ ...spec, lights: Array(9).fill(light) }).success).toBe(
    false,
  )
  expect(
    threeSceneSpecSchema.safeParse({ ...spec, fog: { color: "#ffffff", near: 20, far: 10 } })
      .success,
  ).toBe(false)
})
