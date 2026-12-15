import { GrammyError } from "grammy"
import { expect, it, vi } from "vitest"
import { approvedStore, TestAdminStore } from "./helpers/admin-store.js"
import { testTransport, update } from "./helpers/telegram-transport.js"

it("keeps the bot alive across switches, sharing subscriptions and receipts between transports", async () => {
  const store = approvedStore([42])
  const { transport, register, remove, poll, handle, secret } = testTransport(
    store,
    undefined,
    true,
  )
  const ended = vi.fn()
  const lifetime = transport.wait().then(ended)
  poll.mockResolvedValueOnce([update(1)])
  await transport.start()
  await vi.waitFor(() => expect(poll).toHaveBeenCalledTimes(2))
  expect(remove).toHaveBeenCalledWith({ drop_pending_updates: false }, expect.anything())
  expect(transport.status().active).toBe("polling")
  const previous = poll.mock.calls[1]?.[1]
  expect(previous?.aborted).toBe(false)
  await transport.change("webhook", "polling", "7")
  expect(previous?.aborted).toBe(true)
  expect(register).toHaveBeenCalledExactlyOnceWith(
    "https://admin.example.test/telegram/webhook",
    {
      secret_token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      allowed_updates: ["message", "callback_query", "channel_post"],
      drop_pending_updates: false,
      max_connections: 1,
    },
    expect.anything(),
  )
  await transport.receive(secret(), async () => update(1))
  await transport.receive(secret(), async () => update(2))
  await vi.waitFor(() => expect(handle).toHaveBeenCalledTimes(2))
  poll.mockResolvedValueOnce([update(2), update(3)])
  await transport.change("polling", "webhook", "7")
  await vi.waitFor(() => expect(handle).toHaveBeenCalledTimes(3))
  expect(handle.mock.calls.map(([entry]) => entry.update_id)).toEqual([1, 2, 3])
  expect(remove).toHaveBeenCalledTimes(2)
  expect(ended).not.toHaveBeenCalled()
  expect(store.snapshot().revision).toBe(1)
  expect(store.listAudit(0, { operation: "telegram.transport.change" })).toMatchObject([
    { actor: "7", target: "polling", outcome: "saved" },
    { actor: "7", target: "webhook", outcome: "saved" },
  ])
  await transport.stop()
  await lifetime
})

it("restores the selected mode and queued updates after a restart, rotating the secret and isolating bot IDs", async () => {
  const store = approvedStore([42])
  const first = testTransport(store)
  await first.transport.start()
  await first.transport.change("webhook", "polling", "7")
  const old = first.secret()
  await first.transport.receive(old, async () => update(1))
  await first.transport.stop()
  expect(first.handle).not.toHaveBeenCalled()
  store.close()
  const reopened = new TestAdminStore(store.file, new Set())
  const other = testTransport(reopened, undefined, false, 777)
  await other.transport.start()
  expect(other.transport.status().active).toBe("polling")
  await other.transport.stop()
  const restarted = testTransport(reopened)
  await restarted.transport.start()
  expect(restarted.poll).not.toHaveBeenCalled()
  expect(restarted.register.mock.calls[0]?.[1]?.allowed_updates).toEqual([
    "message",
    "callback_query",
  ])
  expect(restarted.secret()).not.toBe(old)
  await expect(restarted.transport.receive(old, async () => update(1))).rejects.toMatchObject({
    status: 403,
  })
  await restarted.transport.receive(restarted.secret(), async () => update(1))
  await vi.waitFor(() => expect(restarted.handle).toHaveBeenCalledExactlyOnceWith(update(1)))
  expect(reopened.db.prepare("SELECT payload FROM telegram_updates").get()?.payload).toBeNull()
  await restarted.transport.stop()
})

it.each(["http://localhost:17465", "https://admin.example.test:17465"])(
  "disallows webhook on %s without stopping polling",
  async (origin) => {
    const { transport, register } = testTransport(approvedStore([]), origin)
    await transport.start()
    expect(transport.status().webhookUrl).toBeNull()
    await expect(transport.change("webhook", "polling", "7")).rejects.toMatchObject({ status: 400 })
    expect(transport.status().active).toBe("polling")
    expect(register).not.toHaveBeenCalled()
    await transport.stop()
  },
)

it("reconciles uncertain Telegram failures and allows repair when both attempts fail", async () => {
  const store = approvedStore([])
  const { transport, register, remove, logger } = testTransport(store)
  await transport.start()
  const upstream = new Error("secret fixture")
  register.mockRejectedValueOnce(upstream)
  await expect(transport.change("webhook", "polling", "7")).rejects.toMatchObject({ status: 502 })
  expect(transport.status()).toMatchObject({ mode: "polling", active: "polling" })
  expect(remove).toHaveBeenCalledTimes(2)
  await transport.change("webhook", "polling", "7")
  remove.mockRejectedValueOnce(upstream)
  await expect(transport.change("polling", "webhook", "7")).rejects.toMatchObject({ status: 502 })
  expect(transport.status()).toMatchObject({ mode: "webhook", active: "webhook" })
  remove.mockRejectedValueOnce(upstream)
  register.mockRejectedValueOnce(upstream)
  await expect(transport.change("polling", "webhook", "7")).rejects.toMatchObject({ status: 502 })
  expect(transport.status()).toMatchObject({ mode: "webhook", active: null })
  expect(store.listAudit(0)[0]).toMatchObject({ outcome: "failed", target: "polling" })
  expect(JSON.stringify([logger.error.mock.calls, store.listAudit(0)])).not.toContain(
    "secret fixture",
  )
  await transport.change("webhook", "webhook", "7")
  expect(transport.status().active).toBe("webhook")
  await transport.stop()
})

