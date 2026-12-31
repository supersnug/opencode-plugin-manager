# Managed loader messaging

Import `getMessaging()` from the **active loader's** `loader.ts` after managed setup. Bind the xthing or patched-in function that is sending or receiving. The service routes directly between logical recipients; no intermediate runtime needs to relay the message.

```ts
// In a service xplugin:
const notes = getMessaging().bind({ kind: "xplugin", name: "notes" })
const unsubscribe = notes.onRequest("notes.read", (data, from) => ({ data, source: from.recipient }))

// In a terminal xtool:
const tool = getMessaging().bind({ kind: "xtool", name: "lookup" })
const answer = await tool.request("notes.read", {
  scope: "service", to: { kind: "xplugin", name: "notes" },
}, { key: "intro" })
```

## API

`loader.ts` exports `bootstrap(context: { registerMessaging(setup: (host: MessagingHost) => void): void }): void`, `getMessaging(): Messaging`, `createMessaging(host: MessagingHost): Messaging`, `MessagingError` and the types below. `loader/messaging.ts` exports the same messaging types, error and factory. The factory consumes an already-connected private host; it does not connect to or discover services. Bootstrap stages the factory and makes its result available via `getMessaging()` in that process.

```ts
type Messaging = {
  bind(recipient: Recipient): BoundMessaging
  discover(): Promise<Terminal[]>
}
type Terminal = { id: string; session: string | null }
type BoundMessaging = {
  onSignal(name: string, handler: SignalHandler): () => void
  onRequest(name: string, handler: RequestHandler): () => void
  signal(name: string, route: Route, data: Json): Promise<number>
  request(name: string, route: Route, data: Json, timeoutMs?: number): Promise<Json>
  dispose(): void
}
type Route = { scope: Scope; to: Selector }
type Scope = "current" | "service" | "terminals" | "all" | { session: string }
type Recipient = { kind: string; name: string } | { patch: string; function: string }
type Selector = Recipient | { kind: string } | { patch: string } | "all"
type Sender = { target: "service" | "terminal"; recipient: Recipient }
type SignalHandler = (data: Json, from: Sender) => void | Promise<void>
type RequestHandler = (data: Json, from: Sender) => Json | Promise<Json>
type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
type MessagingErrorCode = "missing" | "ambiguous" | "timeout" | "disconnected"
  | "handler" | "invalid" | "unavailable"
// MessagingError extends Error; readonly code: MessagingErrorCode
type MessagingHost =
  | { target: "service"; onTerminal(handler: (peer: Peer) => void): void }
  | { target: "terminal"; peer: Peer; onSession(handler: (id: string | undefined) => void): void }
type Peer = {
  send(message: string): void
  onMessage(handler: (message: string) => void): () => void
  onClose(handler: () => void): () => void
  close(): void
}
```

- **Addressing:** Both scope and selector must match. `current` means the caller's live process; `all` means the service and all its attached managed terminals. `{ session }` matches every terminal currently showing that session, including more than one, and never the service. `{ patch }` selects only patched-in functions of that patch. Names compare exactly; `opm.*` action names are reserved. No built-in actions.
- **Discovery:** Each snapshot lists the live terminals with their foreground session (`null` if none). IDs are opaque and stable only for the connection. They are not addresses. No background tabs, subscription requirement, public clients, or cross-service discovery.
- **Signals:** Count is the number of matched subscriber dispatches accepted by a live link. No matches rejects with `missing`. Handlers can throw or never settle without delaying a reply from the router. The count does not guarantee execution after unsubscribe, disconnect, or process exit.
- **Requests:** Resolve one handler's JSON result. Zero matches rejects with `missing`; multiple registrations reject with `ambiguous` before invoking any of them. A thrown or rejected handler produces `handler` with its error message (up to 512 UTF-16 code units). Requests use an integer timeout of 1–30,000 ms (default 5,000). Discovery and signal acknowledgements also time out after 5,000 ms. Loss of a required link rejects pending calls with `disconnected`. There is no replay, retry, or cancellation of already-started user code.
- **Foreground races:** Session-scoped deliveries carry the selected session ID. Immediately before invoking a handler, the terminal compares it with its latest local selection. If navigation overtook the frame, a signal is skipped (it still counts as dispatched); a request fails with `missing`. Neither is retried or redirected. Navigation after a handler starts cannot cancel that handler. Other scopes have no foreground guard.
- **Lifetime and ordering:** A registration returns an idempotent unsubscribe; `dispose()` removes all registrations of that binding and disables further use. Each link preserves registration/dispatch order. Independent terminals can race: `await api.discover()` after registration is a barrier before telling another peer to send. Disconnect removes the process, its session and all its registrations. Importing the module alone does not start messaging; `getMessaging()` throws `unavailable` before successful setup. Import the same loader module instance rather than bundling a second copy of the singleton.
- **Data:** Plain JSON only, with the same copy semantics for local and remote calls. Use `null` for an empty request or result. Nonfinite numbers, `undefined`, sparse arrays, accessors, non-plain objects, cycles and silently omitted properties are rejected. Payloads and results are limited to 32 KiB encoded JSON, 16,384 values and nesting depth 64. Action names, session IDs, kinds, names and patch/function identifiers must be nonblank strings of at most 256 UTF-16 code units.
- **Trust:** Service/current membership and reply ownership come from live peer connections. Trusted loader code within one process can choose logical bindings; names are not authentication or authorization. Peer transport, authentication, bootstrap timing and foreground reporting belong to core. Invalid protocol frames close the affected link; there is no fallback to public HTTP/RPC.

Run the interface suite from `opm/` with `bun test loader/messaging.test.ts`. It uses ordered, asynchronously linked peers and does not need a running OpenCode service.
