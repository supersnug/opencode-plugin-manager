import { id, Link } from "./messaging-link"
import {
  action, check, duration, fields, json, label, matches, MessagingError, recipient, route,
  type Peer, type Recipient, type Scope, type Sender,
} from "./messaging-types"

type Registration = { owner: number; name: string; mode: "signal" | "request" }
type Process = {
  link: Link
  target: Sender["target"]
  terminalID: string
  session: string | null
  bindings: Map<number, Recipient>
  handlers: Map<number, Registration>
}
function inScope(scope: Scope, caller: Process, candidate: Process) {
  if (scope === "current") return caller === candidate
  if (scope === "all") return true
  if (scope === "service") return candidate.target === "service"
  return candidate.target === "terminal" && (scope === "terminals" || candidate.session === scope.session)
}

export function createRouter() {
  const active = new Set<Process>()
  return (peer: Peer, target: Sender["target"]) => {
    const p: Process = {
      link: new Link(peer), target, terminalID: crypto.randomUUID(), session: null, bindings: new Map(), handlers: new Map(),
    }
    active.add(p)
    p.link.signal.addEventListener("abort", () => {
      active.delete(p)
      p.bindings.clear()
      p.handlers.clear()
    }, { once: true })
    p.link.start((msg, ask) => {
      if (!ask) {
        if (fields(msg, "session")) {
          check(target === "terminal" && (msg.session === null || label(msg.session)))
          p.session = msg.session
          return
        }
        if (fields(msg, "bind", "recipient")) {
          check(id(msg.bind) && !p.bindings.has(msg.bind) && recipient(msg.recipient))
          p.bindings.set(msg.bind, msg.recipient)
          return
        }
        if (fields(msg, "dispose")) {
          check(id(msg.dispose) && p.bindings.delete(msg.dispose))
          for (const [key, sub] of p.handlers) if (sub.owner === msg.dispose) p.handlers.delete(key)
          return
        }
        if (fields(msg, "off")) {
          check(id(msg.off) && p.handlers.delete(msg.off))
          return
        }
        check(fields(msg, "sub", "owner", "mode", "name") && id(msg.sub) && !p.handlers.has(msg.sub) &&
          id(msg.owner) && p.bindings.has(msg.owner) && (msg.mode === "request" || msg.mode === "signal") && action(msg.name))
        p.handlers.set(msg.sub, { owner: msg.owner, mode: msg.mode, name: msg.name })
        return
      }
      if (msg === "discover") {
        return [...active].filter((x) => x.target === "terminal").map((x) => ({ id: x.terminalID, session: x.session }))
      }
      check(fields(msg, "mode", "owner", "name", "route", "data", "ms") && id(msg.owner) &&
        (msg.mode === "request" || msg.mode === "signal") && action(msg.name) && route(msg.route) && duration(msg.ms))
      const source = p.bindings.get(msg.owner)
      check(source)
      const data = json(msg.data)
      const recipients: { process: Process; sub: number }[] = []
      for (const process of active) {
        if (!inScope(msg.route.scope, p, process)) continue
        for (const [sub, reg] of process.handlers) {
          if (reg.mode === msg.mode && reg.name === msg.name && matches(msg.route.to, process.bindings.get(reg.owner)!))
            recipients.push({ process, sub })
        }
      }
      if (!recipients.length) throw new MessagingError("missing", "No matching handler")
      const from: Sender = { target: p.target, recipient: source }
      const session = typeof msg.route.scope === "object" ? msg.route.scope.session : null
      if (msg.mode === "request") {
        if (recipients.length !== 1) throw new MessagingError("ambiguous", "Multiple matching request handlers")
        const { process, sub } = recipients[0]!
        return process.link.call({ sub, data, from, session }, msg.ms, p.link.signal).then(json)
      }
      let sent = 0
      for (const { process, sub } of recipients) {
        try {
          process.link.notify({ sub, data, from, session })
          sent++
        } catch (e) {
          if (!(e instanceof MessagingError) || e.code !== "disconnected") throw e
        }
      }
      if (!sent) throw new MessagingError("disconnected")
      return sent
    })
  }
}
