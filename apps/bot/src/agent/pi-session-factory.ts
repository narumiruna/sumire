import { createHash, randomUUID } from "node:crypto"
import { chmod, mkdir, readdir, readFile, realpath } from "node:fs/promises"
import path from "node:path"

import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context"
import {
  DefaultResourceLoader,
  formatSkillsForPrompt,
  type ModelRuntime,
  type Skill,
} from "@earendil-works/pi-coding-agent"
import { createRegistry, defineExtension, Harness, section } from "@earendil-works/pi-durable"
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node"
import type { Inventory } from "@narumitw/sumire-contracts"
import { createPolymarketTools, publicPolymarketToolNames } from "@narumitw/sumire-pi-polymarket"
import { threejsSkillsPath } from "@narumitw/sumire-pi-threejs"
import { createUrlTool, urlReaderSkillsPath } from "@narumitw/sumire-pi-url-reader"
import { effectivePolicy, policySchema } from "@narumitw/sumire-policy"
import type { RuntimeConfigReader } from "@narumitw/sumire-runtime-config"
import type { ThreeProjectWorker } from "@narumitw/sumire-three-projects/worker"
import { createDurableInspector } from "../admin/durable-inspector.js"
import type { GitHubAuth } from "../admin/github-auth.js"
import type { McpAdmin } from "../admin/mcp.js"
import { chatModelRuntime, selectChatModel } from "../admin/providers.js"
import { createShellPolicy } from "../admin/shell.js"
import type { AdminStore } from "../admin/store.js"
import type { Settings } from "../config/settings.js"
import type { Logger } from "../logging.js"
import { buildMorselTools, createMorselPublisher } from "../morsel.js"
import type { SceneStore } from "../scenes/store.js"
import { ChannelImageIndex } from "../telegram/channel-images.js"
import { ChatAttachmentIndex } from "../telegram/chat-attachments.js"
import type { ThreeProjectStore } from "../three-projects/store.js"
import {
  liveCanvasToolNames,
  openCanvasToolName,
  readProjectToolName,
  threejsToolNames,
  threeProjectToolName,
  unpublishSceneToolName,
} from "../three-projects/types.js"
import { createBotUrlLoader } from "../url-loader.js"
import { traceUrlLoad } from "../url-telemetry.js"
import {
  type CodingExecutionFactory,
  codingWorkspace,
  createCodingExecutionFactory,
} from "./coding-execution.js"
import { admitCanvas } from "./durable/canvas-target.js"
import { createCanvasWorkspaces } from "./durable/canvas-workspace.js"
import { chatAttachmentToolNames, createChatAttachmentTools } from "./durable/chat-attachments.js"
import {
  createDurableCodemode,
  createToolSelectionExtension,
  guardDurableTool,
} from "./durable/codemode.js"
import { recoverLiveBuilds } from "./durable/live-build.js"
import { liveCanvas, type SendCanvas } from "./durable/live-canvas.js"
import { type GeneratedMedia, GeneratedMediaFiles } from "./durable/media.js"
import { migrateCodemodeStores } from "./durable/migration.js"
import { createProgressExtension } from "./durable/progress.js"
import { DurableSession } from "./durable/session.js"
import { BotSessionDoc } from "./durable/state.js"
import { createReadProjectTool, createThreeProjectTool } from "./durable/three-projects.js"
import { createOpenCanvasTool, createUnpublishSceneTool } from "./durable/three-scenes.js"
import { adaptTool, collectTools, isCodemodeCallable } from "./durable/tools.js"
import {
  createImagegenTools,
  EDIT_IMAGE_TOOL,
  getImagegenAvailability,
  hasCodexImageAuth,
  IMAGEGEN_TOOL,
} from "./imagegen.js"
import { createMcpTransport, McpCapability } from "./mcp-capability.js"
import { createBotModelRuntime } from "./model-runtime.js"
import { buildPiSystemPrompt } from "./pi-system-prompt.js"
import { createReadImageExtension } from "./read-image.js"
import { isSkillName } from "./restricted-filesystem.js"
import { createVariableTool } from "./variables.js"

const selectableUrlLoaders = ["built-in", "httpx", "curl-cffi", "playwright", "firecrawl"]
const soulSectionPlaceholder = "{{SOUL_SECTION}}"
const bundledSkillFiles = [
  path.join(threejsSkillsPath, "create-threejs-project", "SKILL.md"),
  path.join(urlReaderSkillsPath, "load-public-url", "SKILL.md"),
]

