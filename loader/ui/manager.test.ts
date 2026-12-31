import { expect, test } from "bun:test"
import { createAppFixture } from "../../../core/packages/tui/test/fixture/app"
import { openFullscreen, palette, type FullscreenHost } from "./fullscreen"
import { openManager, type ManagerStatus } from "./manager"
import type { FullscreenMouse } from "./pointer"

const status: ManagerStatus = {
  service: { pid: 173, uptimeSeconds: 21 },
  terminals: [
    { id: "terminal-alpha", session: "session-shared" },
    { id: "terminal-beta", session: "session-shared" },
    ...Array.from({ length: 32 }, (_, index) => ({ id: `terminal-extra-${index}`, session: null })),
    { id: "terminal-final", session: null },
  ],
}

const roomyFrames = [
  { width: 120, height: 40, popup: { left: 12, top: 6, width: 96, height: 28 } },
  { width: 180, height: 60, popup: { left: 18, top: 9, width: 144, height: 42 } },
  { width: 123, height: 43, popup: { left: 12, top: 6, width: 98, height: 30 } },
] as const

test.each([0, 1])("real host paints a proportional Manager at both roomy sizes after resize (%d)", async (start) => {
  const initial = roomyFrames[start]
  const resized = roomyFrames[1 - start]
  const registered = Promise.withResolvers<void>()
  await using app = await createAppFixture({
    width: initial.width,
    height: initial.height,
    config: { animations: false },
    contribute(host) {
      host.registerCommand({
        id: "fixture.manager",
        title: "Test Manager",
        bind: "f8",
        run() {
          openManager(host, { loaderPath: "/loader.ts", currentSession: () => undefined, async loadStatus() { return status } })
        },
      })
      registered.resolve()
    },
  })
  function expectBorders(frame: string, { width, height, popup }: (typeof roomyFrames)[number]) {
    const borders = frame.split("\n").flatMap((line, top) =>
      Array.from(line.matchAll(/╭─+╮|╰─+╯/gu), (match) => ({
        top, left: match.index, width: match[0].length, edge: match[0][0],
      })))
    expect(borders).toEqual([
      { left: 0, top: 0, width, edge: "╭" },
      { left: popup.left, top: popup.top, width: popup.width, edge: "╭" },
      { left: popup.left, top: popup.top + popup.height - 1, width: popup.width, edge: "╰" },
      { left: 0, top: height - 1, width, edge: "╰" },
    ])
  }

  await Promise.all([app.ready, registered.promise])
  app.mockInput.pressKey("F8")
  expectBorders(await app.waitForFrame((frame) => frame.includes("PID: 173")), initial)
  app.resize(resized.width, resized.height)
  await app.renderOnce()
  expectBorders(app.captureCharFrame(), resized)
  if (start === 0) {
    const odd = roomyFrames[2]
    app.resize(odd.width, odd.height)
    await app.renderOnce()
    expectBorders(app.captureCharFrame(), odd)
  }
})

