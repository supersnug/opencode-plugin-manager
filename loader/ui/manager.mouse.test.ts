import { expect, test } from "bun:test"
import { createAppFixture } from "../../../core/packages/tui/test/fixture/app"
import { openManager, type ManagerActions } from "./manager"
import { createPointer, type PointerHit } from "./pointer"

async function fixture(options: { width?: number; height?: number; overflow?: boolean; mouse?: boolean }, actions: ManagerActions) {
  const registered = Promise.withResolvers<void>()
  const app = await createAppFixture({
    width: options.width ?? 120,
    height: options.height ?? 34,
    config: { animations: false, mouse: options.mouse ?? true },
    contribute(host) {
      host.registerCommand({
        id: "fixture.manager-mouse",
        title: "Test Manager",
        bind: "f8",
        run() {
          openManager(host, {
            loaderPath: "/loader.ts",
            currentSession: () => undefined,
            loadStatus: async () => ({
              service: { pid: 173, uptimeSeconds: 21 },
              terminals: options.overflow
                ? Array.from({ length: 32 }, (_, index) => ({ id: `terminal-${index}`, session: null }))
                : [],
            }),
            actions,
          })
        },
      })
      registered.resolve()
    },
  })
  return Object.assign(app, {
    async open() {
      await Promise.all([app.ready, registered.promise])
      app.mockInput.pressKey("F8")
      await app.waitForFrame((frame) => frame.includes("PID: 173"))
      await app.renderOnce()
    },
    at(label: string, onLine = label): [number, number] {
      const lines = app.captureCharFrame().split("\n")
      const y = lines.findIndex((line) => line.includes(onLine) && line.includes(label))
      expect(y).toBeGreaterThanOrEqual(0)
      return [lines[y].indexOf(label), y]
    },
    async click(point: [number, number]) {
      await app.mockMouse.pressDown(...point)
      await app.mockMouse.release(...point)
    },
  })
}

test("Overview hover highlights without selecting; only a clean same-row double-click starts one action", async () => {
  const pending = Promise.withResolvers<void>()
  let restarts = 0
  await using app = await fixture({}, {
    restartTui() { restarts++; return pending.promise },
    async restartService() {},
    async stopService() {},
  })
  await app.open()
  const reload = app.at("Reload config", "[=]")
  const tui = app.at("Restart TUI", "[>]")
  await app.mockMouse.moveTo(...reload)
  await app.renderOnce()
  const hovered = app.captureSpans().lines[reload[1]].spans.find((span) => span.text.includes("Reload config"))
  expect(hovered?.bg.toInts().slice(0, 3)).toEqual([80, 49, 68])
  expect(app.captureCharFrame()).toContain("> Restart TUI")
  expect(restarts).toBe(0)

  await app.click(reload)
  await app.renderOnce()
  expect(app.captureCharFrame()).toContain("> Reload config")
  await app.click(tui)
  expect(restarts).toBe(0) // A different row starts a new pair.
  await app.mockMouse.moveTo(tui[0] + 1, tui[1])
  await app.mockMouse.moveTo(...tui)
  await app.click(tui)
  expect(restarts).toBe(0)
  await app.mockMouse.click(...tui, 2, { delayMs: 0 })
  await app.click(tui)
  expect(restarts).toBe(0)
  await app.mockMouse.click(...tui, 0, { modifiers: { shift: true }, delayMs: 0 })
  await app.click(tui)
  expect(restarts).toBe(0)
  await app.mockMouse.pressDown(...tui)
  await app.mockMouse.moveTo(tui[0] + 2, tui[1])
  await app.mockMouse.moveTo(...tui)
  await app.mockMouse.release(...tui)
  expect(restarts).toBe(0)
  await app.click(tui)
  expect(restarts).toBe(0)
  await app.click(tui)
  expect(restarts).toBe(1)
  await app.click(tui)
  await app.click(tui)
  expect(restarts).toBe(1)
  pending.resolve()
  await app.waitForFrame((frame) => frame.includes("Restart TUI: completed"))
})

