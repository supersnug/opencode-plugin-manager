import { openFullscreen, type FullscreenHost, type Line } from "./fullscreen"

export type ManagerStatus = {
  readonly service: { readonly pid: number; readonly uptimeSeconds: number }
  readonly terminals: readonly { readonly id: string; readonly session: string | null }[]
}

export interface ManagerActions {
  restartTui(): Promise<void>
  restartService(): Promise<void>
  stopService(): Promise<void>
}

type Status = { kind: "checking" | "unavailable" | "stopped" } | { kind: "ready"; status: ManagerStatus }
type Action = "restart-tui" | "reload-config" | "restart-service" | "stop-service"
type ServiceAction = Extract<Action, "restart-service" | "stop-service">

const actionRows = [
  { id: "restart-tui", name: "Restart TUI", icon: "[>]", detail: "Fresh TUI; reapplies terminal patches." },
  { id: "reload-config", name: "Reload config", icon: "[=]", detail: "Same full TUI restart and repatch." },
  { id: "restart-service", name: "Restart service", icon: "[+]" },
  { id: "stop-service", name: "Stop service", icon: "[-]" },
] as const

function serviceAction(action: Action): action is ServiceAction {
  return action === "restart-service" || action === "stop-service"
}

function warning(action: ServiceAction, confirm: boolean) {
  const stop = action === "stop-service"
  const label = stop ? "Stop" : "Restart"
  return {
    title: `${label} the shared service?`,
    lines: [
      "This can interrupt active work and affect other connected terminals.",
      ...(stop ? ["Stopping exits this terminal to the shell."] : []),
    ],
    controls: [
      { id: "warning-cancel", label: "Cancel", selected: !confirm },
      { id: "warning-confirm", label, selected: confirm },
    ],
  }
}

