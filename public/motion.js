/* Motion detection: compares small grayscale frames of every camera this device can see. */
(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const W = 64, H = 48;
  const canvas = document.createElement("canvas"); canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const feeds = new Map(); // key -> { video, stream, prev, warm, hits, last, alerted, auto }
  const box = document.createElement("div");
  box.style.cssText = "position:fixed;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none";
  document.body.appendChild(box);
  let app, audio;

  const on = $("motionOn"), rec = $("motionRec"), sens = $("motionSens");
  on.checked = localStorage.getItem("cctv-motion") === "1";
  rec.checked = localStorage.getItem("cctv-motion-rec") === "1";
  sens.value = localStorage.getItem("cctv-motion-sens") || "6";
  function unlock() { try { audio = audio || new AudioContext(); audio.resume(); } catch (e) {} }
  document.addEventListener("pointerdown", unlock, { once: true });
  on.addEventListener("change", () => {
    localStorage.setItem("cctv-motion", on.checked ? "1" : "0");
    if (on.checked) { unlock(); if (window.Notification && Notification.permission === "default") Notification.requestPermission(); }
  });
  rec.addEventListener("change", () => { localStorage.setItem("cctv-motion-rec", rec.checked ? "1" : "0"); if (rec.checked) CCTVRec.pickFolder(); });
  sens.addEventListener("change", () => localStorage.setItem("cctv-motion-sens", sens.value));

  function beep() {
    if (!audio) return;
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = 880; g.gain.value = 0.15;
    o.connect(g); g.connect(audio.destination); o.start(); o.stop(audio.currentTime + 0.25);
  }
  function alertMotion(name, video) {
    const li = document.createElement("div");
    const c = document.createElement("canvas");
    c.width = 480; c.height = Math.round(480 * video.videoHeight / video.videoWidth);
    c.getContext("2d").drawImage(video, 0, 0, c.width, c.height);
    CCTVExtras.stamp(c.getContext("2d"), c.width, c.height);
    const link = document.createElement("a"), img = document.createElement("img");
    link.href = img.src = c.toDataURL("image/jpeg", 0.8);
    link.download = "motion-" + Date.now() + ".jpg";
    link.appendChild(img);
    li.append(link, new Date().toLocaleTimeString() + " · " + name);
    $("motionLog").prepend(li);
    while ($("motionLog").children.length > 20) $("motionLog").lastChild.remove();
    app.toast("🚨 Movement: " + name);
    beep();
    if (window.Notification && Notification.permission === "granted" && navigator.serviceWorker) {
      navigator.serviceWorker.ready.then(r => r.showNotification("Movement detected", { body: name, tag: "motion" })).catch(() => {});
    }
  }

  function remove(key) {
    const f = feeds.get(key);
    if (!f) return;
    if (f.auto) CCTVRec.stop(key);
    f.video.srcObject = null; f.video.remove(); feeds.delete(key);
  }

  function check(key, src) {
    let f = feeds.get(key);
    if (!f || f.stream !== src.stream) {
      const auto = f && f.auto;
      if (f) { f.auto = false; remove(key); }
      const video = document.createElement("video");
      video.muted = true; video.playsInline = true; video.srcObject = src.stream;
      box.appendChild(video);
      f = { video, stream: src.stream, prev: null, warm: 8, hits: 0, last: 0, alerted: 0, auto };
      feeds.set(key, f);
    }
    if (f.video.paused) f.video.play().catch(() => {});
    if (!f.video.videoWidth) return false;
    ctx.drawImage(f.video, 0, 0, W, H);
    const d = ctx.getImageData(0, 0, W, H).data, g = new Float32Array(W * H);
    let mean = 0;
    for (let i = 0; i < g.length; i++) { g[i] = 0.3 * d[i * 4] + 0.6 * d[i * 4 + 1] + 0.1 * d[i * 4 + 2]; mean += g[i]; }
    mean /= g.length;
    for (let i = 0; i < g.length; i++) g[i] -= mean; // ignore overall light changes
    let changed = 0, x1 = W, y1 = H, x2 = 0, y2 = 0;
    if (f.prev) for (let i = 0; i < g.length; i++) if (Math.abs(g[i] - f.prev[i]) > 22) {
      changed++;
      const x = i % W, y = Math.floor(i / W);
      x1 = Math.min(x1, x); x2 = Math.max(x2, x); y1 = Math.min(y1, y); y2 = Math.max(y2, y);
    }
    f.prev = g;
    if (f.warm > 0) { f.warm--; return false; }
    const needed = (11 - Number(sens.value)) * 0.006; // share of the picture that must change
    f.hits = changed / g.length > needed ? f.hits + 1 : 0;
    const now = Date.now();
    if (f.hits >= 1) f.box = { x: x1 / W, y: y1 / H, w: (x2 - x1 + 1) / W, h: (y2 - y1 + 1) / H, label: "Movement", t: now };
    if (f.hits >= 2 && on.checked) {
      if (now - f.last > 10000 && now - f.alerted > 15000) { f.alerted = now; alertMotion(src.name, f.video); }
      f.last = now;
      if (rec.checked && !f.auto && !CCTVRec.status(key) && CCTVRec.supported) {
        f.auto = true;
        CCTVRec.start(key, src.getStream, src.name + "-motion").catch(() => { f.auto = false; });
      }
    }
    if (f.auto && now - f.last > 20000) { f.auto = false; CCTVRec.stop(key); }
    return on.checked && now - f.last < 3000;
  }

  window.CCTVMotion = {
    watching: () => app && app.watching(),
    box(key) { const f = feeds.get(key); return f && f.box && Date.now() - f.box.t < 600 ? f.box : null; },
    init(a) {
      app = a;
      setInterval(() => {
        const sources = on.checked || $("boxesOn").checked ? app.sources() : [];
        feeds.forEach((f, key) => { if (!sources.some(s => s.key === key)) remove(key); });
        let watched = false;
        sources.forEach(s => { if (check(s.key, s) && s.key === app.watching()) watched = true; });
        $("stage").classList.toggle("motion", watched);
      }, 300);
    }
  };
})();