test("real host renders wide columns and narrow stacked panels with scrollable paths and terminal rows", async () => {
  const path = "/active/loader/" + "long-part/".repeat(22) + "end-of-loader.ts"
  const commandRegistered = Promise.withResolvers<void>()
  await using app = await createAppFixture({
    width: 100,
    height: 18,
    config: { animations: true },
    contribute(host) {
      host.registerCommand({
        id: "fixture.manager",
        title: "Test Manager",
        bind: "f8",
        run() {
          openManager(host, {
            loaderPath: path,
            currentSession: () => ({ id: "session-shared", title: "Known session title" }),
            loadStatus: async () => status,
          })
        },
      })
      commandRegistered.resolve()
    },
  })
  // A rendered handoff frame can precede the host contribution's command registration.
  await Promise.all([app.ready, commandRegistered.promise])
  await app.waitFor(() => app.renderer.currentFocusedRenderable !== null)
  const stockFocus = app.renderer.currentFocusedRenderable
  app.mockInput.pressKey("F8")
  const wide = await app.waitForFrame((frame) => frame.includes("terminal-beta"))
  expect(wide).toContain("OPM / Manager")
  expect(wide).toContain("[ Overview ]")
  expect(wide).toContain("Esc Back to OpenCode · r Refresh")
  expect(wide).toContain("Matching loader identity")
  expect(wide).toContain("PID: 173")
  expect(wide).toContain("Uptime: 21s")
  expect(wide).toContain("Known session title")
  expect(wide.match(/session-shared/g)).toHaveLength(3)
  expect(wide.split("\n").find((line) => line.includes("Managed service"))).toContain("Current session")
  expect(wide.split("\n").filter((line) => line.includes("╭"))).toHaveLength(2)
  const spans = app.captureSpans().lines.flatMap((line) => line.spans)
  expect(spans.find((span) => span.text.includes("OPM / Manager"))?.fg.toInts().slice(0, 3)).toEqual([255, 105, 180])

  app.resize(42, 18)
  const narrow = await app.waitForFrame((frame) => frame.includes("f-loader.ts"))
  expect(narrow).toContain("Active loader path")
  expect(narrow).toContain("↑↓ Scroll")
  expect(narrow.split("\n").filter((line) => line.includes("╭"))).toHaveLength(1)
  expect(narrow.split("\n").find((line) => line.includes("Managed service"))).toMatch(/^│Managed service/)
  const lines = narrow.split("\n").map((line) => line.slice(1, -1))
  const pathStart = lines.findIndex((line) => line.includes("Active loader path")) + 1
  const pathEnd = lines.findIndex((line, index) => index >= pathStart && line.trim() === "")
  const wrapped = lines.slice(pathStart, pathEnd).map((line) => line.trim()).join("")
  expect(wrapped).toBe(path)
  app.mockInput.pressArrow("down")
  await app.waitForFrame((frame) => frame.includes("PID: 173") && !frame.includes("Managed service"))
  app.mockInput.pressKey("HOME")
  await app.waitForFrame((frame) => frame.includes("Managed service"))
  app.mockInput.pressKey("\x1b[6~")
  await app.waitForFrame((frame) => frame.includes("Current session") && frame.includes("terminal-extra-0") && !frame.includes("Active loader path"))
  app.mockInput.pressKey("END")
  const tail = await app.waitForFrame((frame) => frame.includes("terminal-final"))
  expect(tail).toContain("Session: none")
  app.mockInput.pressKey("HOME")
  await app.waitForFrame((frame) => frame.includes("Active loader path") && !frame.includes("terminal-final"))

  app.mockInput.pressEscape()
  await app.waitForFrame((frame) => !frame.includes("OPM / Manager") && app.renderer.currentFocusedRenderable === stockFocus)
})

