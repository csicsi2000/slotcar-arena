# SlotCar Arena

A 3D slot-car racing game that runs entirely in the browser. **No game server, no account, no downloads.** Multiplayer is real peer-to-peer WebRTC: one player creates an invite code, the other pastes a reply code back, and the two browsers connect directly.

Built with TypeScript, Vite and Three.js. Deployed as a static site on GitHub Pages.

---

## Play

Playing online: **https://<your-username>.github.io/<repo-name>/**

For local development:

```bash
npm install
npm run dev
```

Then open the URL Vite prints (usually `http://localhost:5173`). Build with `npm run build`; the static site is in `dist/`.

### Controls

| Input | Action |
| --- | --- |
| Drag the **throttle lever** up (or hold **left mouse** / **W**) | Accelerate — analog with the lever, full power with the mouse |
| Release the throttle | The car coasts down; slot cars have no brake (right mouse / **S** is an optional brake) |
| Hold **Space** or the **LANE CHANGE** button | Switch to the adjacent lane at the next lane-change chevrons |
| **P** | Enter / leave the pit lane (only inside the pit zone) |
| **C** | Toggle overview / chase camera |
| **Mouse wheel** | Zoom the overview camera |
| **Middle mouse drag** | Pan the overview camera |
| **Drag a deslotted car** | Put it back on the track or into the pit lane |
| **Esc** | Open the menu |

Every built-in circuit has **two parallel lanes** and several lane-change points. Cyan chevrons allow switching either way; amber chevrons are one-way (typically on a curve). A car cannot switch into a lane already occupied at that point.

### Physics

Corners have a radius-based grip limit. Grip demand combines corner curvature, the abruptness of corner entry, and the extra lateral load of a lane change; available grip falls with tyre wear and after a bump. Exceed it and the car first slides, then deslots — you must drag it back. Collisions (especially during a lane change) cost 5 seconds, and a heavy hit can knock the other car off, adding another penalty. A deslot during a race automatically deploys the safety car from its bay.

---

## Race format and AI

The HUD has **Practice**, **Qualify** and **Race** controls:

- **Practice** – free running with a time limit.
- **Qualifying** – hot laps set the starting grid, ordered by best lap.
- **Race** – a 3-lap race from that grid with a countdown, live positions, per-driver lap times (the **Lap Times** panel) and a final classification including penalties.

Before a session you can add **0–7 AI opponents** and choose **Easy / Medium / Hard**. AI drivers brake for corners, use lane-change points, defend their line, pit when worn and occasionally make mistakes; the difficulty changes their pace, reaction time and error rate.

Only the host can start or skip sessions and deploy the safety car manually.

---

## Multiplayer (no server)

1. Host clicks **Host Multiplayer**, then **Create invite code**.
2. They send the `SCA1:...` code to their friend (chat, email, anything).
3. The guest clicks **Join Multiplayer**, pastes the invite and clicks **Generate answer code**, then sends the resulting code back.
4. The host pastes the answer into **Paste their answer** and clicks **Connect player**.

Repeat steps 1–4 for each additional driver. The host simulates the race (including AI cars) and broadcasts state; guests send only their inputs. There is no authoritative server anywhere.

**STUN:** the network dialog has a *Use STUN* checkbox. Keep it on for players on different networks — it only asks public STUN servers for your IP/port, it does not host the game. If both players are on the same LAN (or two tabs on the same machine) and the connection stalls, turn it off and create a fresh invite.

---

## Custom tracks

**Track Editor** lets you click points onto a top-down canvas, drag them around, right-click to remove them, and set the name, author, theme (day / dusk / night), width, lane count, pit-lane section, an optional elevated bridge with supports and guardrails, and the number of lane-change points. Tracks are saved to `localStorage` and appear in **Track Library** and on the main menu. **Export JSON** downloads a portable `.slotcar.json` file; **Import JSON file** in the library loads one from disk. Anyone can share map files and import them.

### Map file format

```json
{
  "format": "slotcar-map",
  "version": 1,
  "id": "my_track_01",
  "name": "My Track",
  "author": "You",
  "theme": "night",
  "width": 6.4,
  "laneCount": 2,
  "pit": { "start": 0.01, "end": 0.22 },
  "safetySpot": 0.16,
  "elevations": [
    { "at": 0, "height": 0 }, { "at": 0.3, "height": 0 },
    { "at": 0.38, "height": 5 }, { "at": 0.5, "height": 5 },
    { "at": 0.58, "height": 0 }
  ],
  "laneChanges": [
    { "at": 0.08, "dir": 0 }, { "at": 0.25, "dir": 1 }, { "at": 0.6, "dir": -1 }
  ],
  "description": "Optional description",
  "points": [
    { "x": -55, "z": 0 },
    { "x": 0, "z": 0 },
    { "x": 55, "z": 0 }
  ]
}
```

- `points` are control points of a closed **centripetal** Catmull–Rom spline in world **metres** (X/Z plane). At least 4 are required.
- `pit.start` / `pit.end` are fractions of a lap (0–1) where the parallel pit lane and its garages run.
- `laneChanges` are lane-change points; `dir` is `0` for two-way, `1` for outward-only and `-1` for inward-only.
- `elevations` describe smooth height changes (bridges/viaducts). `safetySpot` is where the safety car waits.
- `theme` is `day`, `dusk` or `night` (night adds streetlights and glowing edge strips).
- Imported maps are validated and given a fresh id, so sharing never overwrites your own copy.

---

## Sounds

All audio is synthesised with the Web Audio API — engine note that follows speed and throttle, tyre squeal while sliding, lane-change clicks, collision bangs, countdown beeps, safety-car siren and a finish jingle. No sound files are downloaded. Use the **Sound** button to mute/unmute.

---

## Deploying to GitHub Pages

1. Create a GitHub repository and push this folder to it.
2. In the repo, go to **Settings → Pages → Build and deployment** and set **Source** to **GitHub Actions**.
3. The included workflow (`.github/workflows/deploy.yml`) builds and deploys on every push to `main` / `master` using Node 22.
4. Open the Pages URL shown in the repo to play.

`vite.config.ts` uses a relative `base`, so the game works from a project sub-path.

---

## Project layout

```
src/
  core/     types, Game orchestrator, entry point
  audio/    synthesised sound effects
  track/    spline model, built-in maps, map validation, localStorage library
  physics/  car dynamics, grip/deslot, lane changes, collisions, recovery
  game/     race director, AI drivers
  render/   Three.js scene, track mesh, cars, safety car, lighting, cameras
  net/      manual-signalling WebRTC transport
  ui/       menu, HUD, throttle lever, lap times, modals, map editor
```
