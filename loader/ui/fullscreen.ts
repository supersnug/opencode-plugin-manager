interface FullscreenKey {
  readonly name: string
  readonly ctrl: boolean
  readonly meta: boolean
  readonly shift: boolean
  readonly option: boolean
  readonly super?: boolean
  readonly hyper?: boolean
  readonly eventType?: string
  readonly defaultPrevented: boolean
  preventDefault(): void
}

interface FullscreenText {
  // The host exposes parsed getter values; this surface only writes these fields.
  get content(): unknown
  set content(value: string)
  get fg(): unknown
  set fg(value: string)
  get bg(): unknown
  set bg(value: string)
  get top(): unknown
  set top(value: number)
  get left(): unknown
  set left(value: number)
  get width(): unknown
  set width(value: number)
  visible: boolean
}

interface FullscreenView {
  readonly root: {
    get backgroundColor(): unknown
    set backgroundColor(value: string)
  }
  text(options: {
    position: "absolute"
    height: 1
    wrapMode: "none"
    selectable: false
  }): FullscreenText
  onKey(handler: (event: FullscreenKey) => void): () => void
  onMouse?(handler: (event: FullscreenMouse) => void): () => void
  onResize(handler: (width: number, height: number) => void): () => void
  onFrame?(fps: number, handler: (deltaTime: number) => void): () => void
  setFade?(progress: number): void
  onCleanup(cleanup: () => void): void
  active(): boolean
  dismiss(): void
}

export interface FullscreenHost {
  readonly renderer: {
    readonly width: number
    readonly height: number
    readonly frameId?: number
    on?(event: "frame", handler: (frame: { frameId: number }) => void): unknown
    off?(event: "frame", handler: (frame: { frameId: number }) => void): unknown
    requestRender?(): void
  }
  readonly fullscreen: { push(mount: (view: FullscreenView) => void, options?: { liveFade?: boolean }): () => void }
  animationsEnabled?(): boolean
}

export const palette = {
  background: "#21141c",
  window: "#2b1b25",
  panel: "#35212d",
  hover: "#503144",
  accent: "#ff69b4",
  text: "#f5ebf0",
  muted: "#cebac6",
  success: "#a2e5b5",
  warning: "#ffda8a",
  error: "#ff9ca7",
} as const

export interface Line {
  readonly text: string
  readonly tone?: Exclude<keyof typeof palette, "background" | "window" | "panel" | "hover">
  readonly highlighted?: boolean
  readonly anchor?: string
  readonly target?: string
}

export interface FullscreenContent {
  readonly panels: readonly { readonly title?: string; readonly lines: readonly Line[] }[]
  readonly chrome?: {
    readonly title?: string
    readonly logo?: string
    readonly tab?: string
    readonly footer?: string
    readonly compactFooter?: string
    readonly scrollHints?: { readonly full: string; readonly compact: string }
  }
  readonly dialog?: Dialog
}

interface Dialog {
  readonly title: string
  readonly lines: readonly string[]
  readonly controls: readonly { readonly id: string; readonly label: string; readonly selected: boolean }[]
}

type Row = Pick<Line, "anchor" | "target"> & {
  readonly text: string
  readonly tone: NonNullable<Line["tone"]>
  readonly highlighted: boolean
}

interface Cell {
  readonly left: number
  readonly width: number
  readonly row: Row
}

interface Surface {
  render(content: FullscreenContent | ((viewport: { width: number; height: number; fits(dialog: Dialog): boolean }) => FullscreenContent)): void
  bind(key: string, action: () => void, enabled?: () => boolean): void
  onClick(handler: (id: string, activate: boolean) => void): void
  show(anchor: string): void
  visible(anchor: string): boolean
  onCleanup(cleanup: () => void): void
  dismiss(): void
}

interface FullscreenOptions {
  readonly window?: boolean
}

const growMs = 210
const fadeInMs = 190
const fadeOutMs = 135