test("real host refreshes after a safe error, ignores superseded and closed requests, and scopes input", async () => {
  const requests: ReturnType<typeof Promise.withResolvers<ManagerStatus>>[] = []
  const errors: string[] = []
  const commandRegistered = Promise.withResolvers<void>()
  let close: (() => void) | undefined
  let cover: (() => () => void) | undefined
  await using app = await createAppFixture({
    width: 90,
    height: 14,
    log(level, message) {
      if (level === "error") errors.push(message)
    },
    contribute(host) {
      cover = () => openFullscreen(host, (surface) => {
        surface.render({ panels: [{ lines: [{ text: "Chromeless cover" }] }] })
      })
      host.registerCommand({
        id: "fixture.manager",
        title: "Test Manager",
        bind: "f8",
        run() {
          close = openManager(host, {
            loaderPath: "/active/loader.ts",
            currentSession: () => undefined,
            loadStatus() {
              const request = Promise.withResolvers<ManagerStatus>()
              requests.push(request)
              return request.promise
            },
          })
        },
      })
      commandRegistered.resolve()
    },
  })
  await Promise.all([app.ready, commandRegistered.promise])
  app.mockInput.pressKey("F8")
  const checking = await app.waitForFrame((frame) => frame.includes("Checking"))
  expect(checking).toContain("No active session")
  expect(checking).not.toContain("Matching loader identity")
  requests[0].reject(new Error("secret credential must never render"))
  const failed = await app.waitForFrame((frame) => frame.includes("Service unavailable"))
  expect(failed).not.toContain("secret credential")
  expect(failed).not.toContain("Matching loader identity")

  app.mockInput.pressKey("r", { ctrl: true })
  expect(requests).toHaveLength(1)
  app.mockInput.pressKey("r")
  app.mockInput.pressKey("r")
  expect(requests).toHaveLength(3)
  requests[2].resolve({ ...status, terminals: [] })
  await app.waitForFrame((frame) => frame.includes("No connected terminals"))
  requests[1].resolve({ ...status, service: { pid: 999, uptimeSeconds: 1 } })
  await requests[1].promise
  await app.renderOnce()
  expect(app.captureCharFrame()).not.toContain("PID: 999")

  const uncover = cover?.()
  const covered = await app.waitForFrame((frame) => frame.includes("Chromeless cover"))
  expect(covered).not.toContain("OPM / Manager")
  expect(covered).not.toContain("Esc Back")
  expect(covered).not.toContain("╭")
  app.mockInput.pressKey("r")
  expect(requests).toHaveLength(3)
  uncover?.()
  await app.waitForFrame((frame) => frame.includes("PID: 173"))

  app.mockInput.pressKey("r")
  await app.waitForFrame((frame) => frame.includes("Checking"))
  close?.()
  requests[3].resolve(status)
  await requests[3].promise
  await app.waitForFrame((frame) => !frame.includes("OPM / Manager"))
  app.mockInput.pressKey("r")
  expect(requests).toHaveLength(4)
  expect(errors).toEqual([])
})

test.each(["up", "down", "tab", "shift+tab"] as const)("real host action selection uses arrows, not Tab (%s)", async (key) => {
  const registered = Promise.withResolvers<void>()
  await using app = await createAppFixture({
    width: 120,
    height: 34,
    contribute(host) {
      host.registerCommand({
        id: "fixture.manager",
        title: "Test Manager",
        bind: "f8",
        run() {
          openManager(host, {
            loaderPath: "/loader.ts",
            currentSession: () => undefined,
            async loadStatus() { return { ...status, terminals: [] } },
            actions: { async restartTui() {}, async restartService() {}, async stopService() {} },
          })
        },
      })
      registered.resolve()
    },
  })
  await Promise.all([app.ready, registered.promise])
  app.mockInput.pressKey("F8")
  const initial = await app.waitForFrame((frame) => frame.includes("> Restart TUI") && frame.includes("Stop service"))
  if (key === "up" || key === "down") app.mockInput.pressArrow(key)
  else app.mockInput.pressTab({ shift: key === "shift+tab" })
  await app.renderOnce()
  expect(app.captureCharFrame()).toContain(`> ${key === "up" ? "Stop service" : key === "down" ? "Reload config" : "Restart TUI"}`)
  expect(initial).toContain("↑↓ Select")
  expect(initial).not.toContain("Scroll")
  expect(initial).not.toContain("PgUp/PgDn")
  expect(initial).not.toContain("Tab")
  if (key === "down") {
    app.resize(70, 18)
    const narrow = await app.waitForFrame((frame) => frame.includes("PgUp/PgDn"))
    expect(narrow).toContain("↑↓ Select")
    app.resize(120, 34)
    await app.waitForFrame((frame) => frame.includes("> Reload config") && !frame.includes("PgUp/PgDn"))
  }
})

