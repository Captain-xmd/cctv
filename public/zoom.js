/* Digital zoom on the watched video: pinch, mouse wheel, drag, double-tap, +/- buttons. */
(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const stage = $("stage"), v = $("remoteVideo"), pts = new Map();
  let z = 1, x = 0, y = 0, lastTap = 0;

  function content() { // size of the picture inside the letterboxed video element
    const W = v.clientWidth, H = v.clientHeight, vw = v.videoWidth || W, vh = v.videoHeight || H;
    const k = Math.min(W / vw, H / vh) || 1;
    return { W, H, w: vw * k, h: vh * k, k };
  }
  function apply() {
    const c = content(), mx = Math.max(0, (c.w * z - c.W) / 2), my = Math.max(0, (c.h * z - c.H) / 2);
    x = Math.min(mx, Math.max(-mx, x)); y = Math.min(my, Math.max(-my, y));
    v.style.transform = `translate(${x}px,${y}px) scale(${z})`;
    v.style.touchAction = z > 1 ? "none" : "pan-y";
    $("zoomLevel").textContent = z.toFixed(1) + "×";
  }
  function zoomTo(n, cx, cy) { // keep the point (cx, cy), measured from the centre, in place
    n = Math.min(8, Math.max(1, n));
    x = cx - (cx - x) * n / z; y = cy - (cy - y) * n / z; z = n;
    apply();
  }
  const rel = e => { const r = stage.getBoundingClientRect(); return { x: e.clientX - r.left - r.width / 2, y: e.clientY - r.top - r.height / 2 }; };
  const pair = () => { const [a, b] = [...pts.values()]; return { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };

  v.addEventListener("wheel", e => { e.preventDefault(); const p = rel(e); zoomTo(z * (e.deltaY < 0 ? 1.15 : 1 / 1.15), p.x, p.y); }, { passive: false });
  v.addEventListener("pointerdown", e => {
    v.setPointerCapture(e.pointerId); pts.set(e.pointerId, rel(e));
    const now = Date.now(), p = rel(e);
    if (pts.size === 1 && now - lastTap < 300) zoomTo(z > 1 ? 1 : 2.5, p.x, p.y);
    lastTap = now;
  });
  v.addEventListener("pointermove", e => {
    const old = pts.get(e.pointerId);
    if (!old) return;
    const before = pts.size === 2 ? pair() : null, p = rel(e);
    pts.set(e.pointerId, p);
    if (before) {
      const after = pair();
      x += after.x - before.x; y += after.y - before.y;
      zoomTo(z * (after.d / (before.d || 1)), after.x, after.y);
    } else if (z > 1) { x += p.x - old.x; y += p.y - old.y; apply(); }
  });
  for (const t of ["pointerup", "pointercancel"]) v.addEventListener(t, e => pts.delete(e.pointerId));
  $("btnZoomIn").addEventListener("click", () => zoomTo(z * 1.4, 0, 0));
  $("btnZoomOut").addEventListener("click", () => zoomTo(z / 1.4, 0, 0));
  $("zoomLevel").addEventListener("click", () => zoomTo(1, 0, 0));
  window.addEventListener("resize", apply);

  window.CCTVZoom = {
    reset() { z = 1; x = y = 0; apply(); },
    crop() { // visible part of the picture, in video pixels (for snapshots)
      const c = content(), w = Math.min(c.w, c.W / z), h = Math.min(c.h, c.H / z);
      return { x: (c.w / 2 - x / z - w / 2) / c.k, y: (c.h / 2 - y / z - h / 2) / c.k, w: w / c.k, h: h / c.k };
    }
  };
})();
