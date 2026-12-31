import { check, errorCode, fields, json, MessagingError, type Json, type Peer } from "./messaging-types"

export function id(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
}
type Result = { ok: Json } | { error: MessagingError }
type Receive = (body: unknown, expectsReply: boolean) => Json | Promise<Json> | void

/** One private, ordered peer. Correlation IDs and outstanding replies never cross links. */
export class Link {
  private serial = 0
  private received = 0
  private readonly pending = new Map<number, (result: Result) => void>()
  private readonly closed = new AbortController()
  private readonly off: (() => void)[] = []
  readonly signal = this.closed.signal
  constructor(private readonly peer: Peer) {}

  start(receive: Receive) {
    const onClose = () => {
      if (this.signal.aborted) return
      this.closed.abort()
      for (const finish of this.pending.values()) finish({ error: new MessagingError("disconnected") })
      for (const remove of this.off.splice(0)) remove()
    }
    this.off.push(this.peer.onClose(onClose))
    if (!this.signal.aborted) this.off.push(this.peer.onMessage((text) => {
      if (this.signal.aborted) return
      try {
        check(typeof text === "string" && text.length <= 262_144)
        const msg: unknown = JSON.parse(text)
        if (fields(msg, "reply", "ok") && id(msg.reply)) {
          // Discovery can include every connected terminal; it is not an application payload.
          this.pending.get(msg.reply)?.({ ok: json(msg.ok, 262_144) })
          return
        }
        if (fields(msg, "reply", "code", "error") && id(msg.reply) && errorCode(msg.code) &&
          typeof msg.error === "string" && msg.error.length <= 512) {
          this.pending.get(msg.reply)?.({ error: new MessagingError(msg.code, msg.error) })
          return
        }
        if (fields(msg, "notify")) {
          receive(msg.notify, false)
          return
        }
        check(fields(msg, "call", "body") && id(msg.call) && msg.call > this.received)
        this.received = msg.call
        // Receive synchronously: registration, foreground changes and routing follow frame order.
        let result
        try {
          result = receive(msg.body, true)
        } catch (e) {
          if (!(e instanceof MessagingError) || e.code === "invalid") throw e
          result = Promise.reject(e)
        }
        const reply = msg.call
        void Promise.resolve(result).then(
          (ok) => this.send({ reply, ok }),
          (e) => this.send({ reply, code: e instanceof MessagingError ? e.code : "handler",
            error: e instanceof Error ? e.message.slice(0, 512) : "Handler failed" }),
        ).catch(() => this.close())
      } catch {
        this.close()
      }
    }))
    if (this.signal.aborted) for (const remove of this.off.splice(0)) remove()
  }

  notify(body: unknown) {
    this.send({ notify: body })
  }

  call(body: unknown, ms: number, origin?: AbortSignal): Promise<Json> {
    if (this.signal.aborted || origin?.aborted) return Promise.reject(new MessagingError("disconnected"))
    return new Promise((resolve, reject) => {
      const call = ++this.serial
      const finish = (result: Result) => {
        if (!this.pending.delete(call)) return
        clearTimeout(timer)
        origin?.removeEventListener("abort", gone)
        if ("ok" in result) resolve(result.ok)
        else reject(result.error)
      }
      const gone = () => finish({ error: new MessagingError("disconnected") })
      const timer = setTimeout(() => finish({ error: new MessagingError("timeout") }), ms)
      this.pending.set(call, finish)
      origin?.addEventListener("abort", gone, { once: true })
      try {
        this.send({ call, body })
      } catch {
        gone()
      }
    })
  }

  private send(packet: unknown) {
    if (this.signal.aborted) throw new MessagingError("disconnected")
    try {
      this.peer.send(JSON.stringify(packet))
    } catch {
      this.close()
      throw new MessagingError("disconnected")
    }
  }

  close() {
    if (!this.signal.aborted) this.peer.close()
  }
}

// Service-side consumers pass through the same serialization, matching and lifecycle as terminals.
export function localPair(): [Peer, Peer] {
  const messages = [new Set<(text: string) => void>(), new Set<(text: string) => void>()]
  const closes = new Set<() => void>()
  let closed = false
  const end = (side: number): Peer => ({
    send(text) {
      if (closed) throw new MessagingError("disconnected")
      for (const fn of messages[1 - side]!) fn(text)
    },
    onMessage(fn) { messages[side]!.add(fn); return () => { messages[side]!.delete(fn) } },
    onClose(fn) { closes.add(fn); return () => { closes.delete(fn) } },
    close() {
      if (closed) return
      closed = true
      for (const fn of closes) fn()
      closes.clear()
      for (const listeners of messages) listeners.clear()
    },
  })
  return [end(0), end(1)]
}