test("real host gates lifecycle actions, restores cancel focus, and refreshes only after a successful service restart", async () => {
  const registered = Promise.withResolvers<void>()
  const calls: string[] = []
  const tui = Promise.withResolvers<void>()
  let service = Promise.withResolvers<void>()
  let reads = 0
  await using app = await createAppFixture({
    width: 120,
    height: 34,
    config: { animations: false },
    contribute(host) {
      host.registerCommand({
        id: "fixture.manager",
        title: "Test Manager",
        bind: "f8",
        run() {
          openManager(host, {
            loaderPath: "/active/loader.ts",
            currentSession: () => undefined,
            async loadStatus() {
              return { ...status, service: { ...status.service, pid: ++reads } }
            },
            actions: {
              restartTui() {
                calls.push("tui")
                return tui.promise
              },
              restartService() {
                calls.push("restart")
                return service.promise
              },
              async stopService() {
                calls.push("stop")
              },
            },
          })
        },
      })
      registered.resolve()
    },
  })
  await Promise.all([app.ready, registered.promise])
  app.mockInput.pressKey("F8")
  await app.waitForFrame((frame) => frame.includes("> Restart TUI") && frame.includes("PID: 1")
    && frame.includes("Fresh TUI; reapplies terminal patches."))
  app.mockInput.pressKey("END")
  await app.waitForFrame((frame) => frame.includes("terminal-final"))
  app.mockInput.pressEnter()
  await app.waitForFrame((frame) => frame.includes("> Restart TUI"))
  expect(calls).toEqual([])
  app.mockInput.pressKey("HOME")
  await app.waitForFrame((frame) => frame.includes("PID: 1"))
  app.mockInput.pressEnter()
  app.mockInput.pressEnter()
  app.mockInput.pressArrow("down")
  await app.waitForFrame((frame) => frame.includes("Restart TUI: pending"))
  expect(calls).toEqual(["tui"])
  tui.resolve()
  await app.waitForFrame((frame) => frame.includes("Restart TUI: completed"))

  app.mockInput.pressArrow("down")
  await app.waitForFrame((frame) => frame.includes("> Reload config"))
  app.mockInput.pressEnter()
  await app.waitForFrame((frame) => frame.includes("Reload config: completed") && frame.includes("Same full TUI restart and repatch."))
  expect(calls).toEqual(["tui", "tui"])

  app.mockInput.pressArrow("down")
  app.mockInput.pressEnter()
  const warning = await app.waitForFrame((frame) => frame.includes("Restart the shared service?"))
  expect(warning).toContain("> Cancel")
  expect(warning).toContain("active work")
  expect(warning).toContain("connected terminal")
  expect(warning).toContain("←→ Choose")
  expect(warning).not.toContain("Tab")
  const restartSpans = app.captureSpans().lines.flatMap((line) => line.spans)
  expect(
    restartSpans.find((span) => span.text.includes("Restart the shared service?"))?.fg.toInts().slice(0, 3),
  ).toEqual([255, 105, 180])
  expect(restartSpans.find((span) => span.text.includes("> Cancel"))?.fg.toInts().slice(0, 3)).toEqual([255, 105, 180])
  for (const shift of [false, true]) {
    app.mockInput.pressTab({ shift })
    await app.renderOnce()
    expect(app.captureCharFrame()).toContain("> Cancel")
  }
  app.mockInput.pressKey("r")
  app.mockInput.pressEnter()
  await app.waitForFrame((frame) => frame.includes("> Restart service") && !frame.includes("> Cancel"))
  app.mockInput.pressEnter()
  await app.waitForFrame((frame) => frame.includes("> Cancel"))
  app.mockInput.pressArrow("right")
  await app.waitForFrame((frame) => frame.includes("> Restart"))
  app.mockInput.pressArrow("left")
  await app.waitForFrame((frame) => frame.includes("> Cancel"))
  app.mockInput.pressArrow("right")
  app.mockInput.pressEscape()
  await app.waitForFrame((frame) => frame.includes("OPM / Manager") && !frame.includes("Restart the shared service?"))
  expect(calls).toEqual(["tui", "tui"])
  expect(reads).toBe(1)

  app.mockInput.pressEnter()
  app.mockInput.pressArrow("right")
  app.mockInput.pressEnter()
  app.mockInput.pressEnter()
  expect(calls).toEqual(["tui", "tui", "restart"])
  service.reject(new Error("private launch detail"))
  const failed = await app.waitForFrame((frame) => frame.includes("Restart service failed. Try again."))
  expect(failed).not.toContain("private launch detail")
  expect(failed).not.toContain("Restart service: completed")
  expect(reads).toBe(1)

  service = Promise.withResolvers<void>()
  app.mockInput.pressEnter()
  app.mockInput.pressArrow("right")
  app.mockInput.pressEnter()
  expect(reads).toBe(1)
  service.resolve()
  await app.waitForFrame((frame) => frame.includes("PID: 2") && frame.includes("Restart service: completed"))

  app.mockInput.pressArrow("down")
  app.mockInput.pressEnter()
  const stop = await app.waitForFrame((frame) => frame.includes("Stop the shared service?"))
  expect(stop).toContain("> Cancel")
  expect(stop).toContain("Stopping exits this terminal to the shell.")
  const stopSpans = app.captureSpans().lines.flatMap((line) => line.spans)
  expect(stopSpans.find((span) => span.text.includes("Stop the shared service?"))?.fg.toInts().slice(0, 3)).toEqual([
    255, 105, 180,
  ])
  app.mockInput.pressArrow("right")
  app.resize(34, 9)
  await app.waitForFrame((frame) => frame.includes("OPM / Manager") && !frame.includes("Stop the shared service?"))
  app.mockInput.pressEnter()
  expect(calls).toEqual(["tui", "tui", "restart", "restart"])
  app.resize(90, 24)
  await app.renderOnce()
  expect(app.captureCharFrame()).not.toContain("Stop service")
  expect(app.captureCharFrame()).toContain("↑↓ Select")
  app.mockInput.pressArrow("up")
  await app.waitForFrame((frame) => frame.includes("> Stop service"))
  app.mockInput.pressEnter()
  await app.waitForFrame((frame) => frame.includes("> Cancel"))
  app.mockInput.pressEnter()
  await app.waitForFrame((frame) => frame.includes("> Stop service"))
  expect(calls).toEqual(["tui", "tui", "restart", "restart"])
  app.mockInput.pressEnter()
  await app.waitForFrame((frame) => frame.includes("> Cancel"))
  app.mockInput.pressArrow("right")
  app.mockInput.pressEnter()
  await app.waitForFrame((frame) => frame.includes("Stop service: completed"))
  expect(calls).toEqual(["tui", "tui", "restart", "restart", "stop"])
  expect(reads).toBe(2)
})

