import path from "node:path"
import { fileURLToPath } from "node:url"
import { ThreeProjectWorker } from "@narumitw/sumire-three-projects/worker"
import { closeAudioTranscriber } from "@narumitw/sumire-url-reader/audio"
import { startAdmin } from "./admin/application.js"
import { GitHubAuth } from "./admin/github-auth.js"
import { McpAdmin } from "./admin/mcp.js"
import { RuntimeConfigAdmin } from "./admin/runtime-config.js"
import { AdminStore } from "./admin/store.js"
import type { SendCanvas } from "./agent/durable/live-canvas.js"
import { createPiSessionFactory } from "./agent/pi-session-factory.js"
import { asSessionCreator, ChatSessionRegistry } from "./agent/session-registry.js"
import { loadSettings } from "./config/settings.js"
import { AnyDocConverter, type DocumentConverter } from "./documents/converter.js"
import { type GithubMentionWorker, startGithubMentionWorker } from "./github/runtime.js"
import { createLogger, type Logger } from "./logging.js"
import { SceneStore } from "./scenes/store.js"
import { createTelegramAgentBot } from "./telegram/bot.js"
import { ChannelImageIndex } from "./telegram/channel-images.js"
import { telegramCanvas } from "./telegram/live-canvas.js"
import { assertThreeProjectAccess } from "./three-projects/access.js"
import { ThreeProjectStore } from "./three-projects/store.js"
import { threeProjectPublicPath } from "./three-projects/types.js"

export async function startApplication(): Promise<void> {
  const logger = createLogger({
    verbose: process.argv.includes("--verbose") || process.argv.includes("-v"),
    logfireToken: process.env.LOGFIRE_TOKEN?.trim(),
    sentryDsn: process.env.SENTRY_DSN?.trim(),
  })
  let adminStore: AdminStore | undefined
  let scenes: SceneStore | undefined
  let projectStore: ThreeProjectStore | undefined
  let projectWorker: ThreeProjectWorker | undefined
  let mcp: McpAdmin | undefined
  let githubAuth: GitHubAuth | undefined
  let adminServer: Awaited<ReturnType<typeof startAdmin>> | undefined
  let sessions: ChatSessionRegistry | undefined
  let github: GithubMentionWorker | undefined
  let closeRuntime: (() => Promise<void>) | undefined

  await runApplicationLifecycle(
    logger,
    async () => {
      const defaultProjectRoot = path.resolve(
        path.dirname(fileURLToPath(import.meta.url)),
        "../../..",
      )
      const settings = loadSettings(process.env, defaultProjectRoot, process.cwd())
      const target = process.argv.find((arg) => arg.startsWith("--image-backend="))
      if (target && target !== `--image-backend=${settings.vmBackend}`)
        throw new Error("BOT_VM_BACKEND does not match the Docker image; rebuild and recreate it")
      if (!settings.botToken) throw new Error("BOT_TOKEN is required")

      const store = new AdminStore(
        path.join(settings.projectRoot, ".telegramagent/admin.sqlite"),
        settings.botAdminId,
      )
      adminStore = store
      const runtime = new RuntimeConfigAdmin(store, process.env.ENCRYPTION_KEY)
      runtime.importLegacy(process.env)
      mcp = new McpAdmin(store, settings.botWorkdir, runtime)
      githubAuth = new GitHubAuth(store, runtime)
      scenes = new SceneStore(path.join(settings.projectRoot, ".telegramagent/three-scenes.sqlite"))
      // Standalone native runs do not have the container's publication volume or worker socket.
      if (
        settings.threeProjectsBaseDomain &&
        (settings.vmBackend === "qemu" || target === "--image-backend=native")
      ) {
        projectStore = new ThreeProjectStore({
          database: path.join(settings.projectRoot, ".telegramagent/three-projects.sqlite"),
          drafts: path.join(settings.projectRoot, ".telegramagent/three-project-drafts"),
          publicPath: threeProjectPublicPath,
          baseDomain: settings.threeProjectsBaseDomain,
        })
        projectStore.recover((owner) => assertThreeProjectAccess(store, owner))
        projectWorker = new ThreeProjectWorker({ backend: settings.vmBackend })
      }
      const sendCanvas: SendCanvas = (...args) => telegramCanvas(telegram.bot.api)(...args)
      const control = {
        store,
        sendCanvas,
        logger,
        mcp,
        runtime,
        github: githubAuth,
        scenes,
        ...(projectStore && projectWorker
          ? { projects: { store: projectStore, worker: projectWorker } }
          : {}),
      }
      await mcp.import(settings.botMcpConfigPath)
      const documentConverter = await createConfiguredDocumentConverter(settings)
      const channelImages = new ChannelImageIndex(settings.botSessionLogDir, logger)
      const piFactory = await createPiSessionFactory(settings, logger, control, channelImages)
      const registry = new ChatSessionRegistry(
        asSessionCreator(piFactory),
        settings.botSessionLogDir,
        logger,
        {
          control: store,
          replyTreeEnabled: settings.botReplyTreeEnabled,
          replyTreeMaxRecordsPerChat: settings.botReplyTreeMaxRecordsPerChat,
          replyTreeMaxIndexBytes: settings.botReplyTreeMaxIndexBytes,
        },
      )
      sessions = registry
      const telegram = createTelegramAgentBot(settings, registry, logger, {
        ...(documentConverter ? { documentConverter } : {}),
        channelImages,
        scenes,
        ...(projectStore ? { projectStore } : {}),
        control: store,
        runtime,
        github: githubAuth,
        recoverChats: () => piFactory.listChats(),
      })
      adminServer = await startAdmin(
        settings.admin,
        { ...control, telegram: telegram.transport, syncCommands: telegram.syncCommands },
        piFactory,
        registry,
      )
      if (!piFactory.modelRuntime) throw new Error("Shared model runtime is unavailable")
      github = startGithubMentionWorker(settings, logger, control, piFactory.modelRuntime)

      let closing: Promise<void> | undefined
      const drainRuntime = () =>
        (closing ??= closeApplicationResources(
          [
            { name: "github_worker", close: () => github?.close() },
            { name: "telegram", close: () => telegram.stop() },
            { name: "admin_server", close: () => adminServer?.stop() },
            { name: "sessions", close: () => registry.dispose() },
          ],
          logger,
        ))
      closeRuntime = drainRuntime
      let stopping = false
      const stop = async (signal: "SIGINT" | "SIGTERM") => {
        if (stopping) return
        stopping = true
        logger.info("Stopping application", {
          "event.name": "application.stopping",
          "application.signal": signal,
        })
        await drainRuntime()
      }
      const reportShutdownFailure = (error: unknown) =>
        logger.error("Application shutdown failed", {
          "event.name": "application.shutdown.failed",
          error,
        })
      const onInterrupt = () => void stop("SIGINT").catch(reportShutdownFailure)
      const onTerminate = () => void stop("SIGTERM").catch(reportShutdownFailure)
      process.once("SIGINT", onInterrupt)
      process.once("SIGTERM", onTerminate)

      try {
        await telegram.start()
      } finally {
        process.removeListener("SIGINT", onInterrupt)
        process.removeListener("SIGTERM", onTerminate)
      }
    },
    () =>
      closeApplicationResources(
        [
          ...(closeRuntime
            ? [{ name: "runtime", close: closeRuntime }]
            : [
                { name: "github_worker", close: () => github?.close() },
                { name: "admin_server", close: () => adminServer?.stop() },
                { name: "sessions", close: () => sessions?.dispose() },
              ]),
          { name: "three_project_worker", close: () => projectWorker?.close() },
          { name: "three_project_store", close: () => projectStore?.close() },
          { name: "scene_store", close: () => scenes?.close() },
          { name: "audio", close: closeAudioTranscriber },
          { name: "github_auth", close: () => githubAuth?.close() },
          { name: "mcp", close: () => mcp?.close() },
          { name: "admin_store", close: () => adminStore?.close() },
        ],
        logger,
      ),
  )
}

