import { once } from "node:events"
import { request } from "node:http"
import type { AddressInfo } from "node:net"
import path from "node:path"
import { crc32, deflateSync } from "node:zlib"
import { createThreeProjectDisplay } from "@narumitw/sumire-three-projects/display"
import { threeProjectLimits } from "@narumitw/sumire-three-projects/types"
import type { Transformer } from "grammy"
import type { InlineKeyboardMarkup, Update } from "grammy/types"
import { afterEach, expect, it, vi } from "vitest"
import { McpAdmin } from "../src/admin/mcp.js"
import { ChatSessionRegistry } from "../src/agent/session-registry.js"
import { loadSettings, sumireOriginSchema } from "../src/config/settings.js"
import { createTelegramAgentBot } from "../src/telegram/bot.js"
import { ThreeProjectStore } from "../src/three-projects/store.js"
import { threeProjectToolName } from "../src/three-projects/types.js"
import { TestAdminStore } from "./helpers/admin-store.js"
import { createPiFixture } from "./helpers/pi-fixture.js"
import { createTestSessionFactory } from "./helpers/session-factory.js"
import { createTelegramBotInfo } from "./helpers/telegram-bot-info.js"
import { telegramPayloadText } from "./helpers/telegram-payload.js"

const chat = { id: 123, type: "private", first_name: "Creator" } as const
const user = { id: chat.id, is_bot: false, first_name: "Creator" } as const
const owner = { userId: user.id, chatId: chat.id }
const botInfo = createTelegramBotInfo()
const SUMIRE_ORIGIN = "https://sumire.example.test:8443"
const close: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const stop of close.splice(0).reverse()) await stop()
})

function image({ width, height }: { width: number; height: number }) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  const chunk = (name: string, body: Buffer) => {
    const bytes = Buffer.alloc(body.length + 12)
    bytes.writeUInt32BE(body.length)
    bytes.write(name, 4)
    body.copy(bytes, 8)
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4)
    return bytes
  }
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.alloc((width + 1) * height))),
    chunk("IEND", Buffer.alloc(0)),
  ])
}