function frameFixture(options: { motion?: boolean; withFrames?: boolean; withMouse?: boolean; width?: number; height?: number } = {}) {
  const frames = new Set<(frame: { frameId: number }) => void>()
  const mouse = new Set<(event: FullscreenMouse) => void>()
  const renderer = {
    width: options.width ?? 100,
    height: options.height ?? 24,
    frameId: 0,
    on(_event: "frame", handler: (frame: { frameId: number }) => void) { frames.add(handler) },
    off(_event: "frame", handler: (frame: { frameId: number }) => void) { frames.delete(handler) },
  }
  const rows: { content: string; left: number; top: number; width: number; fg: string; bg: string; visible: boolean }[] = []
  const pulses = new Set<(delta: number) => void>()
  const keys = new Set<(event: {
    name: string; ctrl: boolean; meta: boolean; shift: boolean; option: boolean; defaultPrevented: boolean; preventDefault(): void
  }) => void>()
  const resizes = new Set<(width: number, height: number) => void>()
  const cleanups = new Set<() => void>()
  const progress: number[] = []
  const root = { backgroundColor: "" }
  let active = false
  let liveFade = false
  const host: FullscreenHost = {
    renderer,
    animationsEnabled: options.motion === undefined ? undefined : () => options.motion!,
    fullscreen: {
      push(mount, config) {
        active = true
        liveFade = Boolean(config?.liveFade)
        function dismiss() {
          if (!active) return
          active = false
          for (const cleanup of cleanups) cleanup()
        }
        mount({
          root,
          text() {
            const row = { content: "", left: 0, top: 0, width: 0, fg: "", bg: "", visible: false }
            rows.push(row)
            return row
          },
          onKey(handler) {
            keys.add(handler)
            return () => keys.delete(handler)
          },
          onMouse: options.withMouse ? (handler) => {
            mouse.add(handler)
            return () => mouse.delete(handler)
          } : undefined,
          onResize(handler) {
            resizes.add(handler)
            return () => resizes.delete(handler)
          },
          onFrame: options.withFrames === false ? undefined : (_fps, handler) => {
            pulses.add(handler)
            return () => pulses.delete(handler)
          },
          setFade: options.withFrames === false ? undefined : (value) => progress.push(value),
          onCleanup: (cleanup) => cleanups.add(cleanup),
          active: () => active,
          dismiss,
        })
        return dismiss
      },
    },
  }
  return {
    host, root, progress, pulses,
    get active() { return active },
    get liveFade() { return liveFade },
    get rows() { return rows.filter((row) => row.visible) },
    tick(delta: number) {
      for (const pulse of [...pulses]) pulse(delta)
    },
    present() {
      renderer.frameId++
      for (const handler of [...frames]) handler({ frameId: renderer.frameId })
    },
    click(x: number, y: number) {
      for (const type of ["down", "up"] as const) {
        const event = {
          type, x, y, button: 0, modifiers: { shift: false, alt: false, ctrl: false }, defaultPrevented: false,
          preventDefault() { this.defaultPrevented = true },
          stopPropagation() {},
        }
        for (const handler of [...mouse]) handler(event)
      }
    },
    resize(width: number, height: number) {
      renderer.width = width
      renderer.height = height
      for (const handler of resizes) handler(width, height)
    },
    key(name: string) {
      const event = {
        name, ctrl: false, meta: false, shift: false, option: false, defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true },
      }
      for (const handler of [...keys]) handler(event)
      return event.defaultPrevented
    },
  }
}

