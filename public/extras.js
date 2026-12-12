/* CCTV extras: all-cameras grid, clock overlay, night view, siren. */
(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  let app, audio;
  document.addEventListener("pointerdown", () => { try { audio = audio || new AudioContext(); audio.resume(); } catch (e) {} });

  const clock = () => new Date().toLocaleString();
  const grid = $("grid"), tiles = new Map(); // key -> tile element

  function updateGrid() {
    const sources = grid.hidden ? [] : app.sources();
    tiles.forEach((el, key) => { if (!sources.some(s => s.key === key)) { el.querySelector("video").srcObject = null; el.remove(); tiles.delete(key); } });
    sources.forEach(s => {
      let el = tiles.get(s.key);
      if (!el) {
        el = document.createElement("button");
        el.innerHTML = '<video muted playsinline autoplay></video><span class="name"></span>';
        el.dataset.key = s.key;
        el.onclick = () => { if (s.key !== "self") { app.watch(s.key); grid.hidden = true; updateGrid(); } };
        $("tiles").appendChild(el); tiles.set(s.key, el);
      }
      const v = el.querySelector("video");
      if (v.srcObject !== s.stream) { v.srcObject = s.stream; v.play().catch(() => {}); }
      el.querySelector(".name").textContent = s.name + " · " + new Date().toLocaleTimeString();
    });
    $("gridEmpty").hidden = sources.length > 0;
  }

  $("btnGrid").onclick = () => { grid.hidden = false; updateGrid(); };
  $("gridClose").onclick = () => { grid.hidden = true; updateGrid(); };
  $("btnNight").onclick = () => {
    const on = $("remoteVideo").classList.toggle("night");
    $("btnNight").classList.toggle("rec", on);
  };
  $("btnSiren").onclick = () => app.toast(app.sendSiren() ? "Siren sent." : "That device isn't connected.");

  window.CCTVExtras = {
    init(a) { app = a; setInterval(() => { $("clock").textContent = clock(); updateGrid(); }, 1000); },
    stamp(ctx, w, h) { // burn date and time into a snapshot
      const size = Math.max(12, Math.round(w / 40));
      ctx.font = size + "px monospace"; ctx.lineWidth = 3; ctx.strokeStyle = "#000"; ctx.fillStyle = "#fff";
      ctx.strokeText(clock(), size / 2, h - size / 2); ctx.fillText(clock(), size / 2, h - size / 2);
    },
    siren() {
      app.toast("🚨 Siren triggered from another device");
      if (!audio) return;
      const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime;
      o.type = "square"; g.gain.value = 0.5;
      for (let i = 0; i < 10; i++) o.frequency.setValueAtTime(i % 2 ? 1300 : 800, t + i * 0.5);
      o.connect(g); g.connect(audio.destination); o.start(); o.stop(t + 5);
    }
  };
})();
