// Draw into a transparent bitmap. The white pad is only a CSS background.
// Coordinates stay in bitmap space when the viewport changes orientation.
type Dot = { x: number; y: number };
export function signaturePad(
  dialog: HTMLDialogElement,
  accept: (file: File, repeat: boolean) => void,
) {
  const canvas = dialog.querySelector("canvas")!;
  const reuse = dialog.querySelector<HTMLInputElement>("input")!;
  const button = (id: string) =>
    dialog.querySelector<HTMLButtonElement>("#" + id)!;
  const undo = button("undo-stroke"),
    use = button("use-drawing");
  const hint = dialog.querySelector<HTMLElement>("[role=status]")!;
  const strokes: Dot[][] = [];
  let active: { id: number; points: Dot[] } | undefined;
  let saving = false;
  let generation = 0;
  const context = canvas.getContext("2d");

  function controls() {
    use.disabled = undo.disabled = !strokes.length || !!active || saving;
    reuse.disabled = saving;
  }
  function line(from: Dot, to: Dot) {
    if (!context) return;
    context.beginPath();
    context.moveTo(from.x, from.y);
    context.lineTo(to.x, to.y);
    context.stroke();
  }
  function redraw() {
    active = undefined;
    context?.clearRect(0, 0, canvas.width, canvas.height);
    for (const stroke of strokes)
      for (let i = 1; i < stroke.length; i++) line(stroke[i - 1], stroke[i]);
    controls();
  }
  function reset() {
    generation++;
    saving = false;
    strokes.length = 0;
    reuse.checked = false;
    hint.textContent = "";
    redraw();
  }
  function point(e: PointerEvent) {
    const box = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - box.left) * canvas.width) / box.width,
      y: ((e.clientY - box.top) * canvas.height) / box.height,
    };
  }
  canvas.onpointerdown = (event) => {
    if (active) return redraw();
    if (!context || saving || event.button !== 0 || !event.isPrimary) return;
    if (strokes.length >= 64) {
      hint.textContent = "Undo a stroke before adding another.";
      return;
    }
    event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    active = { id: event.pointerId, points: [point(event)] };
    controls();
  };
  function extend(event: PointerEvent) {
    if (!active || active.id !== event.pointerId) return;
    const last = active.points.at(-1)!,
      next = point(event);
    if (
      active.points.length >= 4096 ||
      next.x < 0 ||
      next.x > canvas.width ||
      next.y < 0 ||
      next.y > canvas.height
    ) {
      redraw();
      hint.textContent = "Keep the stroke inside the white area. Try it again.";
      return;
    }
    if (Math.hypot(next.x - last.x, next.y - last.y) < 1) return;
    line(last, next);
    active.points.push(next);
  }
  canvas.onpointermove = extend;
  canvas.onpointerup = (event) => {
    extend(event);
    if (!active || active.id !== event.pointerId) return;
    const points = active.points;
    active = undefined;
    // A tap or a tiny finger wobble should never create a stamp.
    if (
      !points.some(
        (p) => Math.hypot(p.x - points[0].x, p.y - points[0].y) >= 12,
      )
    ) {
      redraw();
      hint.textContent = "Draw a line with your finger, pen or mouse.";
      return;
    }
    hint.textContent = "";
    strokes.push(points);
    controls();
  };
  canvas.onlostpointercapture = canvas.onpointercancel = (event) => {
    if (active?.id === event.pointerId) redraw();
  };
  window.addEventListener("resize", () => {
    if (active) redraw();
  });
  undo.onclick = () => {
    strokes.pop();
    hint.textContent = "";
    redraw();
  };
  button("cancel-drawing").onclick = () => dialog.close();
  dialog.onclose = reset;
  dialog.onkeydown = (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
      event.preventDefault();
      if (!event.shiftKey) undo.click();
    }
  };
  use.onclick = () => {
    if (use.disabled) return;
    const current = generation;
    saving = true;
    controls();
    canvas.toBlob((blob) => {
      if (!dialog.open || generation !== current) return;
      if (!blob) {
        saving = false;
        controls();
        hint.textContent =
          "Couldn’t prepare this drawing. Try again or choose Add PNG.";
        return;
      }
      const repeat = reuse.checked;
      dialog.close();
      accept(new File([blob], "drawing.png", { type: "image/png" }), repeat);
    }, "image/png");
  };
  return () => {
    reset();
    if (context) {
      context.strokeStyle = "#172846";
      context.lineCap = context.lineJoin = "round";
      context.lineWidth = 7;
    } else hint.textContent = "Drawing is unavailable. Choose Add PNG instead.";
    dialog.showModal();
  };
}