/** A scoped, keyboard-scrollable text surface. Chrome and the Manager window are opt-in. */
export function openFullscreen(host: FullscreenHost, mount: (surface: Surface) => void, options: FullscreenOptions = {}): () => void {
  const windowed = options.window === true
  const animate = windowed && host.animationsEnabled?.() === true
  return host.fullscreen.push((view) => {
    view.root.backgroundColor = palette.background
    const animated = animate && view.setFade !== undefined && view.onFrame !== undefined
    const pool: FullscreenText[] = []
    const actions = new Map<string, { action: () => void; enabled?: () => boolean }>()
    let closed = false
    let source: Parameters<Surface["render"]>[0] = { panels: [] }
    let content: FullscreenContent = { panels: [] }
    let width = host.renderer.width
    let height = host.renderer.height
    let frame = bounds(width, height, windowed)
    let layout = arrange(content, frame.width, frame.height, windowed)
    let offset = 0
    let elapsed = animated ? 0 : growMs
    let fade = animated ? 0 : 1
    let grow = animated && frame.centered
    let closing = false
    let stopFrame: (() => void) | undefined
    let pointer: ReturnType<typeof createPointer> | undefined
    let paintedAfter: number | undefined
    const acknowledgeFrames = host.renderer.on && host.renderer.off
    if (animate) view.setFade?.(fade)

    const pageSize = () => frame.height - layout.header.length - layout.footer.length
    const end = () => Math.max(0, layout.body.length - pageSize())
    const anchors = (anchor: string) => {
      const matches = (row: Cell[]) => row.some((item) => item.row.anchor === anchor)
      return { first: layout.body.findIndex(matches), last: layout.body.findLastIndex(matches) }
    }

    function paint() {
      let used = 0
      const hits: PointerHit[] = []
      const draw = (cells: readonly Cell[], top: number, left: number, background: string, mode?: PointerHit["mode"]) => {
        for (const cell of cells) {
          const text = (pool[used] ??= view.text({
            position: "absolute",
            height: 1,
            wrapMode: "none",
            selectable: false,
          }))
          used++
          text.left = left + cell.left
          text.top = top
          text.width = cell.width
          const label = cell.row.text
          const hit = pointer && mode && fade === 1 && !closing && cell.row.target
            ? { id: cell.row.target, mode, width: Math.min(cell.width, Bun.stringWidth(label)), left: left + cell.left, top }
            : undefined
          if (hit && hit.width > 0) hits.push(hit)
          const hovered = hit && pointer?.hovered(hit)
          text.fg = palette[hovered ? "accent" : cell.row.tone]
          text.bg = hovered ? palette.hover : cell.row.highlighted ? palette.panel : background
          text.content = cell.row.highlighted ? label + " ".repeat(Math.max(0, cell.width - Bun.stringWidth(label))) : label
          text.visible = true
        }
      }
      function box(area: Area, background: string, fill = true, tone: Row["tone"] = "accent") {
        if (area.width < 2 || area.height < 2) return
        const bar = "─".repeat(area.width - 2)
        for (let row = 0; row < area.height; row++) {
          const cells = row === 0 ? [cell(`╭${bar}╮`, area.width, tone)]
            : row === area.height - 1 ? [cell(`╰${bar}╯`, area.width, tone)]
            : fill ? [cell(`│${" ".repeat(area.width - 2)}│`, area.width, tone)]
            : [cell("│", 1, tone), { ...cell("│", 1, tone), left: area.width - 1 }]
          draw(cells, area.top + row, area.left, background)
        }
      }
      if (frame.border) box({ left: 0, top: 0, width, height }, palette.background, !frame.centered)
      const growing = grow && elapsed < growMs
      if (frame.centered) {
        const progress = growing ? 1 - (1 - elapsed / growMs) ** 3 : 1
        const boxWidth = Math.round(24 + (frame.width + 2 - 24) * progress)
        const boxHeight = Math.round(5 + (frame.height + 2 - 5) * progress)
        box({
          left: Math.floor((width - boxWidth) / 2),
          top: Math.floor((height - boxHeight) / 2),
          width: boxWidth,
          height: boxHeight,
        }, palette.window)
      }
      if (!growing) {
        const background = frame.centered ? palette.window : palette.background
        const visible = [...layout.header, ...layout.body.slice(offset, offset + pageSize())]
        visible.forEach((cells, index) => draw(cells, frame.top + index, frame.left, background, "double"))
        layout.footer.forEach((cells, index) => draw(cells, frame.top + frame.height - layout.footer.length + index, frame.left, background))
        if (content.dialog) {
          const popup = dialogLayout(content.dialog, frame)
          if (popup && !closing) {
            box(popup.area, palette.panel, true, "accent")
            popup.lines.forEach((row, index) => draw(
              [{ left: 0, width: popup.area.width - 2, row }],
              popup.area.top + 1 + index, popup.area.left + 1, palette.panel,
            ))
            draw(popup.controls, popup.area.top + 1 + popup.lines.length, popup.area.left + 1, palette.panel, "single")
          }
        }
      }
      for (let index = used; index < pool.length; index++) pool[index].visible = false
      if (pointer?.replace(hits)) invalidatePaintedTargets()
    }

    function invalidatePaintedTargets() {
      if (pointer && acknowledgeFrames) paintedAfter = host.renderer.frameId
    }

    function reflow() {
      content = typeof source === "function" ? source({
        width: frame.width, height: frame.height, fits: (dialog) => Boolean(dialogLayout(dialog, frame)),
      }) : source
      layout = arrange(content, frame.width, frame.height, windowed)
      // A modal temporarily hides the body, but Cancel should restore the scrolled selection.
      if (!content.dialog) offset = Math.min(offset, end())
      paint()
    }

    function openingFrame(delta: number) {
      const previousFade = fade
      elapsed = Math.min(growMs, elapsed + delta)
      fade = Math.min(1, elapsed / fadeInMs)
      view.setFade?.(fade)
      if (grow || pointer && previousFade < 1 && fade === 1) paint()
      if (elapsed === growMs) stopFrame?.()
    }

    function dismiss() {
      if (closing || closed) return
      pointer?.reset()
      stopFrame?.()
      if (!animated || !view.active() || fade === 0) return view.dismiss()
      closing = true
      stopFrame = view.onFrame?.(60, (delta) => {
        fade = Math.max(0, fade - delta / fadeOutMs)
        if (fade === 0) return view.dismiss()
        view.setFade?.(fade)
      })
    }

    view.onCleanup(view.onResize((nextWidth, nextHeight) => {
      if (closed) return
      pointer?.reset()
      invalidatePaintedTargets()
      width = nextWidth
      height = nextHeight
      frame = bounds(width, height, windowed)
      if (!frame.centered) grow = false
      reflow()
    }))
    view.onCleanup(view.onKey((event) => {
      if (closed || !view.active() || event.defaultPrevented) return
      if (pointer?.reset()) paint()
      if (event.ctrl || event.meta || event.option || event.super || event.hyper) return
      if (closing) {
        event.preventDefault()
        return
      }
      const binding = actions.get(event.shift ? `shift+${event.name}` : event.name)
      if (binding && (binding.enabled?.() ?? true)) {
        event.preventDefault()
        if (event.eventType === "repeat" && (event.name === "return" || event.name === "enter")) return
        if (event.name !== "escape" && elapsed < growMs) openingFrame(growMs)
        binding.action()
        return
      }
      if (event.shift || content.dialog) return
      const next = scrollTarget(event.name, offset, pageSize(), end())
      if (next === undefined) return
      event.preventDefault()
      if (elapsed < growMs) openingFrame(growMs)
      if (next === offset) return
      offset = next
      paint()
    }))
    view.onCleanup(() => {
      closed = true
      stopFrame?.()
      actions.clear()
    })

    mount({
      render(next) {
        if (closed) return
        source = next
        reflow()
      },
      bind(key, action, enabled) {
        if (!closed) actions.set(key, { action, enabled })
      },
      onClick(handler) {
        if (closed || pointer || !view.onMouse) return
        const input = createPointer()
        pointer = input
        const onFrame = ({ frameId }: { frameId: number }) => {
          if (!view.active()) input.reset()
          if (paintedAfter === undefined) return
          // A mutation can arrive while the current frame is being presented.
          if (frameId > paintedAfter) paintedAfter = undefined
          else host.renderer.requestRender?.()
        }
        if (acknowledgeFrames) {
          host.renderer.on?.("frame", onFrame)
          view.onCleanup(() => host.renderer.off?.("frame", onFrame))
        }
        view.onCleanup(view.onMouse((event) => {
          if (!view.active() || closed) return
          const prevented = event.defaultPrevented
          event.preventDefault()
          event.stopPropagation()
          if (prevented || closing || fade < 1 || (grow && elapsed < growMs)) {
            input.reset()
            return
          }
          if (event.type === "scroll") {
            const repaint = input.reset()
            const scroll = event.scroll
            const next = !content.dialog && (scroll?.direction === "up" || scroll?.direction === "down")
              ? Math.min(end(), Math.max(0, offset + (scroll.direction === "up" ? -1 : 1) * Math.max(1, Math.trunc(scroll.delta))))
              : offset
            if (next === offset && !repaint) return
            offset = next
            paint()
            return
          }
          if (paintedAfter !== undefined) {
            input.reset()
            return
          }
          const result = input.handle(event)
          if (result.click) handler(result.click.id, result.click.activate)
          else if (result.repaint) paint()
        }))
        paint()
      },
      show(anchor) {
        const { first, last } = anchors(anchor)
        if (first < 0) return
        const next = Math.min(end(), first, Math.max(offset, last - pageSize() + 1))
        if (next === offset) return
        offset = next
        paint()
      },
      visible(anchor) {
        const { first, last } = anchors(anchor)
        return first >= offset && last < offset + pageSize()
      },
      onCleanup: (cleanup) => view.onCleanup(cleanup),
      dismiss,
    })
    if (animated && !closing && !closed) stopFrame = view.onFrame?.(60, openingFrame)
  }, animate ? { liveFade: true } : undefined)
}

