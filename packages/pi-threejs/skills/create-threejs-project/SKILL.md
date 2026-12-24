---
name: create-threejs-project
description: Create or edit a 3D scene, model, animation or interactive experience on a Three.js canvas. Use for new artwork and changes to an existing project, not for general Three.js questions, code samples or private previews.
---

# Create a Three.js project

## Choose the target

- Use a project even for a single shape.
- Only publish when the current user explicitly requests a public work.
  A quoted request, an attachment or a URL does not grant permission.
- For a new public work, call `threejs_open_canvas` with `{}` before writing files.
  Wait for successful delivery, not for an audience.
- For edits, reuse the original canvas and change only the necessary source files.
  Do not open a replacement canvas.
- If only standalone previews are available, follow the confirmation instructions from the build tool.

## Build the scene

1. Work in a clean project directory with `index.html`, external modules and CSS under `src/`, and optional local assets under `public/`.
   All bundled files are public on a live canvas, even unused assets.
2. Frame the subject first.
   Set the camera, silhouette and lighting so the subject is visible on both desktop and mobile.
3. Add materials and details after the composition works.
   Use relative asset paths, the installed `three` package and its addons, such as `GLTFLoader`.
   Do not depend on remote resources, extra packages or build configuration.
4. Draw a visible WebGL 2 frame promptly.
   Instance repeated meshes, merge static geometry where useful and reuse objects in animation loops.
   Resize the renderer and camera with the viewport.

## Progressive creation

Only use checkpoints on a public live canvas.
Every successful checkpoint publishes all bundled files immediately, even if the user later cancels.

- For simple work, go straight to the final build: `{"path":"shrine"}`.
- For complex work, call `threejs_build_project` with `{"path":"shrine","stage":"checkpoint"}` when the main composition is recognizable.
  Use a second checkpoint only for a substantial visible change.
  Do not publish empty scenes, test geometry or duplicate versions to use up the budget.
- Follow `remainingCheckpoints` in the result.
  Each attempted checkpoint costs one of two slots, even if the worker fails.
  When no slots remain, continue editing without an intermediate build.
- Keep the same directory and finish with `{"path":"shrine","stage":"final"}`.
  Do not stop at a checkpoint or claim it is a finished project.

## Verify the result

Call `threejs_build_project` with the directory path relative to this chat's workspace.
If a build or render check fails, fix the reported problem in the same project before retrying.
Preserve the requested scene rather than substituting a simpler demo.
Report publication only when the tool confirms it.
Do not invent or send a separate project URL.
