import { describe, expect, test } from "bun:test"
import {
  bootstrap, createMessaging, getMessaging, MessagingError,
  type Json, type MessagingHost, type Peer, type Recipient, type Route,
} from "../loader"

// Ordered but asynchronous, like the core transport. Buffer until a listener takes ownership.
function wire(): [Peer, Peer] {
  const boxes = [[], []] as [string[], string[]]
  const listeners = new Map<number, (frame: string) => void>()
  const closed = new Set<() => void>()
  let open = true
  const flush = (i: 0 | 1) => queueMicrotask(() => {
    while (open && boxes[i].length && listeners.has(i)) listeners.get(i)!(boxes[i].shift()!)
  })
  function endpoint(i: 0 | 1): Peer {
    const other = i === 0 ? 1 : 0
    return {
      send(frame) {
        if (!open) throw Error("closed")
        boxes[other].push(frame)
        flush(other)
      },
      onMessage(fn) { listeners.set(i, fn); flush(i); return () => { listeners.delete(i) } },
      onClose(fn) { if (open) closed.add(fn); else fn(); return () => { closed.delete(fn) } },
      close() {
        if (!open) return
        open = false
        for (const fn of closed) fn()
        closed.clear()
      },
    }
  }
  return [endpoint(0), endpoint(1)]
}
function network() {
  let attach!: (peer: Peer) => void
  const service = createMessaging({ target: "service", onTerminal(fn) { attach = fn } })
  function terminal() {
    const [router, peer] = wire()
    attach(router)
    let select!: (session: string | undefined) => void
    const api = createMessaging({ target: "terminal", peer, onSession(fn) { select = fn; fn(undefined) } })
    return { api, select, close: peer.close }
  }
  return { service, terminal, attach }
}
const plugin = { kind: "xplugin", name: "notes" }
const tool = { kind: "xtool", name: "ask-notes" }
const patch = { patch: "notes", function: "paint" }
const all: Route = { scope: "all", to: "all" }
const never = () => new Promise<never>(() => {})

