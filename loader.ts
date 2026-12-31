import { loadManagerStatus, registerManagerStatus } from "./loader/manager/status"
import { createMessaging, MessagingError, type Messaging, type MessagingHost } from "./loader/messaging"
import type { FullscreenHost } from "./loader/ui/fullscreen"
import { openManager, type ManagerActions } from "./loader/ui/manager"

export * from "./loader/messaging"

let current: Messaging | undefined

interface ManagerHost extends FullscreenHost {
  readonly lifecycle?: ManagerActions
  activeSession(): { readonly id: string; readonly info?: { readonly title: string } | undefined } | undefined
  registerCommand(command: { id: string; title: string; group: string; bind?: string; run(): void }): () => void
}

type LoaderContext = {
  registerMessaging(setup: (host: MessagingHost) => void): void
} & (
  | { target?: "service" }
  | { target: "terminal"; registerTuiSetup(setup: (host: ManagerHost) => void): void }
)

export function bootstrap(context: LoaderContext): void {
  context.registerMessaging((host) => {
    const messaging = createMessaging(host)
    if (host.target === "service") registerManagerStatus(messaging)
    current = messaging
  })
  if (context.target !== "terminal") return

  context.registerTuiSetup((host) => {
    const key = process.env.OPM_MANAGER_KEY?.trim() || "ctrl+space"
    host.registerCommand({
      id: "opm.manager.open",
      title: "Open OPM Manager",
      group: "OPM",
      ...(key.toLowerCase() === "none" ? {} : { bind: key }),
      run() {
        openManager(host, {
          loaderPath: import.meta.dir,
          currentSession() {
            const session = host.activeSession()
            return session && { id: session.id, title: session.info?.title }
          },
          loadStatus: () => loadManagerStatus(getMessaging()),
          actions: host.lifecycle,
        })
      },
    })
  })
}

export function getMessaging(): Messaging {
  if (!current) throw new MessagingError("unavailable", "Managed messaging setup has not run")
  return current
}
