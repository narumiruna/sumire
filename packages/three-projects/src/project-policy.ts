export function projectDirectives(root: string, base = "'none'") {
  return [
    "default-src 'none'",
    `script-src ${root}`,
    `style-src ${root}`,
    `img-src ${root} data: blob:`,
    `font-src ${root}`,
    `connect-src ${root} blob: data:`,
    "worker-src 'none'",
    "object-src 'none'",
    `base-uri ${base}`,
    "form-action 'none'",
  ].join("; ")
}

// The project has an opaque origin even on direct navigation. Only this revision supplies code or data.
export function canvasPolicy(root: string, ancestor: string) {
  return `sandbox allow-scripts; ${projectDirectives(root)}; frame-ancestors ${ancestor}`
}
