/* CCTV Monitor — WebRTC (PeerJS) two-way camera between devices in a "room". */
(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const PREFIX = "cctvmon-v2-";
  const MAX_SLOTS = 6;
  const HEARTBEAT_MS = 4000;
  const PEER_TIMEOUT_MS = 20000;

  /* ---------- toast & status ---------- */
  let toastTimer;
  function toast(msg, err) {
    const t = $("toast");
    t.textContent = msg;
    t.className = "toast show" + (err ? " err" : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), 4500);
  }
  function setStatus(state, text) {
    const c = $("conn");
    c.className = "conn" + (state === "ok" ? " ok" : state === "bad" ? " bad" : "");
    c.textContent = text;
  }

  /* ---------- room ---------- */
  const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
  function newRoomCode() {
    let s = "";
    for (const b of crypto.getRandomValues(new Uint8Array(8))) s += ALPHABET[b % ALPHABET.length];
    return s;
  }
  function cleanCode(s) { return String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 32); }
  function roomFromUrl() { const m = location.hash.match(/room=([a-z0-9]+)/i); return m ? cleanCode(m[1]) : ""; }
  function goToRoom(code) {
    code = cleanCode(code);
    if (code.length < 4) { toast("Room code must be at least 4 letters/numbers.", true); return; }
    localStorage.setItem("cctv-room", code);
    location.hash = "room=" + code;
    location.reload();
  }

  let room = roomFromUrl() || localStorage.getItem("cctv-room") || newRoomCode();
  if (room.length < 4) room = newRoomCode();
  localStorage.setItem("cctv-room", room);
  history.replaceState(null, "", "#room=" + room);
  window.addEventListener("hashchange", () => { const r = roomFromUrl(); if (r && r !== room) goToRoom(r); });
  $("roomCode").textContent = room;
  const shareUrl = () => location.origin + location.pathname + "#room=" + room;

  /* ---------- identity ---------- */
  const isPhone = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  let myName = localStorage.getItem("cctv-name");
  if (!myName) {
    myName = (isPhone ? "Phone " : "Laptop ") + Math.random().toString(36).slice(2, 6);
    localStorage.setItem("cctv-name", myName);
  }
  const nameInput = $("nameInput");
  nameInput.value = myName;
  function showWho() { $("whoami").textContent = (isPhone ? "📱 " : "💻 ") + myName + " · room " + room; }
  showWho();
  nameInput.addEventListener("change", () => {
    myName = nameInput.value.trim().slice(0, 30) || myName;
    nameInput.value = myName;
    localStorage.setItem("cctv-name", myName);
    showWho(); broadcastHello();
  });

  /* ---------- state ---------- */
  let peer = null, mySlot = 0, iceServers = null;
  const peers = new Map();    // peerId -> { conn, name, live, lastSeen, outCall, inCall, stream }
  const pending = new Map();  // peerId -> time a connect attempt started
  let localStream = null;
  let facing = isPhone ? "environment" : "user";
  let watchingId = null, userStoppedWatching = false;
  let wakeLock = null;
  let wantLive = false; // the user wants this camera on (survives the phone pausing it)

  const stage = $("stage"), remoteVideo = $("remoteVideo"), localVideo = $("localVideo");

  /* ---------- signalling / discovery ---------- */
  async function loadIce() {
    try {
      const r = await fetch("/api/ice", { cache: "no-store" });
      if (r.ok) { const j = await r.json(); if (Array.isArray(j.iceServers) && j.iceServers.length) return j.iceServers; }
    } catch (e) { /* offline or running without the API */ }
    return [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }];
  }

  function slotId(n) { return PREFIX + room + "-" + n; }

  function startPeer(slot) {
    setStatus("", "connecting…");
    const p = new Peer(slotId(slot), { config: { iceServers }, debug: 1 });
    let opened = false;

    p.on("open", () => {
      opened = true; peer = p; mySlot = slot;
      setStatus("ok", "online");
      discover();
    });
    p.on("error", err => {
      if (err.type === "unavailable-id") {           // slot taken by another device: try the next
        p.destroy();
        if (slot < MAX_SLOTS) startPeer(slot + 1);
        else setStatus("bad", "room full");
        return;
      }
      if (err.type === "peer-unavailable") {          // nobody in that slot: normal during discovery
        const m = String(err.message).match(/peer\s+(\S+)/i);
        if (m) pending.delete(m[1]);
        return;
      }
      if (!opened) {                                  // could not reach the signalling server: retry
        setStatus("bad", "offline, retrying…");
        p.destroy();
        setTimeout(() => startPeer(slot), 4000);
        return;
      }
      console.warn("PeerJS error:", err.type, err);
    });
    p.on("disconnected", () => {
      if (p.destroyed) return;
      setStatus("bad", "reconnecting…");
      const retry = () => { if (!p.destroyed && p.disconnected) { try { p.reconnect(); } catch (e) {} setTimeout(retry, 5000); } else if (!p.destroyed) setStatus("ok", "online"); };
      setTimeout(retry, 1500);
    });
    p.on("connection", setupConn);
    p.on("call", handleIncomingCall);
  }

  let discoverTimer = null;
  function discover() {
    const run = () => {
      if (!peer || peer.disconnected || peer.destroyed) return;
      const now = Date.now();
      // Lower slots dial higher slots, so each pair connects exactly once.
      for (let s = mySlot + 1; s <= MAX_SLOTS; s++) {
        const id = slotId(s);
        if (peers.has(id)) continue;
        if (pending.has(id) && now - pending.get(id) < 10000) continue;
        setupConn(peer.connect(id, { reliable: true, metadata: { name: myName } }));
      }
    };
    run();
    if (!discoverTimer) discoverTimer = setInterval(run, 5000);
  }

  function setupConn(conn) {
    const id = conn.peer;
    pending.set(id, Date.now());
    conn.on("open", () => {
      pending.delete(id);
      const existing = peers.get(id);
      if (existing && existing.conn && existing.conn !== conn) { try { existing.conn.close(); } catch (e) {} }
      const p = existing || { name: (conn.metadata && conn.metadata.name) || "device", live: false };
      p.conn = conn; p.lastSeen = Date.now();
      peers.set(id, p);
      sendHello(conn);
      if (localStream) callPeer(id);
      renderList();
    });
    conn.on("data", d => {
      const p = peers.get(id);
      if (!p || !d || typeof d !== "object") return;
      p.lastSeen = Date.now();
      if (d.type === "siren") CCTVExtras.siren();
      if (d.type === "hello") {
        p.name = String(d.name || "device").slice(0, 30);
        p.live = !!d.live;
        if (!p.live && p.inCall) endIncoming(id);
        renderList();
        if (watchingId === id) showRemote();
      }
    });
    conn.on("close", () => dropPeer(id, conn));
    conn.on("error", () => dropPeer(id, conn));
  }

  function dropPeer(id, conn) {
    pending.delete(id);
    const p = peers.get(id);
    if (!p || (conn && p.conn !== conn)) return;
    for (const c of [p.conn, p.outCall, p.inCall]) { try { c && c.close(); } catch (e) {} }
    peers.delete(id);
    CCTVRec.streamChanged(id);
    if (watchingId === id) { watchingId = null; showRemote(); autoWatch(); }
    renderList();
  }

  function hello() { return { type: "hello", name: myName, live: !!localStream }; }
  function sendHello(conn) { try { if (conn && conn.open) conn.send(hello()); } catch (e) {} }
  function broadcastHello() { peers.forEach(p => sendHello(p.conn)); }

  /* heartbeat: keep presence fresh, drop dead devices, repair broken video calls */
  setInterval(() => {
    broadcastHello();
    const now = Date.now();
    peers.forEach((p, id) => {
      if (now - (p.lastSeen || now) > PEER_TIMEOUT_MS) { dropPeer(id); return; }
      const pc = p.outCall && p.outCall.peerConnection;
      if (pc && (pc.connectionState === "failed" || pc.connectionState === "closed")) {
        try { p.outCall.close(); } catch (e) {}
        p.outCall = null;
      }
      if (localStream && !p.outCall && p.conn && p.conn.open) callPeer(id);
    });
  }, HEARTBEAT_MS);

  /* ---------- video calls (each live device sends its camera to every other device) ---------- */
  function callPeer(id) {
    const p = peers.get(id);
    if (!p || !localStream || !peer || p.outCall) return;
    const call = peer.call(id, localStream, { metadata: { name: myName } });
    if (!call) return;
    p.outCall = call;
    const clear = () => { if (p.outCall === call) p.outCall = null; };
    call.on("close", clear);
    call.on("error", clear);
  }

  function handleIncomingCall(call) {
    const id = call.peer;
    call.answer(); // receive only; we send our own camera with a separate call
    let p = peers.get(id);
    if (!p) { p = { name: (call.metadata && call.metadata.name) || "device", live: true, lastSeen: Date.now() }; peers.set(id, p); }
    if (p.inCall && p.inCall !== call) { try { p.inCall.close(); } catch (e) {} }
    p.inCall = call; p.live = true;
    call.on("stream", stream => {
      if (p.inCall !== call) return;
      p.stream = stream;
      CCTVRec.streamChanged(id);
      renderList();
      if (watchingId === id) showRemote(); else autoWatch();
    });
    call.on("close", () => { if (p.inCall === call) endIncoming(id); });
    call.on("error", () => { if (p.inCall === call) endIncoming(id); });
  }

  function endIncoming(id) {
    const p = peers.get(id);
    if (!p) return;
    const c = p.inCall; p.inCall = null; p.stream = null;
    CCTVRec.streamChanged(id);
    try { c && c.close(); } catch (e) {}
    if (watchingId === id) showRemote();
    renderList();
  }

  /* ---------- watching ---------- */
  function autoWatch() {
    if (watchingId || userStoppedWatching) return;
    for (const [id, p] of peers) if (p.stream) { watch(id, true); return; }
  }
  let lastRemote = null;
  const source = id => id === "self" ? localStream && { stream: localStream, name: myName + " (you)" } : peers.get(id);
  function paintPip() { // the small window shows whichever camera is not the big one
    const big = watchingId === "self";
    if (big && !(peers.get(lastRemote) || {}).stream) lastRemote = ([...peers].find(([, p]) => p.stream) || [null])[0];
    const other = big ? peers.get(lastRemote) : null;
    const s = big ? (other && other.stream) || null : localStream;
    if (localVideo.srcObject !== s) { localVideo.srcObject = s; if (s) localVideo.play().catch(() => {}); }
    localVideo.classList.toggle("mirror", !big && facing === "user");
    $("pip").classList.toggle("on", !!s);
    $("pip").querySelector("span").textContent = other ? other.name : "You";
    $("pip").dataset.key = big ? lastRemote || "" : "self";
  }
  function swapView() {
    if (!localStream) return;
    if (watchingId !== "self") { if (watchingId) lastRemote = watchingId; watch("self"); }
    else if ((peers.get(lastRemote) || {}).stream) watch(lastRemote);
    else { watchingId = null; showRemote(); renderList(); autoWatch(); }
  }
  $("btnSwap").addEventListener("click", swapView);
  $("pip").addEventListener("click", swapView);

  function watch(id, auto) {
    if (id !== "self") lastRemote = id;
    watchingId = id;
    if (!auto) userStoppedWatching = false;
    showRemote(); renderList(); updateRecUI();
  }
  function showRemote() {
    const p = watchingId && source(watchingId);
    if (watchingId === "self") setSound(false); // your own sound would squeal
    $("btnSound").hidden = $("btnSiren").hidden = watchingId === "self";
    paintPip();
    if (p && p.stream) {
      if (remoteVideo.srcObject !== p.stream) { remoteVideo.srcObject = p.stream; CCTVZoom.reset(); }
      remoteVideo.play().catch(() => {});
      stage.classList.add("showing");
      $("liveTag").textContent = "LIVE · " + p.name;
    } else {
      remoteVideo.srcObject = null;
      stage.classList.remove("showing");
      $("emptyMsg").innerHTML = p
        ? "<b>Waiting for " + escapeHtml(p.name) + "…</b><br>Its camera is off or still connecting."
        : "<b>Nothing playing yet.</b><br>Open this room on your other device and press <b>Start camera</b> there. Its video appears here automatically.";
    }
  }
  function escapeHtml(s) { return s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

  $("btnStopWatch").addEventListener("click", () => { watchingId = null; userStoppedWatching = true; showRemote(); renderList(); });

  function renderList() {
    paintPip();
    const list = $("devList");
    const arr = [...peers.entries()].filter(([, p]) => (p.conn && p.conn.open) || p.stream);
    $("devCount").textContent = arr.length;
    if (!arr.length) {
      list.innerHTML = '<p class="empty">No other devices yet. Open this same room link on your other device.</p>';
      return;
    }
    list.innerHTML = "";
    arr.sort((a, b) => a[1].name.localeCompare(b[1].name)).forEach(([id, p]) => {
      const b = document.createElement("button");
      b.className = "dev" + (p.stream ? " live" : "") + (id === watchingId ? " sel" : "");
      b.innerHTML = '<span class="dot"></span><span></span><small></small>';
      b.children[1].textContent = p.name;
      b.children[2].textContent = (CCTVRec.status(id) ? "⏺ REC · " : "") + (id === watchingId && p.stream ? "watching" : p.stream ? "live · tap to watch" : p.live ? "connecting video…" : "camera off");
      b.addEventListener("click", () => {
        if (p.stream) watch(id);
        else toast(p.name + "'s camera is off. Press Start camera on that device.");
      });
      list.appendChild(b);
    });
  }

  /* ---------- local camera ---------- */
  function constraints() {
    const h = { low: 360, mid: 720, high: 1080 }[$("quality").value] || 720;
    return { video: { facingMode: { ideal: facing }, width: { ideal: Math.round(h * 16 / 9) }, height: { ideal: h }, frameRate: { ideal: 24, max: 30 } }, audio: { echoCancellation: true, noiseSuppression: true } };
  }
  function cameraError(err) {
    if (err && err.name === "NotAllowedError") toast("Camera permission blocked. Allow the camera in your browser's site settings, then try again.", true);
    else if (err && err.name === "NotFoundError") toast("No camera found on this device.", true);
    else if (err && err.name === "NotReadableError") toast("The camera is busy. Close other apps or tabs using it and try again.", true);
    else toast("Couldn't open the camera: " + (err && err.message || err), true);
  }

  async function startCamera(quiet) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast("This browser can't use the camera here. Open the https:// link.", true); return;
    }
    const btn = $("btnStart");
    btn.disabled = true; btn.textContent = "Opening camera…";
    try {
      try { localStream = await navigator.mediaDevices.getUserMedia(constraints()); }
      catch (e) { // mic blocked, missing or busy: carry on with picture only
        localStream = await navigator.mediaDevices.getUserMedia({ ...constraints(), audio: false });
        toast("No microphone access, so this camera has no sound.", true);
      }
    }
    catch (err) { localStream = null; btn.disabled = false; btn.textContent = "Start camera"; if (!quiet || err.name !== "NotAllowedError") cameraError(err); return; }
    attachLocal();
    wantLive = true;
    btn.disabled = false; btn.textContent = "Stop camera"; btn.classList.add("live");
    $("btnFlip").disabled = false; $("btnDark").disabled = false;
    setupControls();
    keepAwake();
    broadcastHello();
    peers.forEach((p, id) => callPeer(id));
    if (!quiet) toast("You're live. Your other devices can now watch this camera.");
  }

  function stopCamera() {
    wantLive = false;
    if (CCTVRec.status("self")) { CCTVRec.stop("self"); toast("Recording saved."); }
    $("btnRecSelf").disabled = true;
    setDark(false);
    if (localStream) localStream.getTracks().forEach(t => t.stop());
    localStream = null;
    peers.forEach(p => { try { p.outCall && p.outCall.close(); } catch (e) {} p.outCall = null; });
    $("btnSwap").disabled = true;
    if (watchingId === "self") { watchingId = null; showRemote(); autoWatch(); }
    paintPip();
    const btn = $("btnStart");
    btn.textContent = "Start camera"; btn.classList.remove("live");
    $("btnFlip").disabled = true; $("btnDark").disabled = true;
    $("btnMic").disabled = true; $("camZoomRow").hidden = true;
    if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
    broadcastHello();
  }

  function attachLocal() {
    $("btnSwap").disabled = false;
    if (watchingId === "self") showRemote(); else paintPip();
    $("btnRecSelf").disabled = false;
    CCTVRec.streamChanged("self");
    localStream.getVideoTracks().forEach(t => {
      t.onended = () => { if (wantLive && document.visibilityState === "visible") setTimeout(resumeCamera, 600); };
    });
  }

  // Bring the camera back after the phone paused or killed it (app switched, screen locked, call, etc.)
  let resuming = false;
  async function resumeCamera() {
    if (!wantLive || resuming) return;
    const track = localStream && localStream.getVideoTracks()[0];
    if (track && track.readyState === "live") return;
    resuming = true;
    try {
      if (localStream) await restartCamera();
      else await startCamera(true);
      broadcastHello();
    } finally { resuming = false; }
  }

  // Switch camera / quality without dropping the connection
  async function restartCamera() {
    if (!localStream) return;
    const audioTracks = localStream.getAudioTracks();
    localStream.getVideoTracks().forEach(t => t.stop()); // phones often can't open two cameras at once
    let fresh;
    try { fresh = await navigator.mediaDevices.getUserMedia({ ...constraints(), audio: false }); }
    catch (err) { cameraError(err); stopCamera(); return; }
    const track = fresh.getVideoTracks()[0];
    peers.forEach(p => {
      const pc = p.outCall && p.outCall.peerConnection;
      const sender = pc && pc.getSenders().find(s => s.track && s.track.kind === "video");
      if (sender) sender.replaceTrack(track).catch(() => {});
    });
    localStream = new MediaStream([track, ...audioTracks]);
    attachLocal();
    setupControls();
  }

  let micOn = true;
  function setupControls() {
    const audio = localStream.getAudioTracks();
    audio.forEach(t => { t.enabled = micOn; });
    $("btnMic").disabled = !audio.length;
    $("btnMic").textContent = audio.length && micOn ? "🎤 Mic on" : "🎤 Mic off";
    const track = localStream.getVideoTracks()[0];
    const caps = track.getCapabilities ? track.getCapabilities() : {};
    $("camZoomRow").hidden = !caps.zoom;
    if (caps.zoom) {
      const s = $("camZoom");
      s.min = caps.zoom.min; s.max = caps.zoom.max; s.step = caps.zoom.step || 0.1;
      s.value = track.getSettings().zoom || caps.zoom.min;
      s.oninput = () => track.applyConstraints({ advanced: [{ zoom: Number(s.value) }] }).catch(() => {});
    }
  }
  $("btnMic").addEventListener("click", () => { micOn = !micOn; setupControls(); });
  function setSound(on) {
    remoteVideo.muted = !on;
    $("btnSound").textContent = on ? "🔊 Sound on" : "🔇 Sound off";
  }
  $("btnSound").addEventListener("click", () => { setSound(remoteVideo.muted); remoteVideo.play().catch(() => {}); });

  $("btnStart").addEventListener("click", () => (localStream ? stopCamera() : startCamera()));
  $("btnFlip").addEventListener("click", () => { facing = facing === "user" ? "environment" : "user"; restartCamera(); });
  $("quality").addEventListener("change", () => { localStorage.setItem("cctv-quality", $("quality").value); restartCamera(); });
  const savedQ = localStorage.getItem("cctv-quality");
  if (savedQ) $("quality").value = savedQ;

  /* keep the screen on while broadcasting (phones pause the camera when the screen locks) */
  async function keepAwake() {
    try { if ("wakeLock" in navigator && localStream) wakeLock = await navigator.wakeLock.request("screen"); } catch (e) {}
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    if (peer && peer.disconnected && !peer.destroyed) { try { peer.reconnect(); } catch (e) {} }
    resumeCamera();
    if (localStream) keepAwake();
    broadcastHello();
  });

  /* ---------- screen-off mode: black screen, camera keeps broadcasting ---------- */
  const dark = $("darkOverlay");
  function setDark(on) {
    dark.classList.toggle("on", on);
    if (on) {
      const el = document.documentElement;
      if (el.requestFullscreen && !document.fullscreenElement) el.requestFullscreen().catch(() => {});
      keepAwake();
    } else if (document.fullscreenElement === document.documentElement) {
      document.exitFullscreen().catch(() => {});
    }
  }
  $("btnDark").addEventListener("click", () => setDark(true));
  let lastTap = 0;
  dark.addEventListener("click", () => { const now = Date.now(); if (now - lastTap < 450) setDark(false); lastTap = now; });

  /* ---------- auto-start ---------- */
  const autoStart = $("autoStart");
  autoStart.checked = localStorage.getItem("cctv-autostart") !== "0";
  autoStart.addEventListener("change", () => localStorage.setItem("cctv-autostart", autoStart.checked ? "1" : "0"));

  /* ---------- install as an app ---------- */
  const isStandalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent);
  let installEvt = null;
  const btnInstall = $("btnInstall");
  window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); installEvt = e; btnInstall.hidden = false; });
  window.addEventListener("appinstalled", () => { btnInstall.hidden = true; toast("Installed! Open CCTV from your home screen or Start menu."); });
  if (isIOS && !isStandalone) btnInstall.hidden = false;
  btnInstall.addEventListener("click", async () => {
    if (installEvt) { installEvt.prompt(); await installEvt.userChoice.catch(() => {}); installEvt = null; btnInstall.hidden = true; }
    else if (isIOS) toast("Tap the Share button, then “Add to Home Screen”.");
    else toast("Use your browser menu → “Install app” / “Add to Home screen”.");
  });
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});

  /* ---------- recording ---------- */
  function fmt(ms) {
    const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60;
    return (h ? h + ":" : "") + String(m).padStart(2, "0") + ":" + String(x).padStart(2, "0");
  }
  function updateRecUI() {
    const r = watchingId && CCTVRec.status(watchingId);
    const b = $("btnRec");
    b.textContent = r ? "⏹ " + fmt(r.elapsed) + (r.waiting ? " · waiting" : "") : "⏺ Record";
    b.classList.toggle("rec", !!r);
    const me = CCTVRec.status("self"), bs = $("btnRecSelf");
    bs.textContent = me ? "⏹ Stop rec " + fmt(me.elapsed) : "⏺ Record";
    bs.classList.toggle("rec", !!me);
    document.title = (CCTVRec.any() ? "⏺ REC · " : localStream ? "● LIVE · " : "") + "CCTV Monitor";
  }
  let lastListRender = 0;
  CCTVRec.setOnChange(() => {
    updateRecUI();
    if (Date.now() - lastListRender > 3000) { lastListRender = Date.now(); renderList(); }
  });
  setInterval(updateRecUI, 1000);

  function recStartedToast() {
    toast(CCTVRec.folderMode()
      ? "Recording into the folder you chose. A new file starts every 10 minutes."
      : "Recording. A video file downloads every 5 minutes and when you stop.");
  }
  async function toggleRecord(key, getStream, label) {
    if (CCTVRec.status(key)) { CCTVRec.stop(key); toast("Recording saved."); renderList(); return; }
    if (!CCTVRec.supported) { toast("This browser can't record video. Use Chrome or Edge.", true); return; }
    try { await CCTVRec.start(key, getStream, label); recStartedToast(); }
    catch (e) { toast("Couldn't start recording: " + e.message, true); }
    updateRecUI(); renderList();
  }
  $("btnRec").addEventListener("click", () => {
    const id = watchingId;
    if (!id) return;
    if (id === "self") return toggleRecord("self", () => localStream, myName);
    const p = peers.get(id);
    toggleRecord(id, () => { const q = peers.get(id); return q && q.stream; }, p ? p.name : "camera");
  });
  $("btnRecSelf").addEventListener("click", () => toggleRecord("self", () => localStream, myName));
  window.addEventListener("beforeunload", e => { if (CCTVRec.any()) { e.preventDefault(); e.returnValue = ""; } });

  /* ---------- snapshot / fullscreen ---------- */
  function stamp() { return new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19); }
  $("btnSnapRemote").addEventListener("click", () => {
    if (!remoteVideo.videoWidth) return;
    const c = document.createElement("canvas");
    const r = CCTVZoom.crop();
    c.width = Math.round(r.w); c.height = Math.round(r.h);
    c.getContext("2d").drawImage(remoteVideo, r.x, r.y, r.w, r.h, 0, 0, c.width, c.height);
    CCTVExtras.stamp(c.getContext("2d"), c.width, c.height);
    c.toBlob(blob => {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "cctv-" + stamp() + ".jpg";
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      toast("Snapshot saved.");
    }, "image/jpeg", 0.92);
  });
  $("btnFull").addEventListener("click", () => {
    if (document.fullscreenElement) return document.exitFullscreen();
    if (stage.requestFullscreen) stage.requestFullscreen().catch(() => {});
    else if (remoteVideo.webkitEnterFullscreen) remoteVideo.webkitEnterFullscreen(); // iPhone
  });

  /* ---------- room controls ---------- */
  $("btnShare").addEventListener("click", async () => {
    const url = shareUrl();
    try {
      if (navigator.share && isPhone) { await navigator.share({ title: "CCTV room", url }); return; }
      await navigator.clipboard.writeText(url);
      toast("Link copied. Open it on your other device.");
    } catch (e) { prompt("Copy this link:", url); }
  });
  $("btnJoin").addEventListener("click", () => goToRoom($("joinInput").value));
  $("joinInput").addEventListener("keydown", e => { if (e.key === "Enter") goToRoom($("joinInput").value); });
  $("btnNewRoom").addEventListener("click", () => goToRoom(newRoomCode()));

  window.addEventListener("pagehide", () => { try { peer && peer.destroy(); } catch (e) {} });

  /* ---------- boot ---------- */
  (async () => {
    if (!window.isSecureContext) toast("Open this page over https:// so the camera can work.", true);
    if (typeof Peer === "undefined") { setStatus("bad", "failed to load"); toast("Couldn't load the video library. Reload the page.", true); return; }
    iceServers = await loadIce();
    const api = {
      watch: id => watch(id),
      sendSiren: () => { const p = peers.get(watchingId); if (!p || !p.conn || !p.conn.open) return false; p.conn.send({ type: "siren" }); return true; },
      toast,
      watching: () => watchingId,
      sources: () => {
        const list = [...peers].filter(([, p]) => p.stream).map(([id, p]) => ({ key: id, name: p.name, stream: p.stream, getStream: () => { const q = peers.get(id); return q && q.stream; } }));
        if (localStream) list.push({ key: "self", name: myName, stream: localStream, getStream: () => localStream });
        return list;
      }
    };
    CCTVMotion.init(api);
    CCTVExtras.init(api);
    startPeer(1);
    if (autoStart.checked) startCamera(true);
  })();
})();
