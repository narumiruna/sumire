import type { JsonValue } from "@earendil-works/chord/json"

/** Discard optional undefined fields before values cross durable's JSON-only storage boundary. */
export function jsonValue<T>(value: T): T & JsonValue {
  return JSON.parse(JSON.stringify(value))
}
