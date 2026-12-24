import { z } from "zod"

export const THREE_SCENE_MAX_OBJECTS = 2048
export const THREE_SCENE_MAX_BYTES = 2 * 1024 * 1024

export const threeSceneIdSchema = z
  .string()
  .length(32)
  .regex(/^[0-9a-f]+$/)
export const threeSceneStatusSchema = z.enum(["published", "unpublished"])
const title = z.string().max(120).trim().min(1)
const color = z
  .string()
  .length(7)
  .regex(/^#[0-9a-fA-F]{6}$/)
const position = z.number().min(-1000).max(1000)
const size = z.number().min(0.01).max(100)
const rotation = z
  .number()
  .min(-2 * Math.PI)
  .max(2 * Math.PI)
const intensity = z.number().min(0).max(8)
const point = z.tuple([position, position, position])

export const threeSceneShapes = [
  "box",
  "sphere",
  "cylinder",
  "roof",
  "cone",
  "capsule",
  "plane",
  "circle",
  "ring",
  "torus",
  "torusKnot",
  "tetrahedron",
  "octahedron",
  "icosahedron",
  "dodecahedron",
  "mesh",
] as const
export const THREE_SCENE_MAX_MESH_VERTICES = 2048
export const THREE_SCENE_MAX_TOTAL_MESH_VERTICES = 8192
export const THREE_SCENE_MAX_TOTAL_MESH_TRIANGLES = 16384
const unit = z.number().min(0).max(1)
const geometry = z.strictObject({
  positions: z
    .array(z.number().min(-0.5).max(0.5))
    .min(9)
    .max(THREE_SCENE_MAX_MESH_VERTICES * 3),
  indices: z
    .array(
      z
        .int()
        .min(0)
        .max(THREE_SCENE_MAX_MESH_VERTICES - 1),
    )
    .min(3)
    .max(12288)
    .optional(),
  colors: z
    .array(unit)
    .min(9)
    .max(THREE_SCENE_MAX_MESH_VERTICES * 3)
    .optional(),
})
const material = z.strictObject({
  model: z.enum(["lambert", "standard", "physical", "basic", "toon"]).optional(),
  roughness: unit.optional(),
  metalness: unit.optional(),
  opacity: unit.optional(),
  emissive: color.optional(),
  clearcoat: unit.optional(),
  flatShading: z.boolean().optional(),
  wireframe: z.boolean().optional(),
  doubleSided: z.boolean().optional(),
})
const object = z
  .strictObject({
    shape: z.enum(threeSceneShapes),
    position: point,
    size: z.tuple([size, size, size]),
    rotation: z.tuple([rotation, rotation, rotation]).optional(),
    color,
    geometry: geometry
      .optional()
      .describe(
        "Only for mesh: normalized XYZ vertices in [-0.5,0.5], triangle indices, optional RGB vertex colors. No scripts or URLs.",
      ),
    material: material.optional(),
    spin: z
      .strictObject({ axis: z.enum(["x", "y", "z"]), speed: z.number().min(-2).max(2) })
      .optional()
      .describe(
        "Optional rotation in radians per second; viewer provides pause and respects reduced motion.",
      ),
  })
  .superRefine((value, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: "custom", message })
    if ((value.shape === "mesh") !== (value.geometry !== undefined))
      fail("Only mesh objects require geometry")
    const g = value.geometry
    if (!g) return
    const vertices = g.positions.length / 3
    if (!Number.isInteger(vertices)) fail("Mesh positions must contain XYZ triples")
    if (g.indices) {
      if (g.indices.length % 3) fail("Mesh indices must contain triangle triples")
      if (g.indices.some((index) => index >= vertices))
        fail("Mesh index is outside its vertex array")
    } else if (g.positions.length % 9) fail("Unindexed meshes must contain complete triangles")
    if (g.colors && g.colors.length !== g.positions.length)
      fail("Mesh colors must match its vertex array")
  })
const additionalLight = z.strictObject({
  type: z.enum(["point", "spot", "hemisphere"]),
  color,
  intensity,
  position: point,
  target: point.optional(),
  groundColor: color.optional(),
  distance: z.number().min(0.1).max(1000).optional(),
  angle: z
    .number()
    .min(0.05)
    .max(Math.PI / 2)
    .optional(),
})

