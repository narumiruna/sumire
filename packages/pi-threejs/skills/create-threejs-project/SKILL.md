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

- Standalone preview: use a project directory relative to `/workspace`. Only the creator can update it or confirm publication.
- New live work: call `threejs_open_canvas` immediately without asking for separate publication permission.
  Wait for `delivered: true` before writing files in `workspacePath`. If delivery is uncertain or fails, stop and report it without sending another link.
- Live edit: use the canvas root in the host prompt for this request. Never open another canvas for an edit.
  Any identified human in the original approved group and topic can edit and publish by replying to the original public canvas message or a confirmed linked reply.
  In private chats only the creator can edit.
  With a bound root, your answer stays linked to that canvas even if you only ask a question.
  Ask for follow-ups as direct replies to your answer in the same chat and topic.
  Only ask for a reply to the original canvas message if no root is bound.
  A URL or path grants no edit access.

## Work in the live canvas root

Use coding tools to inspect the current files under `/threejs/<canvasId>/` before editing.
Preserve unpublished changes. A rollback changes the public release, not these files.
Optionally compare with `threejs_read_project` to inspect the current live revision. Never overwrite working files from a snapshot or published bundle.

For an older live project with an empty root, only the creator can confirm a one-time copy of the original source and assets from `/workspace`.

1. Check the requester role in the current host prompt.
2. If the requester is not the creator or has not explicitly confirmed the copy, ask the creator to reply directly to your answer to confirm, then stop.
3. Verify the originals and check that the root is still empty before copying the files with coding tools.
   Never select files by name, path or link alone or reconstruct originals from public output.
   If unsure, stop.

## Build and deliver

Frame and light the subject clearly on desktop and mobile before adding detail.
Show the first frame promptly, then update the renderer size and camera projection when the viewport changes.
Bundle only the assets the work needs, and include original uploads only if the user requests them.
Every successful live build, including a checkpoint, makes all bundled files public immediately.

For simple work, go straight to the final build.
For complex live work, publish a checkpoint once the composition is recognizable.
Use another checkpoint only for a substantial visible change.
Use `threejs_build_project` for all builds. For every live stage pass the exact root `/threejs/<canvasId>` as `path`, not a subdirectory or a chat path.

Fix build or render failures without substituting a simpler demo.
Report live completion only when the build returns `stage: final` and `published: true`.
If you cannot finish, explain what remains incomplete.
