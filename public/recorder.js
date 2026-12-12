/* CCTV recorder: saves camera streams as video files, split into segments.
   Chrome/Edge on a computer: writes straight into a folder you pick (low memory, fine for hours).
   Other browsers / phones: each segment is downloaded as a file. */
(() => {
  "use strict";
  const MIME = ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"]
    .find(t => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || "";
  const EXT = MIME.startsWith("video/mp4") ? "mp4" : "webm";
  const SEG_FOLDER_MS = 10 * 60 * 1000;  // new file every 10 min when writing to a folder
  const SEG_DOWNLOAD_MS = 5 * 60 * 1000; // every 5 min when downloading (kept in memory until then)
  const canFolder = "showDirectoryPicker" in window;
  let dir = null;
  let onChange = () => {};
  const sessions = new Map(); // key -> { getStream, label, started, seg, opening }

  const pad = n => String(n).padStart(2, "0");
  function stamp(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + "_" + pad(d.getHours()) + "-" + pad(d.getMinutes()) + "-" + pad(d.getSeconds()); }
  function safe(s) { return String(s).replace(/[^a-z0-9_-]+/gi, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "camera"; }
  function isLive(stream) { return !!stream && stream.getVideoTracks().some(t => t.readyState === "live"); }

  async function pickFolder() {
    if (!canFolder || dir) return;
    try { dir = await window.showDirectoryPicker({ id: "cctv-recordings", mode: "readwrite", startIn: "videos" }); }
    catch (e) { dir = null; } // cancelled: fall back to downloads
  }

  function download(blob, name) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  async function finish(seg) {
    try {
      await seg.writeQ;
      if (seg.writer) await seg.writer.close();
      else if (seg.chunks.length) download(new Blob(seg.chunks, { type: MIME || "video/webm" }), seg.name);
    } catch (e) { console.warn("Saving recording failed:", e); }
    onChange();
  }

  function endSegment(s) {
    const seg = s.seg;
    s.seg = null;
    if (seg && seg.rec.state !== "inactive") { try { seg.rec.stop(); } catch (e) {} }
  }

  async function openSegment(s) {
    if (s.opening || s.seg || !sessions.has(s.key)) return;
    const stream = s.getStream();
    if (!isLive(stream)) { onChange(); return; } // wait until the feed comes back
    s.opening = true;
    const name = safe(s.label) + "_" + stamp(new Date()) + "." + EXT;
    let writer = null;
    if (dir) {
      try { writer = await (await dir.getFileHandle(name, { create: true })).createWritable(); }
      catch (e) { console.warn("Folder write failed, switching to downloads:", e); dir = null; }
    }
    if (!sessions.has(s.key)) { s.opening = false; if (writer) writer.abort().catch(() => {}); return; }
    const opts = { videoBitsPerSecond: 2500000 };
    if (MIME) opts.mimeType = MIME;
    const rec = new MediaRecorder(stream, opts);
    const seg = { rec, name, writer, stream, chunks: [], t0: Date.now(), writeQ: Promise.resolve() };
    s.seg = seg;
    s.opening = false;
    rec.ondataavailable = e => {
      if (e.data && e.data.size) {
        if (seg.writer) seg.writeQ = seg.writeQ.then(() => seg.writer.write(e.data)).catch(err => console.warn(err));
        else seg.chunks.push(e.data);
      }
      onChange();
      if (s.seg === seg && Date.now() - seg.t0 >= (seg.writer ? SEG_FOLDER_MS : SEG_DOWNLOAD_MS)) {
        endSegment(s);
        openSegment(s);
      }
    };
    rec.onstop = () => { if (s.seg === seg) s.seg = null; finish(seg); };
    rec.onerror = () => { if (s.seg === seg) endSegment(s); };
    rec.start(1000);
    onChange();
  }

  // Self-healing: if a feed dropped and came back without notice, start a new file.
  setInterval(() => sessions.forEach(s => { if (!s.seg) openSegment(s); }), 5000);

  const api = {
    supported: !!window.MediaRecorder,
    pickFolder,
    folderMode: () => !!dir,
    setOnChange(fn) { onChange = fn; },
    async start(key, getStream, label) {
      if (!window.MediaRecorder) throw new Error("This browser can't record video.");
      await pickFolder();
      const s = { key, getStream, label, started: Date.now(), seg: null, opening: false };
      sessions.set(key, s);
      await openSegment(s);
    },
    stop(key) {
      const s = sessions.get(key);
      if (!s) return;
      sessions.delete(key);
      endSegment(s);
      onChange();
    },
    // call whenever the stream behind a key may have changed (reconnect, camera flip, device left)
    streamChanged(key) {
      const s = sessions.get(key);
      if (!s) return;
      const cur = s.getStream();
      if (s.seg && (s.seg.stream !== cur || !isLive(cur))) endSegment(s);
      if (!s.seg) openSegment(s);
      onChange();
    },
    status(key) {
      const s = sessions.get(key);
      return s ? { elapsed: Date.now() - s.started, waiting: !s.seg } : null;
    },
    any: () => sessions.size > 0
  };
  window.CCTVRec = api;
})();
