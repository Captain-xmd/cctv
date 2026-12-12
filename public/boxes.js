/* Light green boxes around movement and faces, on the watched video and on your own preview. */
(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const toggle = $("boxesOn");
  const faces = new Map(); // video element -> face rectangles (fractions of the picture)
  let loading = null, busy = false;
  toggle.checked = localStorage.getItem("cctv-boxes") !== "0";
  toggle.addEventListener("change", () => localStorage.setItem("cctv-boxes", toggle.checked ? "1" : "0"));

  function load() { // face detector is only downloaded when boxes are switched on
    return loading || (loading = new Promise((res, rej) => {
      const s = document.createElement("script");
      s.src = "/vendor/face-api.js"; s.onload = res; s.onerror = rej;
      document.head.appendChild(s);
    }).then(() => faceapi.nets.tinyFaceDetector.loadFromUri("/vendor")).catch(e => {
      console.warn(e); loading = null; throw e;
    }));
  }

  const views = () => [
    { video: $("remoteVideo"), parent: $("stage"), key: window.CCTVMotion.watching(), cover: false },
    { video: $("localVideo"), parent: $("pip"), key: "self", cover: true }
  ];

  async function findFaces() {
    if (busy || !toggle.checked || document.hidden) return;
    busy = true;
    try {
      await load();
      for (const { video } of views()) {
        if (!video.srcObject || !video.videoWidth) { faces.delete(video); continue; }
        const found = await faceapi.detectAllFaces(video, new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 }));
        faces.set(video, found.map(f => ({ x: f.box.x / video.videoWidth, y: f.box.y / video.videoHeight, w: f.box.width / video.videoWidth, h: f.box.height / video.videoHeight, label: "Face" })));
      }
    } catch (e) { /* motion boxes still work without the face detector */ }
    busy = false;
  }

  function draw() {
    for (const { video, parent, key, cover } of views()) {
      let layer = parent.querySelector(".boxes");
      if (!layer) { layer = document.createElement("div"); layer.className = "boxes"; video.after(layer); }
      layer.textContent = "";
      if (!toggle.checked || !video.srcObject || !video.videoWidth) continue;
      // where the picture really is on screen (allows for letterboxing, cropping and zoom)
      const v = video.getBoundingClientRect(), p = parent.getBoundingClientRect();
      const k = (cover ? Math.max : Math.min)(v.width / video.videoWidth, v.height / video.videoHeight);
      const w = video.videoWidth * k, h = video.videoHeight * k;
      const left = v.left - p.left - parent.clientLeft + (v.width - w) / 2, top = v.top - p.top - parent.clientTop + (v.height - h) / 2;
      const mirrored = video.classList.contains("mirror");
      const list = [...(faces.get(video) || [])], m = key && window.CCTVMotion.box(key);
      if (m) list.push(m);
      list.forEach(b => {
        const el = document.createElement("div");
        const x = mirrored ? 1 - b.x - b.w : b.x;
        el.style.cssText = `left:${left + x * w}px;top:${top + b.y * h}px;width:${b.w * w}px;height:${b.h * h}px`;
        el.innerHTML = "<span></span>"; el.firstChild.textContent = b.label;
        layer.appendChild(el);
      });
    }
  }
  setInterval(findFaces, 500);
  setInterval(draw, 100);
})();
