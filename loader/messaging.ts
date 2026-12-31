import { id, Link, localPair } from "./messaging-link"
import { createRouter } from "./messaging-router"
import {
  action, check, DEFAULT_MS, duration, fields, json, label, MessagingError, recipient, route,
  type Messaging, type MessagingHost, type RequestHandler, type Route, type SignalHandler, type Terminal,
} from "./messaging-types"

export { MessagingError } from "./messaging-types"
export type {
  BoundMessaging, Json, Messaging, MessagingErrorCode, MessagingHost, Peer, Recipient, RequestHandler,
  Route, Scope, Selector, Sender, SignalHandler, Terminal,
} from "./messaging-types"

/** Instantiate inside the managed setup callback, once per process. `host` is supplied by core. */
export function createMessaging(host: MessagingHost): Messaging {
  const peer = (() => {
    if (host.target === "terminal") return host.peer
    const attach = createRouter()
    const [router, client] = localPair()
    attach(router, "service")
    host.onTerminal((terminal) => attach(terminal, "terminal"))
    return client
  })()
  const link = new Link(peer)
  let sequence = 0
  let foreground: string | undefined
  const handlers = new Map<number, { owner: number; mode: "request" | "signal"; fn: RequestHandler | SignalHandler }>()
  link.signal.addEventListener("abort", () => handlers.clear(), { once: true })
  link.start((msg, ask) => {
    check(fields(msg, "sub", "from", "data", "session") && id(msg.sub) &&
      (msg.session === null || (host.target === "terminal" && label(msg.session))) && fields(msg.from, "target", "recipient") &&
      (msg.from.target === "service" || msg.from.target === "terminal") && recipient(msg.from.recipient))
    const sub = handlers.get(msg.sub)
    if (!sub) {
      // A local unsubscribe may cross a delivery already queued by the router.
      if (ask) throw new MessagingError("missing")
      return
    }
    check(ask === (sub.mode === "request"))
    const sender = { target: msg.from.target, recipient: msg.from.recipient } as const
    const data = json(msg.data)
    const invoke = Promise.resolve().then(async () => {
      // Navigation may have overtaken the service's foreground snapshot while this frame was in flight.
      if (msg.session !== null && msg.session !== foreground) throw new MessagingError("missing", "Target session left foreground")
      try {
        return await sub.fn(data, sender)
      } catch (e) {
        throw new MessagingError("handler", e instanceof Error ? e.message : String(e))
      }
    })
    if (!ask) {
      void invoke.catch(() => {}) // A signal is one-way; subscriber failures are not replies.
      return
    }
    return invoke.then(json)
  })
  if (host.target === "terminal") host.onSession((session) => {
    if (link.signal.aborted) return
    check(session === undefined || label(session))
    foreground = session
    link.notify({ session: session ?? null })
  })
  return {
    async discover() {
      const rows = await link.call("discover", DEFAULT_MS)
      check(Array.isArray(rows) && rows.every((r): r is Terminal =>
        fields(r, "id", "session") && label(r.id) && (r.session === null || label(r.session))))
      return rows
    },
    bind(identity) {
      const address = json(identity)
      check(recipient(address), "Expected a concrete recipient")
      const owner = ++sequence
      link.notify({ bind: owner, recipient: address })
      let disposed = false
      function live() {
        if (disposed || link.signal.aborted) throw new MessagingError("disconnected")
      }
      function subscribe(mode: "signal" | "request", name: string, fn: RequestHandler | SignalHandler) {
        live()
        check(action(name) && typeof fn === "function", "Invalid action or handler")
        const sub = ++sequence
        handlers.set(sub, { owner, mode, fn })
        link.notify({ sub, owner, mode, name })
        return () => {
          if (handlers.delete(sub)) link.notify({ off: sub })
        }
      }
      async function dispatch(mode: "request" | "signal", name: string, destination: Route, payload: unknown, ms: number) {
        live()
        const dest = json(destination)
        check(action(name) && route(dest) && duration(ms), "Invalid action, route or timeout")
        return link.call({ owner, mode, name, route: dest, data: json(payload), ms }, ms)
      }
      return {
        onSignal: (name, fn) => subscribe("signal", name, fn),
        onRequest: (name, fn) => subscribe("request", name, fn),
        async signal(name, route, data) {
          const count = await dispatch("signal", name, route, data, DEFAULT_MS)
          check(id(count))
          return count
        },
        request: (name, route, data, ms = DEFAULT_MS) => dispatch("request", name, route, data, ms).then(json),
        dispose() {
          if (disposed) return
          disposed = true
          for (const [key, sub] of handlers) if (sub.owner === owner) handlers.delete(key)
          if (!link.signal.aborted) link.notify({ dispose: owner })
        },
      }
    },
  }
}
