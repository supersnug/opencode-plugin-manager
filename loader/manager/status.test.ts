import { expect, test } from "bun:test"
import { createMessaging, type Json, type Messaging, type Peer } from "../messaging"
import { localPair } from "../messaging-link"
import { loadManagerStatus, registerManagerStatus } from "./status"

const action = "manager.status.read"
const recipient = { kind: "manager", name: "service-status" }

function network() {
  let attach!: (peer: Peer) => void
  const service = createMessaging({ target: "service", onTerminal(fn) { attach = fn } })
  function terminal() {
    const [router, peer] = localPair()
    attach(router)
    let select!: (session: string | undefined) => void
    const api = createMessaging({ target: "terminal", peer, onSession(fn) { select = fn } })
    return { api, select, close: peer.close }
  }
  return { service, terminal }
}

test("reads service process status and the live terminal foreground snapshot", async () => {
  const { service, terminal } = network()
  const first = terminal(), second = terminal(), idle = terminal()
  const dispose = registerManagerStatus(service)
  first.select("same-session")
  second.select("same-session")
  const decoy = second.api.bind(recipient)
  decoy.onRequest(action, () => { throw Error("terminal handler must not run") })

  const earliest = process.uptime()
  const status = await loadManagerStatus(first.api)
  expect(status.service.pid).toBe(process.pid)
  expect(status.service.uptimeSeconds).toBeGreaterThanOrEqual(earliest)
  expect(status.service.uptimeSeconds).toBeLessThanOrEqual(process.uptime())
  expect(status.terminals.map((terminal) => terminal.session)).toEqual(["same-session", "same-session", null])
  expect(new Set(status.terminals.map((terminal) => terminal.id)).size).toBe(3)

  first.select("next-session")
  second.close()
  const refreshed = await loadManagerStatus(first.api)
  expect(refreshed.terminals).toEqual([
    { id: status.terminals[0]!.id, session: "next-session" },
    { id: status.terminals[2]!.id, session: null },
  ])
  dispose()
  first.close()
  idle.close()
})

test("refresh sends one empty request from a terminal and disposes its binding on success and failure", async () => {
  const { service, terminal } = network()
  const client = terminal()
  const calls: Array<{ data: Json; from: unknown }> = []
  const receiver = service.bind(recipient)
  receiver.onRequest(action, (data, from) => {
    calls.push({ data, from })
    return { pid: 42, uptimeSeconds: 1.25 }
  })
  const disposals: string[] = []
  const api: Messaging = {
    ...client.api,
    bind(identity) {
      const binding = client.api.bind(identity)
      return { ...binding, dispose() { disposals.push("disposed"); binding.dispose() } }
    },
  }
  expect((await loadManagerStatus(api)).service).toEqual({ pid: 42, uptimeSeconds: 1.25 })
  expect(calls).toEqual([{
    data: null,
    from: { target: "terminal", recipient: { kind: "manager", name: "terminal-status" } },
  }])
  expect(disposals).toHaveLength(1)
  receiver.dispose()
  await expect(loadManagerStatus(api)).rejects.toMatchObject({ message: "Service unavailable" })
  expect(disposals).toHaveLength(2)
  client.close()
})

test("duplicate registrations fail; idempotent cleanup restores access and then removes status", async () => {
  const { service, terminal } = network()
  const client = terminal()
  const disposeFirst = registerManagerStatus(service)
  const disposeSecond = registerManagerStatus(service)
  await expect(loadManagerStatus(client.api)).rejects.toMatchObject({ message: "Service unavailable" })
  disposeSecond()
  disposeSecond()
  expect((await loadManagerStatus(client.api)).service.pid).toBe(process.pid)
  disposeFirst()
  await expect(loadManagerStatus(client.api)).rejects.toMatchObject({ message: "Service unavailable" })
  client.close()
})

test("rejects malformed service replies and suppresses raw handler errors", async () => {
  const { service, terminal } = network()
  const client = terminal()
  const receiver = service.bind(recipient)
  const replies: Json[] = [
    null,
    { pid: 42 },
    { pid: "42", uptimeSeconds: 1 },
    { pid: 0, uptimeSeconds: 1 },
    { pid: 42.5, uptimeSeconds: 1 },
    { pid: Number.MAX_SAFE_INTEGER + 1, uptimeSeconds: 1 },
    { pid: 42, uptimeSeconds: "1" },
    { pid: 42, uptimeSeconds: -1 },
    { pid: 42, uptimeSeconds: 1, token: "private-credential" },
  ]
  for (const reply of replies) {
    const off = receiver.onRequest(action, () => reply)
    await expect(loadManagerStatus(client.api)).rejects.toMatchObject({ message: "Service unavailable" })
    off()
  }
  receiver.onRequest(action, () => { throw Error("private handler failure") })
  const error = await loadManagerStatus(client.api).catch((failure: unknown) => failure)
  expect(error).toMatchObject({ message: "Service unavailable" })
  expect(error).not.toHaveProperty("cause")
  receiver.dispose()
  client.close()
})

test("a hung request times out without replay and a later refresh can succeed", async () => {
  const { service, terminal } = network()
  const client = terminal()
  const receiver = service.bind(recipient)
  let calls = 0
  const off = receiver.onRequest(action, () => { calls++; return new Promise<never>(() => {}) })
  await expect(loadManagerStatus(client.api)).rejects.toMatchObject({ message: "Service unavailable" })
  expect(calls).toBe(1)
  off()
  receiver.dispose()
  const dispose = registerManagerStatus(service)
  expect((await loadManagerStatus(client.api)).service.pid).toBe(process.pid)
  dispose()
  client.close()
}, 4_000)

test("a disconnect between status and discovery fails the refresh without returning a partial snapshot", async () => {
  const { service, terminal } = network()
  const client = terminal()
  const dispose = registerManagerStatus(service)
  const api: Messaging = {
    ...client.api,
    discover() {
      client.close()
      return client.api.discover()
    },
  }
  await expect(loadManagerStatus(api)).rejects.toMatchObject({ message: "Service unavailable" })
  dispose()
})