describe("managed messaging", () => {
  test("the loader stages setup; importing it alone does not activate messaging", async () => {
    let setup!: (host: MessagingHost) => void
    bootstrap({ registerMessaging(fn) { setup = fn } })
    expect(getMessaging).toThrow(MessagingError)
    setup({ target: "service", onTerminal() {} })
    expect(await getMessaging().discover()).toEqual([])
  })

  test("discovery tracks live peers, only their selected session, and stable non-routable IDs", async () => {
    const net = network(), a = net.terminal(), b = net.terminal()
    const first = await a.api.discover()
    expect(first.map((x) => x.session)).toEqual([null, null])
    expect(first[0]!.id).not.toBe(first[1]!.id)
    a.select("one"); b.select("two")
    expect(await b.api.discover()).toEqual([{ ...first[0]!, session: "one" }, { ...first[1]!, session: "two" }])
    a.select(undefined)
    b.close()
    await a.api.discover() // barrier on a's ordered link
    expect(await net.service.discover()).toEqual([first[0]!])
    const sender = a.api.bind(tool)
    await expect(sender.signal("ping", { ...all, scope: { id: first[0]!.id } } as unknown as Route, null))
      .rejects.toMatchObject({ code: "invalid" })
  })

  test("direct xtool → xplugin request; process and logical sender are bound independently", async () => {
    const net = network(), a = net.terminal()
    const source = { ...tool }
    const caller = a.api.bind(source), receiver = net.service.bind(plugin)
    source.name = "renamed"
    receiver.onRequest("echo", (data, from) => ({ data, from }))
    await expect(caller.request("echo", { scope: "service", to: plugin }, { hello: "世界" })).resolves.toEqual({
      data: { hello: "世界" }, from: { target: "terminal", recipient: tool },
    })
    const self = net.service.bind(patch)
    await expect(self.request("echo", { scope: "current", to: { kind: "xplugin" } }, null)).resolves.toEqual({
      data: null, from: { target: "service", recipient: patch },
    })
    await expect(caller.request("echo", { scope: "current", to: plugin }, null)).rejects.toMatchObject({ code: "missing" })
  })

  test("signal dispatch selects by process, foreground session, recipient, and subscribed action", async () => {
    const net = network(), a = net.terminal(), b = net.terminal()
    const hits: string[] = []
    const caller = a.api.bind(tool)
    const add = (api: typeof a.api, who: Recipient, tag: string) =>
      api.bind(who).onSignal("paint", async () => { hits.push(tag); await never() })
    add(a.api, patch, "a"); add(b.api, patch, "b")
    add(a.api, { ...patch, function: "other" }, "other")
    add(b.api, plugin, "plugin"); add(net.service, patch, "service")
    b.api.bind(patch).onSignal("different", () => { throw Error("unexpected") })
    b.api.bind(patch).onRequest("paint", () => { throw Error("unexpected") })
    a.select("one"); b.select("one")
    await b.api.discover()
    async function sent(route: Route, expected: string[]) {
      hits.length = 0
      expect(await caller.signal("paint", route, null)).toBe(expected.length)
      expect(hits.sort()).toEqual(expected.sort())
    }
    await sent({ scope: { session: "one" }, to: patch }, ["a", "b"])
    b.select("two")
    await b.api.discover()
    await sent({ scope: { session: "one" }, to: { patch: "notes" } }, ["a", "other"])
    await sent({ scope: "current", to: "all" }, ["a", "other"])
    await sent({ scope: "terminals", to: { kind: "xplugin" } }, ["plugin"])
    await sent(all, ["a", "b", "other", "plugin", "service"])
    await expect(caller.signal("absent", all, null)).rejects.toMatchObject({ code: "missing" })
  })

  test("ambiguity does not invoke either handler; unsubscribe and dispose remove registrations", async () => {
    const net = network(), a = net.terminal()
    const client = net.service.bind(tool), actor = a.api.bind(plugin)
    let invoked = 0
    actor.onRequest("count", () => ++invoked)
    const off = actor.onRequest("count", () => ++invoked)
    await a.api.discover()
    await expect(client.request("count", all, null)).rejects.toMatchObject({ code: "ambiguous" })
    expect(invoked).toBe(0)
    off(); off()
    await a.api.discover()
    expect(await client.request("count", all, null)).toBe(1)
    actor.dispose(); actor.dispose()
    await a.api.discover()
    await expect(client.request("count", all, null)).rejects.toMatchObject({ code: "missing" })
    await expect(actor.request("count", all, null)).rejects.toMatchObject({ code: "disconnected" })
  })

  test("a foreground switch overtaking delivery skips both signal and request without rerouting", async () => {
    const net = network()
    const [router, peer] = wire()
    net.attach(router)
    let select!: (s: string | undefined) => void
    let hold: ((deliver: () => void) => void) | undefined
    const api = createMessaging({
      target: "terminal",
      peer: { ...peer, onMessage: (fn) => peer.onMessage((msg) => hold ? hold(() => fn(msg)) : fn(msg)) },
      onSession(fn) { select = fn; fn(undefined) },
    })
    const actor = api.bind(plugin), caller = net.service.bind(tool)
    let calls = 0
    actor.onSignal("focus", () => { calls++ })
    actor.onRequest("focus", () => ++calls)
    const target = { scope: { session: "one" }, to: plugin }
    for (const mode of ["signal", "request"] as const) {
      select("one")
      await api.discover()
      const arrival = Promise.withResolvers<() => void>()
      hold = arrival.resolve
      const result = caller[mode]("focus", target, null)
      const deliver = await arrival.promise
      hold = undefined
      select("two")
      deliver()
      if (mode === "signal") expect(await result).toBe(1) // routed before navigation; intentionally not executed
      else await expect(result).rejects.toMatchObject({ code: "missing", message: "Target session left foreground" })
      expect(calls).toBe(0)
    }
    expect(await caller.request("focus", { scope: "terminals", to: plugin }, null)).toBe(1)
  })

  test("errors, timeout, late replies, and lost handlers do not replay or contaminate later requests", async () => {
    const net = network(), a = net.terminal(), b = net.terminal()
    const caller = a.api.bind(tool), actor = b.api.bind(plugin)
    let invoked = 0, finish!: (v: Json) => void
    actor.onRequest("late", () => { invoked++; return new Promise((resolve) => { finish = resolve }) })
    actor.onRequest("fail", () => { throw Error("rejected by notes") })
    const started = Promise.withResolvers<void>()
    actor.onRequest("hang", () => { started.resolve(); return never() })
    await b.api.discover()
    await expect(caller.request("late", all, null, 15)).rejects.toMatchObject({ code: "timeout" })
    finish("late")
    await expect(caller.request("fail", all, null)).rejects.toMatchObject({ code: "handler", message: "rejected by notes" })
    expect(invoked).toBe(1)
    const inflight = caller.request("hang", all, null)
    await started.promise
    b.close()
    await expect(inflight).rejects.toMatchObject({ code: "disconnected" })
    await expect(caller.request("hang", all, null)).rejects.toMatchObject({ code: "missing" })
    await expect(b.api.discover()).rejects.toMatchObject({ code: "disconnected" })
  })

  test("local and remote calls enforce the same JSON, reserved name and duration boundaries", async () => {
    const net = network(), a = net.terminal()
    const actor = net.service.bind(plugin)
    actor.onRequest("value", (v) => { if (typeof v === "object" && v !== null) Object.assign(v, { changed: true }); return v })
    actor.onRequest("bad", () => new Date() as unknown as Json)
    for (const api of [net.service, a.api]) {
      const caller = api.bind(tool)
      const cycle: Json[] = []; cycle.push(cycle)
      for (const invalid of [undefined, NaN, Infinity, { a: undefined }, [Symbol()], cycle, new Date(), Array(3), 1n]) {
        await expect(caller.request("value", all, invalid as Json)).rejects.toMatchObject({ code: "invalid" })
      }
      expect(() => caller.onSignal("opm.reload", () => {})).toThrow(MessagingError)
      await expect(caller.signal("opm.reload", all, null)).rejects.toMatchObject({ code: "invalid" })
      await expect(caller.request("value", all, null, 30_001)).rejects.toMatchObject({ code: "invalid" })
      await expect(caller.request("bad", all, null)).rejects.toMatchObject({ code: "invalid" })
      const data = { changed: false }
      expect(await caller.request("value", all, data)).toEqual({ changed: true })
      expect(data.changed).toBe(false)
    }
  })

  test("malformed frames and caller-supplied process claims drop only the offending peer", async () => {
    const net = network()
    const good = net.terminal()
    const initial = await good.api.discover()
    for (const frame of ['{', '{"notify":{"session":"s","target":"service"}}',
      '{"call":1,"body":{"mode":"request","owner":1,"route":{"scope":"service","to":"all"},"name":"ping","ms":10,"data":null}}']) {
      const [server, client] = wire()
      net.attach(server)
      const closed = Promise.withResolvers<void>()
      client.onClose(closed.resolve)
      client.send(frame)
      await closed.promise
      expect(await net.service.discover()).toEqual(initial)
    }
  })
})