/** Record application failures before the configured logger's final flush. */
export async function runApplicationLifecycle(
  logger: Logger,
  run: () => Promise<void>,
  close: () => Promise<void>,
): Promise<void> {
  let failed = false
  let failure: unknown
  logger.info("Starting application", { "event.name": "application.starting" })
  try {
    await run()
  } catch (error) {
    failed = true
    failure = error
    logger.error("Application failed", { "event.name": "application.failed", error })
  }
  try {
    await close()
  } catch (error) {
    if (!failed) {
      failed = true
      failure = error
    }
    logger.error("Application cleanup failed", {
      "event.name": "application.cleanup.failed",
      error,
    })
  }
  if (!failed) logger.info("Application stopped", { "event.name": "application.stopped" })
  try {
    await logger.shutdown?.()
  } catch (error) {
    // createLogger contains exporter failures; custom loggers must not replace the application error.
    logger.warn("Application telemetry shutdown failed", {
      "event.name": "application.telemetry.shutdown.failed",
      error,
    })
  }
  if (failed) throw failure
}

interface ApplicationResource {
  name: string
  close: () => void | Promise<void>
}

export async function closeApplicationResources(
  resources: readonly ApplicationResource[],
  logger?: Logger,
): Promise<void> {
  const failures: unknown[] = []
  for (const resource of resources) {
    try {
      await resource.close()
    } catch (error) {
      failures.push(error)
      logger?.error("Application resource cleanup failed", {
        "event.name": "application.resource.failed",
        "application.resource": resource.name,
        error,
      })
    }
  }
  if (failures.length) throw new AggregateError(failures, "Application cleanup failed")
}

type DocumentConverterFactory = (options: {
  timeoutMs: number
  maxMarkdownChars: number
  maxConcurrency: number
}) => Promise<DocumentConverter>

export async function createConfiguredDocumentConverter(
  settings: Pick<
    ReturnType<typeof loadSettings>,
    | "botDocumentInputEnabled"
    | "botDocumentConversionTimeoutSeconds"
    | "botDocumentMaxMarkdownChars"
    | "botDocumentMaxConcurrentConversions"
  >,
  create: DocumentConverterFactory = (options) => AnyDocConverter.create(options),
): Promise<DocumentConverter | undefined> {
  if (!settings.botDocumentInputEnabled) return undefined
  try {
    return await create({
      timeoutMs: Math.round(settings.botDocumentConversionTimeoutSeconds * 1_000),
      maxMarkdownChars: settings.botDocumentMaxMarkdownChars,
      maxConcurrency: settings.botDocumentMaxConcurrentConversions,
    })
  } catch (error) {
    throw new Error(
      "Document input is enabled, but the @firecrawl/anydoc native adapter could not load; install the package for this platform or use a supported deployment platform",
      { cause: error },
    )
  }
}
