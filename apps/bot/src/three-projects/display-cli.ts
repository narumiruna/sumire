import { createThreeProjectDisplay } from "@narumitw/sumire-three-projects/display"
import { threeProjectPublicPath } from "./types.js"

const baseDomain = process.env.THREE_PROJECTS_BASE_DOMAIN
if (baseDomain) {
  createThreeProjectDisplay({
    baseDomain,
    publicPath: threeProjectPublicPath,
  }).listen(17467, "0.0.0.0")
}