interface Area {
  left: number
  top: number
  width: number
  height: number
}

function bounds(width: number, height: number, windowed: boolean) {
  const border = windowed && width >= 4 && height >= 4
  const popupHeight = Math.round(height * 0.7)
  const centered = windowed && width >= 78 && popupHeight >= 12
  const inner = centered ? Math.round(width * 0.8) - 2 : width - (border ? 2 : 0)
  const rows = centered ? popupHeight - 2 : height - (border ? 2 : 0)
  return { left: Math.floor((width - inner) / 2), top: Math.floor((height - rows) / 2), width: inner, height: rows, centered, border }
}

function cell(text: string, width: number, tone: Row["tone"], highlighted = false): Cell {
  return { left: 0, width, row: { text, tone, highlighted } }
}

function dialogLayout(dialog: Dialog, frame: Area) {
  const width = Math.min(58, frame.width)
  if (width < 20) return
  const lines = [
    ...wrap(dialog.title, width - 2, "accent"),
    ...dialog.lines.flatMap((text) => {
      const rows: string[] = []
      let line = ""
      for (const word of text.split(" ")) {
        const next = line ? `${line} ${word}` : word
        if (line && Bun.stringWidth(next) > width - 2) {
          rows.push(line)
          line = word
        } else line = next
      }
      return [...rows, line].flatMap((row) => wrap(row, width - 2, "text"))
    }),
  ]
  let left = 0
  const buttons = dialog.controls.map((control) => {
    const label = `${control.selected ? "> " : "  "}${control.label}`
    const width = Bun.stringWidth(label)
    return cell(label, width, "accent")
  })
  const gaps = Math.max(0, buttons.length - 1)
  const available = width - 2 - buttons.reduce((sum, button) => sum + button.width, 0)
  if (available < gaps) return
  const gap = gaps ? Math.min(3, Math.floor(available / gaps)) : 0
  const controls = buttons.map((button, index): Cell => {
    const control = dialog.controls[index]
    const positioned = { ...button, left, row: { ...button.row, target: control.id } }
    left += button.width + gap
    return positioned
  })
  // Leave the Manager title and footer visible; never accept a hidden confirmation.
  const height = lines.length + 2 + Number(controls.length > 0)
  if (height > frame.height - 2) return
  return {
    lines,
    controls,
    area: { width, height, left: frame.left + Math.floor((frame.width - width) / 2), top: frame.top + Math.floor((frame.height - height) / 2) },
  }
}