async function isNativeSkill(root: string, { name, filePath }: Skill) {
  if (!isSkillName(name) || path.basename(filePath) !== "SKILL.md") return false
  if (bundledSkillFiles.includes(filePath)) return true
  // Mounting a loose file or the catalog root would expose neighboring skills as references.
  const relative = path.relative(root, path.dirname(filePath))
  if (!relative || path.isAbsolute(relative) || relative.split(path.sep)[0] === "..") return false
  // Pi follows symlinks during discovery. Exclude redirected entries from the catalog, too.
  try {
    return (await realpath(filePath)) === path.join(await realpath(root), relative, "SKILL.md")
  } catch {
    return false
  }
}

export interface PiSessionFactory {
  modelRuntime?: ModelRuntime
  vmBackend?: Settings["vmBackend"]
  toolNames?: string[]
  builtInToolGroups?: Inventory["builtInToolGroups"]
  toolAvailability?(): Promise<Inventory["toolAvailability"]>
  skills?: { name: string; description: string }[]
  create(chatId: number): Promise<DurableSession>
  listChats(): Promise<number[]>
}

export async function createPiSessionFactory(
  settings: Settings,
  logger: Logger,
  control: {
    store: AdminStore
    mcp: McpAdmin
    runtime?: RuntimeConfigReader
    github?: GitHubAuth
    scenes?: SceneStore
    sendCanvas?: SendCanvas
    projects?: { store: ThreeProjectStore; worker: Pick<ThreeProjectWorker, "build" | "preview"> }
  },
  channelImages = new ChannelImageIndex(settings.botSessionLogDir, logger),
  modelRuntimeOverride?: ModelRuntime,
  executionFactory?: CodingExecutionFactory,
): Promise<PiSessionFactory> {
  if (!control) throw new Error("Database authorization is required")
  const agentDir = path.join(settings.botSessionLogDir, ".pi-agent")
  const native = settings.vmBackend === "native"

  const { modelRuntime } = await createBotModelRuntime(agentDir, modelRuntimeOverride)
  const loader = new DefaultResourceLoader({
    cwd: settings.botWorkdir,
    agentDir,
    // In Native sessions only load explicit paths, never ambient Pi or .agents skills.
    noSkills: native,
    additionalSkillPaths: [settings.botSkillsDir, ...bundledSkillFiles],
    noExtensions: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    skillsOverride: (current) => ({
      diagnostics: current.diagnostics,
      skills:
        settings.botEnabledSkills.size === 0
          ? current.skills
          : current.skills.filter((skill) => settings.botEnabledSkills.has(skill.name)),
    }),
  })
  await loader.reload()
  for (const _diagnostic of loader.getSkills().diagnostics)
    logger.warn("Pi skill diagnostic", { "event.name": "pi.skill.diagnostic" })
  const loadedSkills: Skill[] = []
  for (const skill of loader.getSkills().skills) {
    if (
      policySchema.shape.skills.safeParse([skill.name]).success &&
      (!native || (await isNativeSkill(settings.botSkillsDir, skill)))
    )
      loadedSkills.push(skill)
    else logger.warn("Pi skill skipped", { "event.name": "pi.skill.skipped" })
  }
  const skills = loadedSkills.map(({ name, description }) => ({ name, description }))
  control.store.registerSkills(skills.map(({ name }) => name))
  const appendSystemPrompt = await loadAppendSystemPrompt(settings)
  const urlTool = createUrlTool(createBotUrlLoader(settings, control.runtime), {
    selectableLoaders: selectableUrlLoaders,
    traceLoad: (url, requestedLoader, toolCallId, load) =>
      traceUrlLoad(logger, url, requestedLoader, toolCallId, load),
  })
  const guest = !native && !executionFactory
  const createExecution = executionFactory ?? (await createCodingExecutionFactory(settings))
  const codingNames = control.store.selectCodingBackend(settings.vmBackend)
  const { projects } = control
  const attachments = new ChatAttachmentIndex(settings.botSessionLogDir)
  const morselPublisher = createMorselPublisher(settings, control.runtime)
  const sceneStore =
    new URL(settings.admin.origin).protocol === "https:" ? control.scenes : undefined
  const baseTools = [
    urlTool,
    createVariableTool(control.runtime),
    ...buildMorselTools(morselPublisher, settings.morselMode, logger),
    ...(settings.botChannelImageInputEnabled && settings.botImageInputEnabled
      ? await collectTools(createReadImageExtension(settings, channelImages, logger, control.store))
      : []),
  ]

  const builtInToolGroups = {
    polymarket: publicPolymarketToolNames,
    "three-scenes": threejsToolNames,
  }
  const toolNames = [
    ...codingNames,
    ...chatAttachmentToolNames,
    ...baseTools.map((tool) => tool.name),
    ...builtInToolGroups.polymarket,
    ...builtInToolGroups["three-scenes"],
    IMAGEGEN_TOOL,
    EDIT_IMAGE_TOOL,
    "codemode",
    "update_progress",
  ]
  control.store.registerTools(
    [
      IMAGEGEN_TOOL,
      EDIT_IMAGE_TOOL,
      ...(native ? codingNames : []),
      ...chatAttachmentToolNames,
      "read_variable",
      "publish_markdown_to_morsel",
      ...threejsToolNames,
    ],
    false,
  )
  control.store.registerTools(toolNames)
  logger.info("Bot instructions loaded", {
    "event.name": "pi.instructions.loaded",
    "pi.instructions_sha256": createHash("sha256").update(appendSystemPrompt).digest("hex"),
    "pi.instructions_chars": appendSystemPrompt.length,
    "pi.tools": toolNames,
    "pi.vm_backend": settings.vmBackend,
  })

  return {
    modelRuntime,
    vmBackend: settings.vmBackend,
    toolNames,
    builtInToolGroups,
    skills,
    async toolAvailability() {
      const imagegen = await getImagegenAvailability(modelRuntime)
      return {
        [IMAGEGEN_TOOL]: imagegen,
        [EDIT_IMAGE_TOOL]: settings.botImageInputEnabled
          ? {
              ...imagegen,
              reason: `Uploads selected Telegram images to ChatGPT. ${imagegen.reason}`,
            }
          : { available: false, reason: "Telegram image input is disabled." },
        ...(native && {
          read: {
            available: true,
            reason:
              "Reads this chat's /workspace, the authorized canvas under /threejs and approved skills under /skills without VM isolation.",
          },
          write: {
            available: true,
            reason:
              "Creates or overwrites files in this chat's /workspace and the authorized canvas under /threejs without VM isolation.",
          },
          edit: {
            available: true,
            reason:
              "Reads and edits files in this chat's /workspace and the authorized canvas under /threejs without VM isolation.",
          },
          just_bash: {
            available: true,
            reason:
              "Runs offline just-bash without VM isolation. Can read and write this chat's /workspace and the authorized /threejs canvas, and read enabled /skills without file permissions. No network or host programs. Does not enable Telegram /bash.",
          },
          bash: {
            available: true,
            reason:
              "Runs unsandboxed commands as the bot user in every active chat. Can access host files including all canvas directories, the network and configured GitHub and Otter credentials. An enabled, unpaused Telegram /bash also grants direct shell access without Pi.",
          },
        }),
        [threeProjectToolName]: {
          available: Boolean(projects),
          reason: projects
            ? "Publishes Three.js projects. In groups, members in the original topic can edit and publish shared live canvases."
            : "Requires an HTTPS SUMIRE_ORIGIN with a DNS hostname and a configured project worker.",
        },
        [readProjectToolName]: {
          available: Boolean(sceneStore && projects),
          reason:
            sceneStore && projects
              ? "Save source snapshots for new live builds and let authorized members read the current published project. This does not control coding access to the canvas working files."
              : "Requires an HTTPS SUMIRE_ORIGIN, a scene store and a configured Three.js project worker.",
        },
        [openCanvasToolName]: {
          available: Boolean(sceneStore && control.sendCanvas && projects),
          reason:
            sceneStore && control.sendCanvas && projects
              ? "With open, build and unpublish enabled, 3D works and bundled assets are public by default without separate confirmation, even in private chats."
              : "Requires an HTTPS SUMIRE_ORIGIN, Telegram canvas delivery and a configured Three.js project worker.",
        },
        [unpublishSceneToolName]: {
          available: Boolean(sceneStore),
          reason: sceneStore
            ? "Creators can withdraw their public canvases and older scenes."
            : "Requires the scene store and an HTTPS SUMIRE_ORIGIN.",
        },
        publish_markdown_to_morsel: {
          available: morselPublisher.isConfigured,
          reason: morselPublisher.isConfigured
            ? "Stored credential is available; remote acceptance is not checked."
            : "Requires an available MORSEL_API_KEY and applied settings.",
        },
      }
    },

    async listChats() {
      try {
        const entries = await readdir(settings.botSessionLogDir, { withFileTypes: true })
        const chats: number[] = []
        for (const entry of entries) {
          const id = Number(entry.name)
          if (!entry.isDirectory() || !Number.isSafeInteger(id) || String(id) !== entry.name)
            continue
          try {
            const files = await readdir(path.join(settings.botSessionLogDir, entry.name, "durable"))
            if (files.includes("session.sqlite")) chats.push(id)
          } catch (error) {
            if (!isMissing(error)) throw error
          }
        }
        return chats
      } catch (error) {
        if (isMissing(error)) return []
        throw error
      }
    },
    async create(chatId) {
      const state = control.store.snapshot()
      control.store.assertChat(chatId, state.revision)
      const policy = effectivePolicy(state.policy)
      const allowsTool = (name: string) => control.store.allowsTool(chatId, name)
      const selectedSkills = loadedSkills.filter((skill) => policy.skills.includes(skill.name))
      const assertEpoch = () => {
        if (control.store.snapshot().epoch !== state.epoch)
          throw new Error("Operation is not allowed because the chat policy changed")
      }
      const assertSessionPolicy = () => {
        control.store.assertChat(chatId)
        assertEpoch()
      }
      const selectedModel = selectChatModel(policy, modelRuntime)
      if (!(await modelRuntime.checkAuth(selectedModel.provider)))
        throw new Error("尚未設定 Pi 驗證，請管理員在 Web UI 設定 provider。")
      assertSessionPolicy()
      // Conversation.abort() can resume the whole scheduler while legacy scopes are still pending.
      // Keep model requests and capabilities closed until every scope and restored setting is ready.
      let admissionReady = false
      const assertAdmission = () => {
        if (!admissionReady) throw new Error("Durable session startup admission is not ready")
        assertEpoch()
      }
      const authorize = (name: string) => {
        assertAdmission()
        if (!allowsTool(name)) throw new Error("Tool is not allowed")
      }
      const runtime = chatModelRuntime(modelRuntime, control.store, chatId, assertAdmission)
      const guard = (tool: import("./durable/tools.js").NativeTool) => ({
        ...tool,
        execute: (...args: Parameters<typeof tool.execute>) => {
          authorize(tool.name)
          return tool.execute(...args)
        },
      })
      const allowed = (tool: import("./durable/tools.js").NativeTool) =>
        control.store.allowsTool(chatId, tool.name)
      const chatMcpConfig = control.mcp.config()
      const permittedMcp = {
        ...chatMcpConfig,
        servers: chatMcpConfig.servers.filter((server) => policy.servers.includes(server.name)),
      }
      const directory = path.join(settings.botSessionLogDir, String(chatId), "durable")
      await mkdir(directory, { recursive: true, mode: 0o700 })
      await chmod(directory, 0o700)
      const sessionFile = path.join(directory, "session.sqlite")
      const registry = createRegistry()
      const polymarket = createPolymarketTools()
      const authorizeMedia = async (media: readonly GeneratedMedia[]) => {
        const tools = new Set(media.map((receipt) => receipt.tool ?? IMAGEGEN_TOOL))
        if (!tools.size) throw new Error("Missing image receipt")
        for (const tool of tools) authorize(tool)
        if (!(await hasCodexImageAuth(modelRuntime)))
          throw new Error("Compatible Codex OAuth is unavailable")
        for (const tool of tools) authorize(tool)
      }
      const imagegenStatus = await getImagegenAvailability(modelRuntime)
      const imageTools = imagegenStatus.available
        ? createImagegenTools(modelRuntime, new GeneratedMediaFiles(directory), authorize, {
            settings,
            attachments,
            chatId,
            logger,
          })
        : []
      let harness: Harness | undefined
      const getHarness = () => {
        if (!harness) throw new Error("Durable harness is not open")
        return harness
      }
      const live =
        projects && sceneStore && control.sendCanvas && liveCanvasToolNames.every(allowsTool)
      const workspaces =
        live && sceneStore && projects
          ? createCanvasWorkspaces(
              path.join(settings.projectRoot, ".telegramagent", "threejs"),
              chatId,
              projects.store,
              sceneStore,
              getHarness,
              authorize,
            )
          : undefined
      const execution = await createExecution({
        chatId,
        currentCanvas: workspaces?.current,
        skills: selectedSkills,
        authorize,
        ...createShellPolicy(control, authorize),
      })
      const promptTools = execution.tools.filter((tool) => allowsTool(tool.name))
      const promptSkills =
        native || guest
          ? selectedSkills.map((skill) => ({
              ...skill,
              filePath: `/skills/${skill.name}/SKILL.md`,
            }))
          : selectedSkills
      const selectedTools = promptTools.map((tool) => tool.name)
      const readSkills = selectedTools.includes("read")
      const shellSkills = selectedTools.includes("just_bash")
      const systemPrompt = [
        buildPiSystemPrompt({
          cwd: execution.cwd,
          selectedTools,
          toolSnippets: Object.fromEntries(
            promptTools.map((tool) => [tool.name, tool.description]),
          ),
          appendSystemPrompt,
          // Host bash cannot read the virtual skill paths. Pi recognizes only read and bash.
          skills: native && readSkills ? promptSkills : undefined,
          sections: native
            ? {
                docs: "Pi's host documentation is not mounted in the virtual workspace.",
                ...(!readSkills &&
                  shellSkills && {
                    skills: formatSkillsForPrompt(promptSkills, "indirect").trim(),
                  }),
              }
            : undefined,
        }),
        native
          ? [
              "Native coding tools run without VM isolation. Use relative paths for this chat's persistent files. Restricted tools use virtual /workspace and read-only /skills paths. MCP and other host services are separate.",
              !readSkills && shellSkills
                ? "Use just_bash to load enabled skills under /skills."
                : "",
              selectedTools.includes("bash")
                ? "bash runs on the bot host in the same directory, not in the virtual filesystem. Use relative paths, not /workspace or /skills. Use the restricted file tools or just_bash for the selected /threejs canvas, never host bash."
                : "",
            ]
              .filter(Boolean)
              .join(" ")
          : formatSkillsForPrompt(promptSkills),
        guest
          ? "Coding tools run in disposable Gondolin Linux VMs, not on the bot host. This chat's /workspace persists between calls. Skills are read-only under /skills. Host paths from earlier history are not available; no shared host workdir is mounted. Network destinations are allowlisted. MCP and other named capabilities remain separate trusted host services; they are not sandboxed by this VM."
          : "",
        workspaces
          ? "For live Three.js work use only the current canvas_workspace section or the workspacePath from this turn's confirmed canvas delivery. Use absolute /threejs/<canvasId>/ paths for files and /threejs/<canvasId> for the build. Check for unpublished edits before writing. Do not substitute /workspace or an old canvas path."
          : "",
      ]
        .filter(Boolean)
        .join("\n\n")
      const codingTools = execution.tools.map((tool) =>
        workspaces && !(native && tool.name === "bash") ? workspaces.coding(tool) : tool,
      )
      const chatCoding = [...codingTools, ...imageTools].filter((tool) => allowsTool(tool.name))
      const chatBaseTools = [...baseTools, ...polymarket.tools].filter(allowed).map(guard)
      const attachmentTools = createChatAttachmentTools(
        attachments,
        settings,
        chatId,
        authorize,
        logger,
        execution.saveAttachment,
      ).filter((tool) => control.store.allowsTool(chatId, tool.name))
      const openCanvas =
        live && projects && sceneStore && control.sendCanvas
          ? liveCanvas(
              sceneStore,
              settings.admin.origin,
              chatId,
              authorize,
              control.sendCanvas,
              logger,
              projects.store,
            )
          : undefined
      const sceneTools = [
        ...(openCanvas ? [createOpenCanvasTool(openCanvas)] : []),
        ...(projects && sceneStore && allowsTool(readProjectToolName)
          ? [createReadProjectTool(projects.store, sceneStore, chatId, authorize)]
          : []),
        ...(sceneStore && allowsTool(unpublishSceneToolName)
          ? [createUnpublishSceneTool(sceneStore, settings.admin.origin, chatId, authorize, logger)]
          : []),
      ]
      const projectTools =
        projects && control.store.allowsTool(chatId, threeProjectToolName)
          ? [
              createThreeProjectTool(
                projects.store,
                projects.worker,
                codingWorkspace(settings, chatId),
                chatId,
                authorize,
                logger,
                openCanvas,
                sceneStore,
                () => allowsTool(readProjectToolName),
                workspaces,
              ),
            ]
          : []
      const nativeTools = [...chatBaseTools]
      let mcpTools: import("./durable/tools.js").NativeTool[] = []
      let currentGenerations: Record<string, string> = {}
      const generations = () => ({ ...currentGenerations })
      const guardedTool = (tool: import("@earendil-works/pi-durable").ToolRegistration) =>
        guardDurableTool(tool, currentGenerations[tool.name] as string, generations, authorize)
      // Keep persisted file selections valid, but never resume offline bash as a host command.
      const toolGeneration = (name: string, version: string) => {
        if (native) {
          if (name === "bash") return [name, "host-bash-v1:bash"]
          if (name === "just_bash" || name === "read_chat_attachment")
            return [name, `native-fs-v1:${name}`]
          if (codingNames.includes(name)) return [name, `native-fs-v1:native_${name}`]
        }
        return [name, `${version}:${name}`]
      }
      const updateNativeTools = () => {
        nativeTools.splice(0, nativeTools.length, ...chatBaseTools, ...mcpTools)
        currentGenerations = Object.fromEntries([
          ...chatCoding.map(({ name }) => toolGeneration(name, "coding-v2")),
          ...[...chatBaseTools, ...sceneTools, ...projectTools, ...attachmentTools].map(
            ({ name }) => toolGeneration(name, "capability-v1"),
          ),
          ...mcpTools.map((tool) => [tool.name, randomUUID()]),
        ])
      }
      const mcpNamespaceAliases = () =>
        Object.fromEntries(
          mcpTools.flatMap(({ namespace }) =>
            namespace ? (namespace.aliases ?? []).map((alias) => [alias, namespace.name]) : [],
          ),
        )
      let mcpExtensionNames = new Set<string>()
      updateNativeTools()
      registry.install(
        createToolSelectionExtension(() => {
          if (!harness) throw new Error("Durable harness is not open")
          return harness
        }),
      )
      const mcp: McpCapability | undefined =
        permittedMcp.servers.length > 0
          ? new McpCapability(
              permittedMcp,
              settings.botWorkdir,
              path.join(directory, "mcp"),
              logger,
              () => {
                if (!mcp) return
                const tools = mcp.tools.filter(allowed).map(guard)
                mcpTools = tools
                updateNativeTools()
                registry.install(
                  defineExtension({
                    name: "sumire-mcp",
                    sections: [section("mcp_servers", () => mcp?.summary())],
                  }),
                )
                // Pi Durable takes each tool's namespace from its owning extension.
                const groups = new Map<string, typeof tools>()
                for (const tool of tools) {
                  const name = `sumire-mcp:${tool.namespace?.name ?? ""}`
                  const group = groups.get(name)
                  if (group) group.push(tool)
                  else groups.set(name, [tool])
                }
                for (const [name, group] of groups) {
                  const namespace = group[0]?.namespace
                  registry.install(
                    defineExtension({
                      name,
                      namespace: namespace && {
                        name: namespace.name,
                        description: namespace.description ?? "",
                        instructions: namespace.instructions,
                      },
                      tools: group.map(adaptTool).map(guardedTool),
                    }),
                  )
                }
                for (const name of mcpExtensionNames)
                  if (!groups.has(name)) registry.uninstall({ name })
                mcpExtensionNames = new Set(groups.keys())
              },
              (server, cwd, home) => {
                assertSessionPolicy()
                return createMcpTransport(server, cwd, home)
              },
              (server, tool) => control.store.allowsTool(chatId, tool, server),
              (names) => control.store.registerTools(names, false),
            )
          : undefined
      const cleanup = async () => {
        admissionReady = false
        const results = await Promise.allSettled([
          Promise.resolve().then(() => mcp?.close()),
          Promise.resolve().then(() => polymarket.dispose()),
          Promise.resolve().then(() => execution.close()),
        ])
        for (const result of results) {
          if (result.status === "rejected") throw result.reason
        }
      }
      registry.install(
        defineExtension({
          name: "sumire",
          tools: [
            ...chatCoding,
            ...chatBaseTools.map(adaptTool),
            ...sceneTools,
            ...projectTools,
            ...attachmentTools,
          ].map(guardedTool),
          sections: [
            section("system", () => systemPrompt, { tag: false }),
            ...(workspaces ? [workspaces.section] : []),
            section("tool_access", ({ agent }) => {
              const direct = agent.tools.map((tool) => tool.name)
              const indirect = direct.includes("codemode")
                ? agent.callable.map((tool) => tool.name).filter((name) => !direct.includes(name))
                : []
              return [
                "This chat's current tool access is listed below. Skills and conversation history describe capabilities, not tool authorization.",
                `Direct tools: ${direct.join(", ") || "none"}.`,
                `Additional tools through codemode: ${indirect.join(", ") || "none"}.`,
                "When asked to list tools, report only this chat's current tools. A skill or MCP server is not itself a callable tool.",
                "Use an available tool for the request before claiming it cannot run. Do not ask the user to supply a tool result or infer that the source cannot be read.",
                permittedMcp.servers.length > 0
                  ? [
                      "The shared bot policy permits MCP server access. A missing MCP tool can mean a discovery or connection failure, an empty server tool list, or a tool policy limit.",
                      direct.includes("codemode")
                        ? "For a missing MCP tool, use codemode searchTools/describeNamespace once to retry discovery. Only call tools returned by discovery. If the tool is still absent, report that discovery did not provide it and ask the administrator to check the connection and tool policy."
                        : "Codemode is not enabled in the shared bot policy. Do not use it for discovery. If an MCP tool is absent, report that it is currently unavailable and ask the administrator to check the connection and tool policy.",
                      "Do not claim that missing discovery results prove missing authorization.",
                    ].join(" ")
                  : "If the required tool is absent, report that it is unavailable and ask the administrator to check shared tool permissions in the Web UI.",
              ].join("\n")
            }),
          ],
        }),
      )
      if (control.store.allowsTool(chatId, "update_progress"))
        registry.install(createProgressExtension(() => authorize("update_progress")))
      let session: DurableSession | undefined
      let storage: Awaited<ReturnType<typeof openNodeSqliteStorage>> | undefined
      try {
        const codemode = createDurableCodemode(
          Math.round(settings.botCodemodeTimeoutSeconds * 1_000),
          getHarness,
          generations,
          mcpNamespaceAliases,
          (signal) => mcp?.ready(signal) ?? Promise.resolve(),
          () => authorize("codemode"),
        )
        registry.install({
          ...codemode,
          tools: control.store.allowsTool(chatId, "codemode") ? codemode.tools : [],
        })
        storage = await openNodeSqliteStorage(sessionFile)
        await chmod(sessionFile, 0o600)
        assertSessionPolicy()
        await mcp?.ready()
        assertSessionPolicy()
        harness = await Harness.open(
          storage,
          {
            models: runtime,
            registry,
            ...(execution.env ? { env: execution.env } : {}),
            settings: {
              compaction: {
                enabled: true,
                reserveTokens: Math.max(
                  1,
                  Math.round(
                    settings.botAgentContextTokenBudget *
                      (1 - settings.botAgentCompactionTriggerRatio),
                  ),
                ),
                backgroundTokens: 0,
              },
              retry: {
                enabled: true,
                maxRetries: Math.max(0, settings.botAgentMaxAttempts - 1),
                baseDelayMs: Math.round(settings.botAgentRetryBaseDelaySeconds * 1_000),
              },
              followUpMode: "one-at-a-time",
              steeringMode: "one-at-a-time",
              // A queued correction belongs to the failed task, not the next question.
              afterFailedRun: "withdraw",
            },
            onReport: (report) =>
              logger.warn("Durable runtime report", {
                "event.name": "pi.runtime.report",
                "telegram.chat_id": chatId,
                "pi.report_kind": report.kind,
                ...("task" in report && report.task
                  ? {
                      "pi.task_id": report.task.id,
                      "pi.task_kind": report.task.kind,
                      "pi.conversation_id": report.task.conversationId,
                    }
                  : {}),
                error: report.error,
              }),
          },
          context,
        )
        await migrateCodemodeStores(harness, context)
        await harness.root(context, {
          agent: {
            model: { provider: selectedModel.provider, modelId: selectedModel.id },
            thinkingLevel: policy.thinking,
            cwd: execution.cwd,
          },
        })

        const inspectionOwner = harness
        const inspection = createDurableInspector(
          {
            conversation: storage.conversation.bind(storage),
            scanConversations: storage.scanConversations.bind(storage),
            task: storage.task.bind(storage),
            scanTasks: storage.scanTasks.bind(storage),
            entry: storage.entry.bind(storage),
            scanEntries: storage.scanEntries.bind(storage),
            scanDocuments: storage.scanDocuments.bind(storage),
            findDocument: storage.findDocument.bind(storage),
            document: storage.document.bind(storage),
          },
          async (readContext) =>
            (await inspectionOwner.snapshot(BotSessionDoc, readContext))?.activeConversation,
          chatId,
        )
        session = await DurableSession.open({
          harness,
          inspection,
          chatId,
          sessionFile,
          cwd: execution.cwd,
          model: selectedModel,
          thinkingLevel: policy.thinking,
          modelRuntime: runtime,
          registry,
          systemPrompt,
          nativeTools,
          logger,
          // Preserve existing QEMU work, but never recover it on the host (or vice versa).
          trustKey: native ? `admin:${state.epoch}:native` : `admin:${state.epoch}`,
          authorizeMedia,
          admitCanvas:
            projects && sceneStore
              ? (pending) => admitCanvas(pending, chatId, projects.store, sceneStore)
              : undefined,
          cleanup,
        })
        if (projects) await recoverLiveBuilds(harness, projects.store, chatId, sceneStore)
        assertSessionPolicy()
        admissionReady = true
        logger.info("Pi chat tool access", {
          "event.name": "pi.tools.configured",
          "telegram.chat_id": chatId,
          "pi.session_id": session.sessionId,
          "pi.imagegen_available": imagegenStatus.available,
          "pi.imagegen_permitted": control.store.allowsTool(chatId, IMAGEGEN_TOOL),
          "pi.imagegen_installed": session.getActiveToolNames().includes(IMAGEGEN_TOOL),
          "pi.tools": session.getActiveToolNames(),
          "pi.codemode_tools": control.store.allowsTool(chatId, "codemode")
            ? [
                ...chatCoding
                  .filter((tool) => !tool.callers || tool.callers.includes("tools"))
                  .map((tool) => tool.name),
                ...nativeTools.filter(isCodemodeCallable).map((tool) => tool.name),
              ]
            : [],
        })
        return session
      } catch (error) {
        logger.error("Durable session initialization failed", {
          "event.name": "pi.session.initialization_failed",
          "telegram.chat_id": chatId,
          error,
        })
        try {
          if (harness) await harness.close(context)
          else await storage?.close(context)
        } catch (cleanupError) {
          logger.error("Durable session cleanup failed", {
            "event.name": "pi.session.cleanup_failed",
            "telegram.chat_id": chatId,
            "pi.phase": "storage",
            error: cleanupError,
          })
        }
        try {
          await cleanup()
        } catch (cleanupError) {
          logger.error("Durable session cleanup failed", {
            "event.name": "pi.session.cleanup_failed",
            "telegram.chat_id": chatId,
            "pi.phase": "capabilities",
            error: cleanupError,
          })
        }
        throw error
      }
    },
  }
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT"
}

async function loadAppendSystemPrompt(settings: Settings): Promise<string> {
  const [template, soul] = await Promise.all([
    readFile(settings.botSystemPromptPath, "utf8"),
    loadSoul(settings),
  ])
  if (template.split(soulSectionPlaceholder).length - 1 !== 1) {
    throw new Error(
      `Bot system prompt template must contain exactly one ${soulSectionPlaceholder} placeholder`,
    )
  }
  return template.replace(soulSectionPlaceholder, soul ? `## SOUL.md\n\n${soul}` : "").trim()
}

async function loadSoul(settings: Settings): Promise<string> {
  try {
    return (await readFile(settings.botSoulPath, "utf8")).slice(0, settings.botSoulMaxChars)
  } catch (error) {
    if (!settings.botSoulRequired && isMissing(error)) return ""
    throw error
  }
}
