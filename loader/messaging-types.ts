export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
export type Recipient = { kind: string; name: string } | { patch: string; function: string }
export type Selector = Recipient | { kind: string } | { patch: string } | "all"
export type Scope = "current" | "service" | "terminals" | "all" | { session: string }
export type Route = { scope: Scope; to: Selector }
export type Sender = { target: "service" | "terminal"; recipient: Recipient }
export type Terminal = { id: string; session: string | null }
export type SignalHandler = (data: Json, from: Sender) => void | Promise<void>
export type RequestHandler = (data: Json, from: Sender) => Json | Promise<Json>
export type BoundMessaging = {
  onSignal(name: string, handler: SignalHandler): () => void
  onRequest(name: string, handler: RequestHandler): () => void
  signal(name: string, route: Route, data: Json): Promise<number>
  request(name: string, route: Route, data: Json, timeoutMs?: number): Promise<Json>
  dispose(): void
}
export type Messaging = { bind(recipient: Recipient): BoundMessaging; discover(): Promise<Terminal[]> }
export type Peer = {
  send(message: string): void
  onMessage(handler: (message: string) => void): () => void
  onClose(handler: () => void): () => void
  close(): void
}
export type MessagingHost =
  | { target: "service"; onTerminal(handler: (peer: Peer) => void): void }
  | { target: "terminal"; peer: Peer; onSession(handler: (id: string | undefined) => void): void }

const codes = ["missing", "ambiguous", "timeout", "disconnected", "handler", "invalid", "unavailable"] as const
export type MessagingErrorCode = (typeof codes)[number]
export class MessagingError extends Error {
  constructor(readonly code: MessagingErrorCode, message: string = code) {
    super(message)
    this.name = "MessagingError"
  }
}
export function errorCode(v: unknown): v is MessagingErrorCode {
  return codes.some((code) => code === v)
}
export function check(condition: unknown, message = "Invalid OPM message"): asserts condition {
  if (!condition) throw new MessagingError("invalid", message)
}
export function fields<K extends string>(v: unknown, ...keys: K[]): v is Record<K, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v) &&
    Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k))
}
export function label(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0 && v.length <= 256
}
export function action(v: unknown): v is string {
  return label(v) && !v.startsWith("opm.")
}
export function recipient(v: unknown): v is Recipient {
  return (fields(v, "kind", "name") && label(v.kind) && label(v.name)) ||
    (fields(v, "patch", "function") && label(v.patch) && label(v.function))
}
export function route(v: unknown): v is Route {
  if (!fields(v, "scope", "to")) return false
  const { scope, to } = v
  return (scope === "current" || scope === "service" || scope === "terminals" || scope === "all" ||
    (fields(scope, "session") && label(scope.session))) &&
    (to === "all" || recipient(to) || (fields(to, "kind") && label(to.kind)) || (fields(to, "patch") && label(to.patch)))
}
export function matches(to: Selector, r: Recipient) {
  if (to === "all") return true
  if ("kind" in to) return "kind" in r && r.kind === to.kind && (!("name" in to) || r.name === to.name)
  return "patch" in r && r.patch === to.patch && (!("function" in to) || r.function === to.function)
}
export const DEFAULT_MS = 5_000
export function duration(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 30_000
}

// Reject values JSON.stringify silently coerces, omits, or evaluates (including accessors).
// Copy into inert containers before serializing; local calls obey the same value boundary.
export function json(value: unknown, maxBytes = 32_768): Json {
  let budget = 16_384
  // Bound intermediate copies/serialization too, even if a large string occurs repeatedly.
  let chars = maxBytes
  function copy(v: unknown, depth: number): Json {
    check(--budget >= 0 && depth <= 64, "JSON payload too complex")
    if (typeof v === "string") check((chars -= v.length) >= 0, "JSON payload too large")
    if (v === null || typeof v === "boolean" || typeof v === "string") return v
    if (typeof v === "number" && Number.isFinite(v)) return v
    check(typeof v === "object" && v !== null, "Expected JSON data")
    const array = Array.isArray(v)
    check(array || Object.getPrototypeOf(v) === null || Object.getPrototypeOf(v) === Object.prototype)
    const keys = Reflect.ownKeys(v)
    if (array) check(keys.length === v.length + 1 && v.length <= budget)
    const out: Record<string, Json> = Object.create(null)
    const items: Json[] = []
    for (const k of keys) {
      if (array && k === "length") continue
      const d = Object.getOwnPropertyDescriptor(v, k)!
      check(typeof k === "string" && d.enumerable && "value" in d)
      check((chars -= array ? 0 : k.length) >= 0, "JSON payload too large")
      if (array) {
        check(k === String(items.length))
        items.push(copy(d.value, depth + 1))
      } else out[k] = copy(d.value, depth + 1)
    }
    return array ? items : out
  }
  const result = copy(value, 0)
  check(new TextEncoder().encode(JSON.stringify(result)).length <= maxBytes, "JSON payload too large")
  return result
}
