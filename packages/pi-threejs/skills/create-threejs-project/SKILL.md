---
name: create-threejs-project
description: Create or edit a 3D scene, model, animation or interactive web page with Three.js.
  Use for new artwork and edits even when the user does not mention publication.
  Skip general Three.js questions, code samples and private previews.
---

# Create a Three.js project

## Choose the target

Do not use live tools for code samples, private previews or requests not to publish.
If no delivery tool is available, explain the limitation and stop before writing files.
For standalone previews, follow the build tool's confirmation instructions.

- New live work: call `threejs_open_canvas` immediately without asking for separate publication permission.
  Wait for `delivered: true` before writing files.
  If delivery is uncertain or fails, stop and report the problem without sending another link.
- Live edits: reuse the original canvas and call `threejs_read_project` first if available.
  Compare the current revision's source with the workspace, especially after rollback.
  If only `published` files are available, treat them as build output, not original source.
  Locate the original files and assets before rebuilding and preserve unrelated workspace changes.

## Build and deliver

Frame and light the subject clearly on desktop and mobile before adding detail.
Show the first frame promptly, then update the renderer size and camera projection when the viewport changes.
Bundle only the assets the work needs, and include original uploads only if the user requests them.
Every successful live build, including a checkpoint, makes all bundled files public immediately.

For simple work, go straight to the final build.
For complex live work, publish a checkpoint once the composition is recognizable.
Use another checkpoint only for a substantial visible change.
Use `threejs_build_project` for all builds and finish in the same project directory.

Fix build or render failures without substituting a simpler demo.
Report live completion only when the build returns `stage: final` and `published: true`.
If you cannot finish, explain what remains incomplete.