export function openManager(host: FullscreenHost, options: {
  readonly loaderPath: string
  readonly currentSession: () => { readonly id: string; readonly title?: string } | undefined
  readonly loadStatus: () => Promise<ManagerStatus>
  readonly actions?: ManagerActions
}): () => void {
  return openFullscreen(host, (surface) => {
    const actions = options.actions
    let generation = 0
    let closed = false
    let current: ReturnType<typeof options.currentSession>
    let state: Status = { kind: "checking" }
    let available: readonly (typeof actionRows)[number][] = []
    let selected: Action | undefined = "restart-tui"
    let dialog: { action: ServiceAction; confirm: boolean } | undefined
    let busy = false
    let feedback: Line | undefined

    function draw() {
      const service: Line[] = state.kind === "ready"
        ? [
            { text: "Matching loader identity", tone: "success" },
            { text: `PID: ${state.status.service.pid}` },
            { text: `Uptime: ${state.status.service.uptimeSeconds}s` },
          ]
        : state.kind === "checking"
          ? [{ text: "Checking status…", tone: "warning" }, { text: "" }, { text: "" }]
          : state.kind === "stopped"
            ? [{ text: "Service stopped", tone: "warning" }, { text: "" }, { text: "" }]
            : [{ text: "Service unavailable", tone: "error" }, { text: "Press r to try again.", tone: "muted" }, { text: "" }]

      const terminals: Line[] = state.kind !== "ready"
        ? [{ text: "Not yet available", tone: "muted" }]
        : state.status.terminals.length === 0
          ? [{ text: "No connected terminals", tone: "muted" }]
          : state.status.terminals.flatMap((terminal) => [
              { text: terminal.id },
              { text: terminal.session === null ? "Session: none" : `Session: ${terminal.session}`, tone: "muted" },
            ])

      surface.render((viewport) => {
        available = !actions || state.kind === "stopped" || viewport.width < 21 || viewport.height < 5
          ? []
          : actionRows.filter((row) => !serviceAction(row.id)
            || (viewport.fits(warning(row.id, false)) && viewport.fits(warning(row.id, true))))
        if (!available.some((row) => row.id === selected)) selected = undefined
        if (dialog && !available.some((row) => row.id === dialog?.action)) dialog = undefined
        const actionLines: Line[] = [
          { text: "", tone: "muted" },
          { text: "Actions", tone: "accent" },
          ...(feedback ? [feedback] : []),
          ...available.flatMap((row): Line[] => [
            {
              text: `${row.icon} ${selected === row.id && !busy ? "> " : "  "}${row.name}`,
              tone: busy ? "muted" : selected === row.id ? "accent" : "text",
              highlighted: !busy && selected === row.id,
              anchor: row.id,
              target: !busy ? row.id : undefined,
            },
            ...("detail" in row ? [{ text: row.detail, tone: "muted", anchor: row.id } as const] : []),
          ]),
          ...(!actions
            ? [{ text: "Lifecycle actions unavailable", tone: "muted" } as const]
            : state.kind !== "stopped" && available.length < actionRows.length
              ? [{ text: available.length ? "Enlarge the terminal for service actions." : "Enlarge the terminal for actions.", tone: "muted" } as const]
              : []),
        ]
        const canSelect = available.length > 0 && !busy
        return {
          chrome: {
            title: "OPM / Manager",
            logo: "[#] ",
            tab: "[ Overview ]",
            footer: dialog
              ? "←→ Choose · Enter · Esc Cancel"
              : canSelect ? "Esc Back to OpenCode · r Refresh · ↑↓ Select · Enter Run"
              : "Esc Back to OpenCode · r Refresh",
            compactFooter: dialog ? "←→ · Enter · Esc"
              : canSelect ? "↑↓ Select · Enter · Esc · r" : "Esc · r",
            scrollHints: dialog ? undefined
              : canSelect ? { full: "PgUp/PgDn, Home/End Scroll", compact: "PgUp/PgDn" }
              : { full: "↑↓ Scroll · PgUp/PgDn, Home/End", compact: "↑↓ Scroll" },
          },
          dialog: dialog && warning(dialog.action, dialog.confirm),
          panels: [
            {
              title: "Managed service",
              lines: [...service, { text: "" }, { text: "Active loader path", tone: "accent" }, { text: options.loaderPath }, ...actionLines],
            },
            {
              title: "Current session",
              lines: [
                ...(current?.title ? [{ text: current.title }] : []),
                current ? { text: current.id } : { text: "No active session", tone: "muted" },
                { text: "" },
                { text: "Connected terminals", tone: "accent" },
                ...terminals,
              ],
            },
          ],
        }
      })
    }

    function refresh() {
      if (dialog || busy || state.kind === "stopped") return
      const request = ++generation
      current = options.currentSession()
      state = { kind: "checking" }
      draw()
      void readStatus(request)
    }

    async function readStatus(request: number) {
      let status: ManagerStatus
      try {
        status = await options.loadStatus()
      } catch {
        if (request === generation) {
          state = { kind: "unavailable" }
          draw()
        }
        return
      }
      // Managed terminal startup verifies the loader identity before reaching this view;
      // only a successful request to that service warrants the label.
      if (request !== generation) return
      state = { kind: "ready", status }
      draw()
    }

    function move(by: number) {
      const index = available.findIndex((row) => row.id === selected)
      const next = index < 0 ? (by > 0 ? 0 : available.length - 1) : (index + by + available.length) % available.length
      selected = available[next].id
      draw()
      surface.show(selected)
    }

    function chooseConfirmation(confirm: boolean) {
      if (!dialog || dialog.confirm === confirm) return
      dialog.confirm = confirm
      draw()
    }

    function enter() {
      if (busy || !available.length) return
      if (dialog) {
        answerWarning(dialog.confirm)
        return
      }
      if (!selected) return
      if (!surface.visible(selected)) return surface.show(selected)
      if (serviceAction(selected)) {
        dialog = { action: selected, confirm: false }
        draw()
        return
      }
      void run(selected)
    }

    function answerWarning(confirm: boolean) {
      if (!dialog || busy) return
      const { action } = dialog
      dialog = undefined
      if (confirm) void run(action)
      else draw()
    }

    async function run(action: Action) {
      if (!actions || busy || closed) return
      busy = true
      const name = actionRows.find((row) => row.id === action)!.name
      const update = (text: string, tone: Line["tone"]) => {
        feedback = { text, tone, anchor: "feedback" }
        draw()
        surface.show("feedback")
      }
      update(`${name}: pending…`, "warning")
      try {
        if (action === "restart-service") await actions.restartService()
        else if (action === "stop-service") await actions.stopService()
        else await actions.restartTui()
      } catch {
        if (closed) return
        busy = false
        update(`${name} failed. Try again.`, "error")
        return
      }
      if (closed) return
      busy = false
      if (action === "stop-service") {
        generation++
        state = { kind: "stopped" }
      }
      update(`${name}: completed`, "success")
      if (action === "restart-service") refresh()
    }

    surface.onCleanup(() => {
      closed = true
      generation++
    })
    surface.bind("r", refresh)
    const canSelect = () => !dialog && !busy && available.length > 0
    surface.bind("up", () => move(-1), canSelect)
    surface.bind("down", () => move(1), canSelect)
    surface.bind("left", () => chooseConfirmation(false), () => dialog !== undefined)
    surface.bind("right", () => chooseConfirmation(true), () => dialog !== undefined)
    surface.bind("return", enter)
    surface.bind("enter", enter)
    surface.bind("escape", () => {
      if (!dialog) {
        closed = true
        generation++
        return surface.dismiss()
      }
      answerWarning(false)
    })
    surface.onClick((id, activate) => {
      if (busy) return
      if (dialog) {
        if (activate && (id === "warning-cancel" || id === "warning-confirm")) answerWarning(id === "warning-confirm")
        return
      }
      const action = available.find((row) => row.id === id)?.id
      if (!action) return
      if (selected !== action) {
        selected = action
        draw()
      }
      if (activate) enter()
    })
    refresh()
  }, { window: true })
}
