import { readFile } from "node:fs/promises"
import { createHostServer } from "./server.js"

const token = (await readFile("/app/token", "utf8")).trim()
createHostServer(token).listen(8080, "0.0.0.0")