it("rejects concurrent switches and does not restart intake during shutdown", async () => {
  const { transport, register, poll } = testTransport(approvedStore([]))
  await transport.start()
  let finish!: () => void
  register.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(true)
      }),
  )
  const changing = transport.change("webhook", "polling", "7")
  await vi.waitFor(() => expect(register).toHaveBeenCalledOnce())
  await expect(transport.change("webhook", "polling", "7")).rejects.toMatchObject({ status: 409 })
  const stopping = transport.stop()
  finish()
  await expect(changing).rejects.toMatchObject({ status: 502 })
  await stopping
  expect(transport.status().active).toBeNull()
  expect(poll).toHaveBeenCalledOnce()
})

it("checks mode again after a slow webhook body and resumes polling on a saved webhook without HTTPS", async () => {
  const store = approvedStore([])
  const { transport, secret, handle } = testTransport(store)
  await transport.start()
  await transport.change("webhook", "polling", "7")
  const receive = transport.receive(secret(), async () => {
    await transport.change("polling", "webhook", "7")
    return update(42)
  })
  await expect(receive).rejects.toMatchObject({ status: 503 })
  expect(handle).not.toHaveBeenCalled()
  await transport.change("webhook", "polling", "7")
  await transport.stop()
  const local = testTransport(store, "http://localhost:17465")
  await local.transport.start()
  expect(local.transport.status()).toMatchObject({
    mode: "webhook",
    active: null,
    webhookUrl: null,
  })
  await local.transport.change("polling", "webhook", "7")
  expect(local.transport.status().active).toBe("polling")
  await local.transport.stop()
})

it("acknowledges durably before middleware, limits concurrency and asks Telegram to retry overflow", async () => {
  const store = approvedStore([])
  const { transport, secret, handle } = testTransport(store)
  await transport.start()
  await transport.change("webhook", "polling", "7")
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  handle.mockReturnValue(pending)
  const post = (id: number) => transport.receive(secret(), async () => update(id))
  try {
    for (let id = 1; id <= 128; id++) await post(id)
    expect(handle).not.toHaveBeenCalled()
    expect(
      store.db.prepare("SELECT count(*) AS n FROM telegram_updates WHERE payload IS NOT NULL").get()
        ?.n,
    ).toBe(128)
    await expect(post(128)).resolves.toBeUndefined()
    await expect(post(129)).rejects.toMatchObject({ status: 503 })
    await vi.waitFor(() => expect(handle).toHaveBeenCalledTimes(16))
    await post(129)
    await post(1)
    release()
    await vi.waitFor(() => expect(handle).toHaveBeenCalledTimes(129))
    expect(handle.mock.calls.at(-1)?.[0]).toEqual(update(129))
  } finally {
    release()
    await transport.stop()
  }
})

it("waits for all active webhook handlers on shutdown but leaves queued updates for restart", async () => {
  const store = approvedStore([])
  const { transport, secret, handle, logger } = testTransport(store)
  await transport.start()
  await transport.change("webhook", "polling", "7")
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  const events: string[] = []
  handle
    .mockImplementationOnce(async () => {
      await pending
      events.push("delivery recorded")
    })
    .mockRejectedValueOnce(new Error("handler failed"))
  await transport.receive(secret(), async () => update(1))
  await transport.receive(secret(), async () => update(2))
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(handle).toHaveBeenCalledTimes(2)
  expect(logger.error).toHaveBeenCalledOnce()
  await transport.receive(secret(), async () => update(3))
  const lifetime = transport.wait().then(() => events.push("ended"))
  const stopping = transport.stop().then(() => events.push("stopped"))
  try {
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(events).toEqual([])
  } finally {
    release()
    await Promise.all([stopping, lifetime])
  }
  expect(events[0]).toBe("delivery recorded")
  expect(handle).toHaveBeenCalledTimes(2)
  expect(
    store.db.prepare("SELECT update_id FROM telegram_updates WHERE payload IS NOT NULL").all(),
  ).toEqual([{ update_id: 3 }])
})

it("propagates fatal runner errors to the application even after a switch", async () => {
  const { transport, poll } = testTransport(approvedStore([]))
  await transport.start()
  await transport.change("webhook", "polling", "7")
  const failure = new GrammyError(
    "conflict",
    { ok: false, error_code: 409, description: "Conflict" },
    "getUpdates",
    {},
  )
  poll.mockRejectedValueOnce(failure)
  await transport.change("polling", "webhook", "7")
  await expect(transport.wait()).rejects.toBe(failure)
  await transport.stop()
})
