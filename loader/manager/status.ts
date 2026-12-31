import { fields, type Messaging, type Recipient } from "../messaging-types"

const ACTION = "manager.status.read"
const SERVICE = { kind: "manager", name: "service-status" } satisfies Recipient
const TERMINAL = { kind: "manager", name: "terminal-status" } satisfies Recipient
const REQUEST_TIMEOUT_MS = 2_000

type ManagerStatus = {
  readonly service: { readonly pid: number; readonly uptimeSeconds: number }
  readonly terminals: readonly { readonly id: string; readonly session: string | null }[]
}

export function registerManagerStatus(messaging: Messaging): () => void {
  const binding = messaging.bind(SERVICE)
  try {
    binding.onRequest(ACTION, () => ({ pid: process.pid, uptimeSeconds: process.uptime() }))
  } catch (error) {
    binding.dispose()
    throw error
  }
  return () => binding.dispose()
}

export async function loadManagerStatus(messaging: Messaging): Promise<ManagerStatus> {
  try {
    const binding = messaging.bind(TERMINAL)
    try {
      const reply = await binding.request(ACTION, { scope: "service", to: SERVICE }, null, REQUEST_TIMEOUT_MS)
      if (!fields(reply, "pid", "uptimeSeconds") || typeof reply.pid !== "number" ||
        !Number.isSafeInteger(reply.pid) || reply.pid <= 0 || typeof reply.uptimeSeconds !== "number" ||
        !Number.isFinite(reply.uptimeSeconds) || reply.uptimeSeconds < 0) {
        throw new Error("Invalid service status")
      }
      const service = { pid: reply.pid, uptimeSeconds: reply.uptimeSeconds }
      const terminals = (await messaging.discover()).map(({ id, session }) => ({ id, session }))
      return { service, terminals }
    } finally {
      binding.dispose()
    }
  } catch {
    // A router or handler failure can contain private text. Never forward it to the Manager.
    throw new Error("Service unavailable")
  }
}
