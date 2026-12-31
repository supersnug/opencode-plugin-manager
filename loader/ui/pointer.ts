export interface FullscreenMouse {
  readonly type: "down" | "up" | "move" | "drag" | "drag-end" | "drop" | "over" | "out" | "scroll"
  readonly x: number
  readonly y: number
  readonly button: number
  readonly modifiers: { readonly shift: boolean; readonly alt: boolean; readonly ctrl: boolean }
  readonly scroll?: { readonly direction: "up" | "down" | "left" | "right"; readonly delta: number }
  readonly isDragging?: boolean
  readonly defaultPrevented: boolean
  preventDefault(): void
  stopPropagation(): void
}

export interface PointerHit {
  readonly id: string
  readonly mode: "single" | "double"
  readonly left: number
  readonly top: number
  readonly width: number
}

type Point = Pick<FullscreenMouse, "x" | "y">
type Gesture = Point & { hit: PointerHit; time: number }

const doubleClickMs = 400
const samePoint = (a: Point, b: Point) => a.x === b.x && a.y === b.y
const contains = (hit: PointerHit, point: Point) =>
  point.y === hit.top && point.x >= hit.left && point.x < hit.left + hit.width

export function createPointer(now = () => performance.now()) {
  let targets: readonly PointerHit[] = []
  let hover: Point | undefined
  let press: Gesture | undefined
  let first: Gesture | undefined
  let completed: Gesture | undefined

  function disarm() {
    first = undefined
    press = undefined
  }

  function reset() {
    disarm()
    const repaint = hover !== undefined
    hover = undefined
    return repaint
  }

  return {
    replace(next: readonly PointerHit[]) {
      if (targets.length === next.length && targets.every((hit, index) => {
        const row = next[index]
        return hit.id === row.id && hit.mode === row.mode && hit.left === row.left && hit.top === row.top && hit.width === row.width
      })) return false
      targets = next
      disarm()
      return true
    },
    reset,
    hovered(hit: PointerHit) {
      return hover !== undefined && contains(hit, hover)
    },
    handle(event: FullscreenMouse): { repaint?: boolean; click?: { id: string; activate: boolean } } {
      const { x, y, type } = event
      // OpenTUI also synthesizes over/out after repainting; neither is evidence of physical movement.
      if (type === "over" || type === "out") return {}
      if (event.isDragging || type === "drag" || type === "drag-end" || type === "drop"
        || event.modifiers.ctrl || event.modifiers.alt || event.modifiers.shift) return { repaint: reset() }

      const hit = targets.find((target) => contains(target, event))
      if (type === "move") {
        if ((press && !samePoint(press, event)) || (first && !samePoint(first, event))) disarm()
        if (completed && !samePoint(completed, event)) completed = undefined
        const point = hover
        const previous = point && targets.find((target) => contains(target, point))
        hover = hit ? { x, y } : undefined
        return { repaint: previous !== hit }
      }

      if (event.button !== 0 || !hit || (type !== "down" && type !== "up")) {
        disarm()
        return {}
      }
      const time = now()
      // A trailing click belongs to the completed gesture even if a modal swapped the target.
      if (completed && time - completed.time <= doubleClickMs && samePoint(completed, event)) {
        disarm()
        return {}
      }

      if (type === "down") {
        if (first && (first.hit !== hit || !samePoint(first, event))) disarm()
        press = { x, y, hit, time }
        return {}
      }
      if (!press || press.hit !== hit || !samePoint(press, event)) {
        disarm()
        return {}
      }
      press = undefined
      const activate = hit.mode === "single" || Boolean(first && first.hit === hit && samePoint(first, event)
        && time - first.time <= doubleClickMs)
      if (activate) {
        disarm()
        completed = { x, y, hit, time }
      } else first = { x, y, hit, time }
      return { click: { id: hit.id, activate } }
    },
  }
}
