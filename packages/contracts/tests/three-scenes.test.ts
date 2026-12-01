import { expect, it } from "vitest"
import {
  THREE_SCENE_MAX_OBJECTS,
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

it("rejects too many UTF-8 bytes even when individual fields meet their limits", () => {
  const digits = [1.2345678901234567, 2.345678901234567, 3.456789012345678]
  const value = {
    ...spec,
    description: "屋".repeat(4000),
    objects: Array(THREE_SCENE_MAX_OBJECTS).fill({
      ...box,
      position: digits,
      size: digits,
      rotation: digits,
    }),
  }
  const result = threeSceneSpecSchema.safeParse(value)
  expect(result.error?.issues).toMatchObject([{ message: "Scene exceeds the byte limit" }])
})