function arrange(content: FullscreenContent, width: number, height: number, windowed: boolean) {
  const header: Cell[][] = []
  const body: Cell[][] = []
  const footer: Cell[][] = []
  if (width < 1 || height < 1) return { header, body, footer }

  const margin = !windowed && width >= 8 ? 1 : 0
  const inner = width - 2 * margin
  const columns = inner >= 73 ? 2 : 1
  const gap = columns - 1

  for (let first = 0; !content.dialog && first < content.panels.length; first += columns) {
    const panels = content.panels.slice(first, first + columns)
    const columnWidth = Math.floor((inner - gap * (panels.length - 1)) / panels.length)
    const rows: Cell[][] = []
    panels.forEach((panel, index) => {
      const left = margin + index * (columnWidth + gap)
      const width = index === panels.length - 1 ? inner - left + margin : columnWidth
      const lines = [
        ...(panel.title === undefined ? [] : wrap(panel.title, width, "accent", true)),
        ...panel.lines.flatMap((line) => wrap(line.text, width, line.tone ?? "text", line.highlighted)
          .map((row) => ({ ...row, anchor: line.anchor, target: line.target }))),
      ]
      lines.forEach((row, index) => (rows[index] ??= []).push({ left, width, row }))
    })
    if (body.length && rows.length) body.push([])
    for (const row of rows) body.push(row)
  }

  const title = content.chrome?.title
  if (title && height >= 2) {
    const tab = content.chrome?.tab
    const logo = inner >= 23 ? content.chrome?.logo : undefined
    const label = (logo ?? "") + title
    const tabWidth = tab && inner >= Bun.stringWidth(label) + Bun.stringWidth(tab) + 2 ? Bun.stringWidth(tab) : 0
    const row = wrap(label, inner - tabWidth, "accent", true)[0]
    header.push([
      { left: margin, width: inner - tabWidth, row },
      ...(tabWidth && tab ? [{ ...cell(tab, tabWidth, "accent", true), left: margin + inner - tabWidth }] : []),
    ])
  }
  const hints = content.chrome?.footer
  if (hints && height >= 3) {
    const available = windowed ? 1 : Math.max(1, Math.min(3, height - header.length - 1))
    const fit = (full: string, compact?: string) => {
      const rows = wrap(full, inner, "accent", true)
      return (rows.length > available && compact ? wrap(compact, inner, "accent", true) : rows).slice(0, available)
    }
    const compact = content.chrome?.compactFooter
    const scrollHints = content.chrome?.scrollHints
    const fitted = fit(hints, compact)
    const shown = scrollHints && body.length > height - header.length - fitted.length
      ? fit(`${hints} · ${scrollHints.full}`, `${compact ?? hints} · ${scrollHints.compact}`)
      : fitted
    footer.push(...shown.map((row) => [{ left: margin, width: inner, row }]))
  }
  return { header, body, footer }
}

function scrollTarget(key: string, offset: number, page: number, end: number): number | undefined {
  switch (key) {
    case "up":
      return Math.max(0, offset - 1)
    case "down":
      return Math.min(end, offset + 1)
    case "pageup":
      return Math.max(0, offset - page)
    case "pagedown":
      return Math.min(end, offset + page)
    case "home":
      return 0
    case "end":
      return end
  }
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })

function wrap(text: string, width: number, tone: Row["tone"], highlighted = false): Row[] {
  // Treat dynamic paths, IDs and titles as plain text, including embedded control characters.
  const safe = text.replace(/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu, "\ufffd")
  const rows: Row[] = []
  let line = ""
  let cells = 0
  for (const { segment } of graphemes.segment(safe)) {
    const size = Bun.stringWidth(segment)
    if (cells + size > width && line) {
      rows.push({ text: line, tone, highlighted })
      line = ""
      cells = 0
    }
    line += size > width ? "\ufffd" : segment
    cells += size > width ? 1 : size
  }
  rows.push({ text: line, tone, highlighted })
  return rows
}
import { createPointer, type FullscreenMouse, type PointerHit } from "./pointer"