test("warning opens on double-click, backdrop is inert, and fresh Cancel/Confirm clicks act once", async () => {
  const calls: string[] = []
  await using app = await fixture({}, {
    async restartTui() { calls.push("tui") },
    async restartService() { calls.push("restart") },
    async stopService() { calls.push("stop") },
  })
  await app.open()
  const restart = app.at("Restart service", "[+]")
  await app.click(restart)
  await app.renderOnce()
  expect(app.captureCharFrame()).toContain("> Restart service")
  expect(app.captureCharFrame()).not.toContain("Restart the shared service?")
  await app.click(restart)
  await app.waitForFrame((frame) => frame.includes("Restart the shared service?") && frame.includes("> Cancel"))
  await app.renderOnce()
  expect(calls).toEqual([])
  await app.click([1, 1])
  expect(app.captureCharFrame()).toContain("> Cancel")

  const cancel = app.at("Cancel", "> Cancel")
  await app.click(cancel)
  await app.renderOnce()
  expect(app.captureCharFrame()).not.toContain("Restart the shared service?")
  await app.click(cancel)
  expect(calls).toEqual([])
  app.mockInput.pressEnter()
  await app.waitForFrame((frame) => frame.includes("Restart the shared service?") && frame.includes("> Cancel"))
  await app.renderOnce()
  const confirm = app.at("Restart", "Cancel     Restart")
  await app.click(confirm)
  expect(calls).toEqual(["restart"])
  await app.renderOnce()
  await app.click(confirm)
  expect(calls).toEqual(["restart"])
  await app.waitForFrame((frame) => frame.includes("Restart service: completed"))

  const stop = app.at("Stop service", "[-]")
  await app.click(stop)
  await app.click(stop)
  await app.waitForFrame((frame) => frame.includes("Stop the shared service?") && frame.includes("> Cancel"))
  await app.renderOnce()
  expect(calls).toEqual(["restart"])
  const stopButton = app.at("Stop", "Cancel     Stop")
  await app.click(stopButton)
  await app.click(stopButton)
  expect(calls).toEqual(["restart", "stop"])
})

test("compact Manager wheel scrolls without changing selection and resets armed clicks across wheel and resize", async () => {
  let restarts = 0
  await using app = await fixture({ width: 48, height: 24, overflow: true }, {
    async restartTui() { restarts++ },
    async restartService() {},
    async stopService() {},
  })
  await app.open()
  expect(app.captureCharFrame()).toContain("> Restart TUI")
  const point = app.at("Restart TUI", "[>]")
  await app.click(point)
  await app.mockMouse.scroll(...point, "down")
  await app.renderOnce()
  expect(app.captureCharFrame()).not.toContain("Managed service")
  expect(app.captureCharFrame()).toContain("> Restart TUI")
  await app.mockMouse.scroll(...point, "up")
  await app.renderOnce()
  expect(app.at("Restart TUI", "[>]")).toEqual(point)
  await app.click(point)
  expect(restarts).toBe(0)
  app.resize(49, 24)
  await app.renderOnce()
  await app.renderOnce()
  expect(app.at("Restart TUI", "[>]")).toEqual(point)
  await app.click(point)
  expect(restarts).toBe(0)
  await app.click(point)
  expect(restarts).toBe(1)
})

test("mouse-disabled host keeps keyboard actions and does not react to pointer clicks", async () => {
  let restarts = 0
  await using app = await fixture({ mouse: false }, {
    async restartTui() { restarts++ },
    async restartService() {},
    async stopService() {},
  })
  await app.open()
  const reload = app.at("Reload config", "[=]")
  await app.click(reload)
  await app.click(reload)
  await app.renderOnce()
  expect(app.captureCharFrame()).toContain("> Restart TUI")
  expect(restarts).toBe(0)
  app.mockInput.pressArrow("down")
  await app.waitForFrame((frame) => frame.includes("> Reload config"))
  app.mockInput.pressEnter()
  expect(restarts).toBe(1)
})

test("click pairing expires and a modal click cannot become a staged Overview click at the same coordinates", () => {
  let time = 0
  const pointer = createPointer(() => time)
  const action: PointerHit = { id: "action", mode: "double", left: 4, top: 3, width: 8 }
  function click() {
    const event = {
      x: 5, y: 3, button: 0, modifiers: { shift: false, alt: false, ctrl: false }, defaultPrevented: false,
      preventDefault() {}, stopPropagation() {},
    }
    pointer.handle({ ...event, type: "down" })
    return pointer.handle({ ...event, type: "up" }).click
  }
  pointer.replace([action])
  expect(click()).toEqual({ id: "action", activate: false })
  time = 401
  expect(click()).toEqual({ id: "action", activate: false })
  time = 450
  expect(click()).toEqual({ id: "action", activate: true })

  pointer.replace([{ ...action, id: "confirm", mode: "single" }])
  expect(click()).toBeUndefined()
  time = 851
  expect(click()).toEqual({ id: "confirm", activate: true })
  pointer.replace([action])
  expect(click()).toBeUndefined()
  time = 1252
  expect(click()).toEqual({ id: "action", activate: false })
})