test("pointer cannot activate growing or not-yet-presented action rows, and is dropped on close", async () => {
  const app = frameFixture({ motion: true, withMouse: true })
  let calls = 0
  const close = openManager(app.host, {
    loaderPath: "/loader.ts", currentSession: () => undefined, async loadStatus() { return status },
    actions: { async restartTui() { calls++ }, async restartService() {}, async stopService() {} },
  })
  await Promise.resolve()
  app.tick(100)
  app.present()
  app.click(15, 14)
  app.click(15, 14)
  expect(calls).toBe(0)
  app.tick(110)
  const row = app.rows.find((line) => line.content.includes("> Restart TUI"))!
  app.click(row.left, row.top)
  app.click(row.left, row.top)
  expect(calls).toBe(0)
  app.present()
  app.click(row.left, row.top)
  app.click(row.left, row.top)
  expect(calls).toBe(1)
  close()
  app.present()
  app.click(row.left, row.top)
  app.click(row.left, row.top)
  expect(calls).toBe(1)
})

test("every wide Manager opening grows and fades to its final frame; Escape reverses and retires input", async () => {
  const app = frameFixture({ motion: true })
  let reads = 0
  openManager(app.host, {
    loaderPath: "/loader.ts", currentSession: () => undefined,
    async loadStatus() { reads++; return status },
    actions: { async restartTui() {}, async restartService() {}, async stopService() {} },
  })
  await Promise.resolve()
  expect(app.liveFade).toBe(true)
  expect(app.root.backgroundColor).toBe(palette.background)
  expect(app.progress).toEqual([0])
  const innerBox = () => app.rows.filter((row) => row.content.startsWith("╭")).at(-1)!
  expect(innerBox()).toMatchObject({ left: 38, top: 9, width: 24 })
  app.tick(95)
  expect(app.progress.at(-1)).toBe(0.5)
  expect(innerBox().width).toBeGreaterThan(24)
  expect(innerBox().width).toBeLessThan(80)
  expect(innerBox().left).toBe(Math.floor((100 - innerBox().width) / 2))
  app.tick(115)
  expect(app.progress.at(-1)).toBe(1)
  expect(app.pulses.size).toBe(0)
  expect(innerBox().width).toBe(80)
  expect(app.rows.some((row) => row.content.includes("[#] OPM / Manager"))).toBe(true)
  expect(app.rows.some((row) => row.content.includes("[>] > Restart TUI"))).toBe(true)
  expect(app.key("escape")).toBe(true)
  app.tick(27)
  expect(app.progress.at(-1)).toBe(0.8)
  expect(app.active).toBe(true)
  expect(app.key("r")).toBe(true)
  expect(reads).toBe(1)
  app.tick(135)
  expect(app.active).toBe(false)
  expect(app.pulses.size).toBe(0)
  expect(app.key("r")).toBe(false)
})

