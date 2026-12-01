import type { ThreeSceneSpec } from "@narumitw/sumire-contracts/three-scenes"

export const house: ThreeSceneSpec = {
  title: "Small house",
  description: "A small house with a red roof",
  camera: { position: [9, 6, 8], target: [0, 2, 0] },
  background: "#e5f1ff",
  objects: [
    { shape: "box", position: [0, 1.5, 0], size: [4, 3, 3], color: "#efe4cf" },
    { shape: "roof", position: [0, 3.5, 0], size: [4.2, 1, 3.2], color: "#cc4466" },
  ],
  light: { ambient: 1, directional: 2, position: [5, 9, 4] },
}
