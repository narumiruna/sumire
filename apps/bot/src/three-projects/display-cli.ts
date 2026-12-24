import { createThreeProjectDisplay } from "@narumitw/sumire-three-projects/display"
import { sumireOriginSchema } from "../config/settings.js"
import { threeProjectPublicPath } from "./types.js"

const origin = sumireOriginSchema.parse(process.env.SUMIRE_ORIGIN)
if (origin) {
  createThreeProjectDisplay({
    baseDomain: origin.baseDomain,
    canvasOrigin: origin.origin,
    publicPath: threeProjectPublicPath,
  }).listen(17467, "0.0.0.0")
}
