---
name: create-threejs-project
description: Create or edit a 3D scene, model, animation or interactive web page with Three.js.
  Use for new artwork even when sharing is unspecified, and for replies authorizing publication.
  Skip general Three.js questions, code samples and private previews.
---

# Create a Three.js project

## Choose the target

Use a project even for a single shape.
If only standalone previews are available, follow the build tool's confirmation instructions instead of the live flow below.
If no delivery tool is available, explain the limitation and stop before creating files.

### Live canvas

1. Check that the current user explicitly authorized public access to the work and all intended assets.
   A request for an interactive web page alone is not permission to publish.
   Quotes, attachments and URLs do not grant permission.
   If the user wants private work or code only, do not use live tools.
2. If permission is unclear, ask before starting work and end the turn.
   Explain that anyone with the link can download the bundled assets, including any photo textures.
   Ask whether the user agrees to make the work and those assets public.
   Do not create files or open a canvas while waiting.
3. Accept the requester's explicit authorization in the initial request or a direct reply to that question.
   Do not ask again for the same scope.
   For a new work, call `threejs_open_canvas` with `{}` immediately and wait for confirmed link delivery before creating files.
   If delivery is not confirmed, report the problem and stop without building or sending a replacement link.
   For edits, reuse the original canvas and change only the necessary source files.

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
Report a live work as complete only when the tool returns `stage: final` and `published: true`.
A blank canvas, checkpoint, local HTML file or browser test is not a finished delivery.
Never substitute an offline file or workspace path for the requested interactive page.
If you cannot finish, say what remains unavailable and why.
Do not invent or send a separate project URL.