export const threeSceneSpecSchema = z
  .strictObject({
    title,
    description: z.string().max(4000),
    camera: z
      .strictObject({ position: point, target: point })
      .refine(
        ({ position: [x, y, z], target: [tx, ty, tz] }) =>
          Math.hypot(x - tx, y - ty, z - tz) >= 0.01,
        { message: "Camera position must be distinct from its target" },
      ),
    background: color,
    objects: z.array(object).max(THREE_SCENE_MAX_OBJECTS),
    light: z
      .strictObject({ ambient: intensity, directional: intensity, position: point })
      .optional(),
    lights: z.array(additionalLight).max(8).optional(),
    shadows: z.boolean().optional(),
    fog: z
      .strictObject({
        color,
        near: z.number().min(0).max(10000),
        far: z.number().positive().max(10000),
      })
      .refine((fog) => fog.far > fog.near, { message: "Fog far must exceed near" })
      .optional(),
  })
  .superRefine((value, ctx) => {
    let vertices = 0
    let triangles = 0
    for (const object of value.objects) {
      if (!object.geometry) continue
      vertices += object.geometry.positions.length / 3
      triangles += (object.geometry.indices?.length ?? object.geometry.positions.length / 3) / 3
    }
    if (
      vertices > THREE_SCENE_MAX_TOTAL_MESH_VERTICES ||
      triangles > THREE_SCENE_MAX_TOTAL_MESH_TRIANGLES
    )
      ctx.addIssue({ code: "custom", message: "Scene exceeds the custom mesh budget" })
    if (new TextEncoder().encode(JSON.stringify(value)).length > THREE_SCENE_MAX_BYTES)
      ctx.addIssue({ code: "custom", message: "Scene exceeds the byte limit" })
  })

const objectIndex = z
  .int()
  .min(0)
  .max(THREE_SCENE_MAX_OBJECTS - 1)
const hasChanges = (fields: object) => Object.values(fields).some((value) => value !== undefined)
const objectChanges = z
  .strictObject({
    ...object.shape,
    rotation: object.shape.rotation.nullable(),
    geometry: object.shape.geometry.nullable(),
    material: object.shape.material.nullable(),
    spin: object.shape.spin.nullable(),
  })
  .partial()
  .refine(hasChanges, "Specify at least one object field")
  .describe("Replace only these fields. Use null to clear rotation, geometry, material or spin.")

const fields = threeSceneSpecSchema.shape
export const threeScenePatchSchema = z
  .strictObject({
    title: fields.title,
    description: fields.description,
    camera: fields.camera,
    background: fields.background,
    light: fields.light.nullable(),
    lights: fields.lights.nullable(),
    shadows: fields.shadows.nullable(),
    fog: fields.fog.nullable(),
    editObjects: z
      .array(z.strictObject({ index: objectIndex, set: objectChanges }))
      .min(1)
      .max(THREE_SCENE_MAX_OBJECTS)
      .describe("Change selected objects by zero-based index in the expected revision."),
    removeObjects: z
      .array(objectIndex)
      .min(1)
      .max(THREE_SCENE_MAX_OBJECTS)
      .describe("Remove original indices. Do not repeat an index or also edit it."),
    addObjects: z
      .array(object)
      .min(1)
      .max(THREE_SCENE_MAX_OBJECTS)
      .describe("Append complete objects in order after edits and removals."),
  })
  .partial()
  .refine(hasChanges, "Specify at least one scene change")
  .refine(({ editObjects = [], removeObjects = [] }) => {
    const indices = [...editObjects.map(({ index }) => index), ...removeObjects]
    return new Set(indices).size === indices.length
  }, "Each original object index can be used only once")
  .describe("Replace only supplied fields. Use null to clear light, lights, shadows or fog.")

export const threeSceneListQuerySchema = z.strictObject({
  q: z.string().max(120).trim().optional(),
  status: threeSceneStatusSchema.optional(),
  cursor: z
    .string()
    .min(1)
    .max(160)
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
})
export const threeSceneVisibilitySchema = z.strictObject({
  status: threeSceneStatusSchema,
  expectedVisibilityRevision: z.int().positive(),
})
export const threeSceneAdminRowSchema = z.strictObject({
  id: threeSceneIdSchema,
  title,
  status: threeSceneStatusSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  visibilityRevision: z.int().positive(),
  url: z.url({ protocol: /^https?$/ }),
})
export const threeSceneListSchema = z.strictObject({
  items: z.array(threeSceneAdminRowSchema),
  next: z.string().optional(),
  hasScenes: z.boolean(),
})

export type ThreeSceneSpec = z.infer<typeof threeSceneSpecSchema>
export type ThreeScenePatch = z.infer<typeof threeScenePatchSchema>
export type ThreeSceneStatus = z.infer<typeof threeSceneStatusSchema>
export type ThreeSceneAdminRow = z.infer<typeof threeSceneAdminRowSchema>
export type ThreeSceneList = z.infer<typeof threeSceneListSchema>
export type ThreeSceneListQuery = z.infer<typeof threeSceneListQuerySchema>
export type ThreeSceneVisibilityInput = z.infer<typeof threeSceneVisibilitySchema>

/** Construct a link with the configured origin, not a client-supplied URL or Host header. */
export function threeSceneUrl(trustedOrigin: string, id: string): string {
  return new URL(`/three/${threeSceneIdSchema.parse(id)}`, trustedOrigin).href
}