it("publishes only the confirmed build, updates the same site by reply, and withdraws all assets", async () => {
  const { admin, threeProjectsBaseDomain } = loadSettings({ BOT_ADMIN_ID: "7", SUMIRE_ORIGIN })
  const displayOrigin = sumireOriginSchema.parse(SUMIRE_ORIGIN)
  if (!threeProjectsBaseDomain || !displayOrigin) throw new Error("Missing project domain")
  const pi = await createPiFixture({ admin, threeProjectsBaseDomain })
  close.push(pi.cleanup)
  const control = new TestAdminStore(
    path.join(pi.root, "projects-admin.sqlite"),
    new Set([chat.id]),
    7,
  )
  close.push(() => control.close())
  const policy = control.snapshot().policy
  policy.tools = [threeProjectToolName]
  policy.models = ["openai/gpt-6.1-sol"]
  policy.model = "openai/gpt-6.1-sol"
  control.save(policy, 1, "7")
  control.applied(2, true)
  const publicPath = path.join(pi.root, "public-projects")
  const store = new ThreeProjectStore({
    database: path.join(pi.root, "projects.sqlite"),
    drafts: path.join(pi.root, "projects-drafts"),
    publicPath,
    baseDomain: threeProjectsBaseDomain,
  })
  close.push(() => store.close())
  const display = createThreeProjectDisplay({ publicPath, baseDomain: displayOrigin.baseDomain })
  display.listen(0, "127.0.0.1")
  await once(display, "listening")
  close.push(
    () =>
      new Promise<void>((resolve, reject) =>
        display.close((error) => (error ? reject(error) : resolve())),
      ),
  )
  const get = (hostname: string, resource: string) =>
    new Promise<{ status: number; body: string; redirect?: string }>((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: (display.address() as AddressInfo).port,
          path: resource,
          headers: { host: hostname },
        },
        (response) => {
          const chunks: Buffer[] = []
          response.on("data", (bytes) => chunks.push(Buffer.from(bytes)))
          response.on("error", reject)
          response.on("end", () =>
            resolve({
              status: response.statusCode ?? 0,
              body: Buffer.concat(chunks).toString(),
              redirect: response.headers.location,
            }),
          )
        },
      )
      req.on("error", reject)
      req.end()
    })
  const images = {
    desktop: image(threeProjectLimits.desktop),
    mobile: image(threeProjectLimits.mobile),
    browserVersion: "offline fixture",
  }
  let text = "original"
  const worker = {
    build: vi.fn(async () => ({
      ...images,
      files: [
        {
          path: "index.html",
          bytes: Buffer.from("<!doctype html><script type=module src='./view.js'></script>"),
        },
        { path: "view.js", bytes: Buffer.from(`console.log('${text}')`) },
      ],
    })),
    preview: vi.fn(async () => images),
  }
  const mcp = new McpAdmin(control, pi.settings.botWorkdir)
  close.push(() => mcp.close())
  const factory = await createTestSessionFactory(
    pi.settings,
    pi.logger,
    undefined,
    pi.modelRuntime,
    { store: control, mcp, projects: { store, worker } },
  )
  const registry = new ChatSessionRegistry(
    factory.create,
    pi.settings.botSessionLogDir,
    pi.logger,
    { control, replyTreeEnabled: true },
  )
  close.push(() => registry.dispose())
  const telegram = createTelegramAgentBot(
    { ...pi.settings, botToken: "offline-test-token" },
    registry,
    pi.logger,
    { control, botInfo, projectStore: store },
  )
  const buttons: Array<{ data: string; id: number }> = []
  let id = 500
  let sequence = 0
  let publication: string | undefined
  let failReceipt = false
  const transport: Transformer = async (_previous, method, payload) => {
    const data = payload as Record<string, unknown>
    const messageId = typeof data.message_id === "number" ? data.message_id : id++
    const text = telegramPayloadText(payload) ?? ""
    if (method === "sendMessage" && text.startsWith("作品已發布：")) {
      if (failReceipt) {
        failReceipt = false
        throw new Error("Synthetic Telegram delivery failure")
      }
      publication = text
    }
    const markup = data.reply_markup as InlineKeyboardMarkup | undefined
    const button = markup?.inline_keyboard[0]?.[0]
    if (method === "editMessageReplyMarkup" && button && "callback_data" in button) {
      buttons.push({ data: button.callback_data, id: messageId })
    }
    return {
      ok: true,
      result: {
        message_id: messageId,
        chat,
        from: botInfo,
        date: 1,
        text,
        rich_message: { blocks: [{ type: "paragraph", text }] },
      },
    } as never
  }
  telegram.bot.api.config.use(transport)
  const click = (button: { data: string; id: number }, messageId = button.id) => {
    const update: Update = {
      update_id: ++sequence,
      callback_query: {
        id: `click-${sequence}`,
        from: user,
        chat_instance: "private-fixture",
        data: button.data,
        message: { message_id: messageId, chat, from: botInfo, date: 1, text: "Project notice" },
      },
    }
    return telegram.bot.handleUpdate(update)
  }
  const submit = async (reply?: number) => {
    pi.enqueue(threeProjectToolName, { path: "demo" }, false)
    pi.enqueueAnswer("Private preview prepared. Review it in Telegram.")
    await telegram.bot.handleUpdate({
      update_id: ++sequence,
      message: {
        message_id: sequence,
        chat,
        from: user,
        date: 1,
        text: "Prepare my interactive project",
        ...(reply
          ? {
              reply_to_message: {
                message_id: reply,
                chat,
                from: botInfo,
                date: 1,
                text: "Project notice",
                reply_to_message: undefined,
              },
            }
          : {}),
      },
    })
    const button = buttons.findLast(({ data }) => data.startsWith("three:confirm:"))
    if (!button) throw new Error("Missing project confirmation")
    return button
  }
  const first = await submit()
  const target = store.target(owner, first.id)
  if (!target) throw new Error("Project is not bound to its preview")
  const host = `${target.projectId}.sumire.example.test`
  expect(await get(host, "/")).toMatchObject({ status: 404 })
  await click(first, first.id + 9000)
  expect(await get(host, "/")).toMatchObject({ status: 404 })
  text = "changed without confirmation"
  failReceipt = true
  await click(first)
  expect(await get(host, "/v/1/view.js")).toMatchObject({
    status: 200,
    body: "console.log('original')",
  })
  expect(buttons.some(({ data }) => data.startsWith("three:withdraw:"))).toBe(false)
  await click(first)
  expect(await get("sumire.example.test", "/")).toMatchObject({ status: 404 })
  expect(await get(host, "/")).toMatchObject({ status: 302, redirect: "/v/1/index.html" })
  expect(publication).toContain(`https://${host}/`)
  const firstPublication = buttons.at(-1)
  if (!firstPublication) throw new Error("Missing publication notice")
  text = "updated"
  const second = await submit(firstPublication.id)
  expect(store.target(owner, second.id)?.projectId).toBe(target.projectId)
  expect(await get(host, "/")).toMatchObject({ status: 302, redirect: "/v/1/index.html" })
  await click(second)
  expect(await get(host, "/")).toMatchObject({ status: 302, redirect: "/v/2/index.html" })
  expect(await get(host, "/v/2/view.js")).toMatchObject({
    status: 200,
    body: "console.log('updated')",
  })
  expect(await get(host, "/v/1/view.js")).toMatchObject({ status: 404 })
  const lastPublication = buttons.at(-1)
  if (!lastPublication) throw new Error("Missing updated publication notice")
  await click(lastPublication)
  expect(await get(host, "/")).toMatchObject({ status: 404 })
  expect(await get(host, "/v/2/view.js")).toMatchObject({ status: 404 })
  expect(worker.build).toHaveBeenCalledTimes(2)
})
