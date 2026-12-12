# CCTV Monitor (Vercel edition)

Phone ↔ laptop live camera, both directions at once, in real time.

- Video goes **directly between your devices** (WebRTC, encrypted end to end).
  It never passes through Vercel and is never stored anywhere.
- Vercel only hosts the page, over **HTTPS**, so phone cameras work.
- Devices find each other through a **room code** in the link
  (`…vercel.app/#room=abc123xy`). Anyone with the link can watch, so keep it private.

## Deploy (one time)

**Option A: from your laptop (no GitHub needed)**
```powershell
npm i -g vercel
cd cctv-vercel
vercel          # log in, accept the defaults (framework: Other, no build command)
vercel --prod   # gives you https://your-project.vercel.app
```

**Option B: from GitHub**
Push this folder to a GitHub repo → vercel.com/new → Import → Deploy.
No settings to change.

## Use it

1. Open your `https://….vercel.app` link on the **laptop**.
2. Press **🔗 Share link** and open that link on the **phone**
   (or type the room code into *Join* on the phone).
3. Press **Start camera** on each device you want to broadcast from.
4. The other device's video appears automatically. Your own camera stays in the
   corner. With more than two devices, tap a name in the list to switch.

Extras: **🔄 Flip** switches front/back camera on phones, **quality** sets
360p/720p/1080p, **📸 Snapshot** saves a JPG, **⛶ Full screen**. The screen is
kept awake while broadcasting.

## Sound, motion and zoom

- **Sound:** allow the microphone on the camera device. On the viewing device tap
  **🔇 Sound off** to hear it (keep devices apart to avoid squealing).
- **Motion:** tick **Alert me when something moves** on the device where you want
  alerts. The app must stay open there. Recording on movement stops after 20 quiet seconds.
- **Zoom:** pinch, scroll, double-tap or use − / +. Drag to move around. Snapshots
  save the zoomed view; recordings keep the full picture. **Camera zoom** appears
  on cameras that support it.

## CCTV extras

- **View all cameras:** every live camera on one screen; tap one to watch it.
- **Night:** brightens a dark picture on your screen (not true night vision).
- **Siren:** sounds a 5-second alarm on the watched device. That device must have been tapped once since opening.
- **Movement photos:** listed under Motion detection; tap to save. They are cleared on reload.
- **Time stamp:** shown on the live view and written on snapshots, not on recordings.

## Green boxes

Light green boxes mark movement and faces on the video you watch and on your own
preview. It finds faces but does not recognise who they are. Boxes are not saved in
recordings or snapshots. Face detection uses face-api (in `public/vendor/`).

## Install it as an app

- **Android (Chrome):** open your link → tap **⬇ Install app** at the top
  (or menu ⋮ → *Install app*). It gets its own icon and opens full screen.
- **iPhone (Safari):** Share button → **Add to Home Screen**.
- **Laptop (Chrome/Edge):** click **⬇ Install app** (or the install icon in the
  address bar). To launch it when Windows starts: open `chrome://apps`
  (Edge: `edge://apps`), right-click CCTV Monitor → **Start app when you sign in**.

The camera starts automatically when the app opens (untick the option to turn
this off), and resumes by itself if the phone paused it.

## Recording

- **⏺ Record** on the video (top right) records the device you're watching.
- **⏺ Record** under *This device's camera* records your own camera.
- You can record several cameras at once. The list shows **⏺ REC** next to each.

Where the files go:
- **Chrome / Edge on a computer:** the first time you press Record it asks for a
  folder (e.g. *Videos\CCTV*). Files are written straight into it, a new file
  every 10 minutes, so it can record for hours. Keeps recording while the app is
  minimised.
- **Phones and other browsers:** a video file downloads every 5 minutes and when
  you stop.

Files are `.mp4` on recent Chrome/Edge/Safari (otherwise `.webm`; open those with
VLC). If a camera drops out, recording pauses ("waiting") and starts a new file
when it comes back. Closing the app stops recording, and it warns you first.

## Running in the background

- **Laptop:** keeps broadcasting while minimised or behind other windows.
- **Phone:** Android and iPhone stop the camera for any web app when it leaves
  the screen. Use **🌙 Screen off** instead: the screen goes black and the camera
  keeps broadcasting. Double-tap to wake. Keep the phone plugged in.
  When you come back to the app after switching away, the camera restarts on its own.

## If video won't connect (TURN relay)

On the same Wi-Fi, or most home networks, it works with no setup. If one device
is on **mobile data** and the list shows the other device but the video stays on
"connecting video…", your carrier's network is blocking direct connections and
you need a TURN relay:

1. Create a free account at a TURN provider (e.g. metered.ca, "Open Relay" / free plan)
   and copy its TURN URLs, username and credential.
2. In Vercel: **Project → Settings → Environment Variables**, add
   - `TURN_URLS` = the URLs, comma-separated
     (e.g. `turn:global.relay.metered.ca:80,turns:global.relay.metered.ca:443?transport=tcp`)
   - `TURN_USERNAME`
   - `TURN_CREDENTIAL`
3. Redeploy (`vercel --prod`). Check `https://your-app.vercel.app/api/ice` shows `"turn":true`.

## Files

| File | Purpose |
|---|---|
| `public/index.html` | The app page |
| `public/app.js` | Camera, room discovery, WebRTC video |
| `public/peerjs.min.js` | PeerJS 1.5.4 (bundled, no CDN needed) |
| `api/ice.js` | Serverless function: STUN/TURN servers for connecting devices |
| `public/manifest.webmanifest`, `public/sw.js`, `public/icons/` | Make it installable as an app |
| `vercel.json` | Security and cache headers |

Connection setup (not video) uses the free public PeerJS server (0.peerjs.com).

## Troubleshooting

- **"camera permission blocked"**: tap the lock icon in the address bar → Permissions → Camera → Allow.
- **Other device not in the list**: check both are on the *same room code*
  (shown in the header) and both show **online**. Reload both pages.
- **Phone camera stops**: keep the browser in front. Phones pause the camera
  when you switch apps or lock the screen.
- **"camera is busy"**: close other apps/tabs using the camera (WhatsApp, Zoom, Teams).