test("narrow resize during Grow never restarts geometry; input and cleanup are scoped", () => {
  const app = frameFixture({ motion: true })
  let reads = 0
  const close = openManager(app.host, {
    loaderPath: "/loader.ts", currentSession: () => undefined,
    async loadStatus() { reads++; return status },
  })
  const innerBox = () => app.rows.filter((row) => row.content.startsWith("╭")).at(-1)!
  expect(innerBox()).toMatchObject({ left: 38, top: 9, width: 24 })
  app.tick(60)
  expect(innerBox().width).toBeGreaterThan(24)
  expect(innerBox().left).toBe(Math.floor((100 - innerBox().width) / 2))
  expect(app.progress.at(-1)).toBeGreaterThan(0)
  app.resize(38, 12)
  expect(app.rows.filter((row) => row.content.startsWith("╭"))).toHaveLength(1)
  expect(app.rows.some((row) => row.content.includes("OPM / Manager"))).toBe(true)
  app.resize(100, 24)
  expect(innerBox().width).toBe(80)
  app.tick(60)
  expect(innerBox().width).toBe(80)
  expect(app.key("r")).toBe(true)
  expect(reads).toBe(2)
  expect(app.progress.at(-1)).toBe(1)
  expect(app.pulses.size).toBe(0)
  close()
  expect(app.key("r")).toBe(false)
})

test("a small opening still fades, with a single border and no geometry animation", () => {
  const app = frameFixture({ motion: true, width: 38, height: 12 })
  const close = openManager(app.host, { loaderPath: "/loader.ts", currentSession: () => undefined, async loadStatus() { return status } })
  const border = () => app.rows.filter((row) => row.content.startsWith("╭"))
  expect(border()).toHaveLength(1)
  expect(border()[0]).toMatchObject({ left: 0, top: 0, width: 38 })
  expect(app.rows.some((row) => row.content.includes("OPM / Manager"))).toBe(true)
  app.tick(95)
  expect(app.progress.at(-1)).toBe(0.5)
  expect(border()).toHaveLength(1)
  expect(border()[0]).toMatchObject({ left: 0, top: 0, width: 38 })
  close()
  expect(app.pulses.size).toBe(0)
})

test.each([
  { motion: false, withFrames: true },
  { motion: undefined, withFrames: false },
])("reduced-motion and older host fixtures open and close immediately (%j)", (options) => {
  const app = frameFixture(options)
  openManager(app.host, { loaderPath: "/loader.ts", currentSession: () => undefined, async loadStatus() { return status } })
  expect(app.liveFade).toBe(false)
  expect(app.progress).toEqual([])
  expect(app.pulses.size).toBe(0)
  expect(app.rows.some((row) => row.content.includes("OPM / Manager"))).toBe(true)
  expect(app.rows.some((row) => row.content.includes("Lifecycle actions unavailable"))).toBe(true)
  expect(app.key("escape")).toBe(true)
  expect(app.active).toBe(false)
})
