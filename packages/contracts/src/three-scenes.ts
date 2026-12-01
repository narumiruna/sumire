import { z } from "zod"

export const THREE_SCENE_MAX_OBJECTS = 128
export const THREE_SCENE_MAX_BYTES = 32 * 1024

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
    objects: z
      .array(
        z.strictObject({
          shape: z.enum(["box", "sphere", "cylinder", "roof"]),
          position: point,
          size: z.tuple([size, size, size]),
          rotation: z.tuple([rotation, rotation, rotation]).optional(),
          color,
        }),
      )
      .max(THREE_SCENE_MAX_OBJECTS),
    light: z
      .strictObject({ ambient: intensity, directional: intensity, position: point })
      .optional(),
  })
  .refine(
    (value) => new TextEncoder().encode(JSON.stringify(value)).length <= THREE_SCENE_MAX_BYTES,
    {
      message: "Scene exceeds the byte limit",
    },
  )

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
export type ThreeSceneStatus = z.infer<typeof threeSceneStatusSchema>
export type ThreeSceneAdminRow = z.infer<typeof threeSceneAdminRowSchema>
export type ThreeSceneList = z.infer<typeof threeSceneListSchema>
export type ThreeSceneListQuery = z.infer<typeof threeSceneListQuerySchema>
export type ThreeSceneVisibilityInput = z.infer<typeof threeSceneVisibilitySchema>

/** Construct a link with the configured origin, not a client-supplied URL or Host header. */
export function threeSceneUrl(trustedOrigin: string, id: string): string {
  return new URL(`/three/${threeSceneIdSchema.parse(id)}`, trustedOrigin).href
}
