import type { ThreeSceneSpec } from "@narumitw/sumire-contracts/three-scenes"

type SceneObject = ThreeSceneSpec["objects"][number]

type Point = SceneObject["position"]
const solid = (shape: SceneObject["shape"], position: Point, size: Point, color: string) => ({
  shape,
  position,
  size,
  color,
})

function fujiMesh(): NonNullable<SceneObject["geometry"]> {
  const slices = 16
  const positions = [0, 0.5, 0]
  const colors = [0.9, 0.94, 1]
  const indices: number[] = []
  const rings = [
    { radius: 0.11, height: 0.36, color: [0.83, 0.89, 0.97] },
    { radius: 0.22, height: 0.03, color: [0.19, 0.23, 0.31] },
    { radius: 0.36, height: -0.31, color: [0.12, 0.19, 0.22] },
    { radius: 0.48, height: -0.5, color: [0.09, 0.22, 0.14] },
  ]
  for (const [ring, { radius, height, color }] of rings.entries()) {
    for (let i = 0; i < slices; i++) {
      const angle = (i / slices) * 2 * Math.PI
      const ridge = Math.cos(5 * angle) * 0.04
      const y = ring === rings.length - 1 ? height : height + ridge
      positions.push(
        ...[Math.cos(angle) * radius, y, Math.sin(angle) * radius].map((n) => Number(n.toFixed(3))),
      )
      colors.push(...color)
      const current = 1 + ring * slices + i
      const next = 1 + ring * slices + ((i + 1) % slices)
      if (ring === 0) indices.push(0, next, current)
      else indices.push(current - slices, next - slices, current, next - slices, next, current)
    }
  }
  return { positions, colors, indices }
}

export const mountFuji: ThreeSceneSpec = {
  title: "Mount Fuji study",
  description: "Snow above a continuous, ridged mountainside with a low green apron.",
  background: "#a0cbe7",
  camera: { position: [13, 7, 15], target: [0, 2.8, 0] },
  light: { ambient: 1, directional: 2, position: [-8, 12, 5] },
  objects: [
    solid("box", [0, -0.15, 0], [18, 0.25, 16], "#517e59"),
    {
      ...solid("mesh", [0, 3.4, 0], [15, 7, 14], "#ffffff"),
      geometry: fujiMesh(),
      material: { model: "lambert" },
    },
  ],
}

const people = (x: number, z: number, clothing: string): SceneObject[] => [
  solid("box", [x - 0.18, 0.38, z], [0.25, 0.76, 0.35], "#283558"),
  solid("box", [x + 0.18, 0.38, z], [0.25, 0.76, 0.35], "#283558"),
  solid("capsule", [x, 1.05, z], [0.66, 0.95, 0.48], clothing),
  solid("sphere", [x, 1.76, z], [0.45, 0.48, 0.43], "#deab80"),
  solid("sphere", [x, 1.94, z - 0.025], [0.49, 0.21, 0.44], "#39292b"),
]

const flowers = (x: number, z: number, color: string): SceneObject[] => [
  solid("cylinder", [x, 0.31, z], [0.07, 0.62, 0.07], "#386843"),
  solid("sphere", [x, 0.62, z], [0.17, 0.18, 0.14], "#f6bd44"),
  ...Array.from({ length: 5 }, (_, i) => {
    const angle = (i / 5) * 2 * Math.PI
    return {
      ...solid(
        "sphere",
        [x + 0.19 * Math.cos(angle), 0.62 + 0.19 * Math.sin(angle), z],
        [0.32, 0.16, 0.11],
        color,
      ),
      rotation: [0, 0, angle] as Point,
    }
  }),
]

export const gardenPhoto: ThreeSceneSpec = {
  title: "Temple garden photo study",
  description: "A photographer faces three people beside a flower bed, with a temple behind them.",
  background: "#cfdeeb",
  camera: { position: [8, 5, 12], target: [0, 1.5, -0.3] },
  shadows: true,
  light: { ambient: 0.95, directional: 2, position: [-5, 9, 3] },
  objects: [
    solid("box", [0, -0.12, -0.5], [12, 0.24, 11], "#90a663"),
    solid("box", [0, 0.02, 0.7], [3.5, 0.06, 7], "#cebba3"),
    solid("box", [0, 1.14, -3.7], [3.6, 2.28, 1.65], "#b15a43"),
    {
      ...solid("roof", [0, 2.47, -3.7], [2.25, 0.92, 4.3], "#45415e"),
      rotation: [0, Math.PI / 2, 0],
    },
    solid("box", [0, 1.0, -2.86], [1.1, 1.9, 0.08], "#533a38"),
    ...people(-1.1, -0.5, "#f1b742"),
    ...people(0, -0.65, "#f18691"),
    ...people(1.1, -0.5, "#627bb9"),
    ...people(-1.45, 2.9, "#3d7b79"),
    solid("box", [-1.36, 1.6, 2.49], [0.47, 0.31, 0.27], "#262837"),
    solid("box", [-1.36, 1.59, 2.3], [0.21, 0.21, 0.18], "#3d4651"),
    solid("box", [2.1, 0.03, 1.8], [3.6, 0.18, 1.5], "#6b493d"),
    ...flowers(0.8, 2.1, "#de6d99"),
    ...flowers(1.55, 1.7, "#f39272"),
    ...flowers(2.25, 2.15, "#dbb2ef"),
    ...flowers(3.1, 1.7, "#eb7da8"),
  ],
}
