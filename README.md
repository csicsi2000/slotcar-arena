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
| Hold **left mouse** (or **W** / **↑**) | Accelerate |
| Hold **right mouse** (or **S** / **↓**) | Brake |
| **A / D** or **← / →** | Change lane (unsafe changes cause contact penalties) |
| **P** | Enter / leave the pit lane (only inside the pit zone) |
| **C** | Toggle overview / chase camera |
| **Mouse wheel** | Zoom the overview camera |
| **Middle mouse drag** | Pan the overview camera |
| **Drag a deslotted car** | Put it back on the track or into the pit lane |
| **Esc** | Open the menu |

Cornering physics are real-ish: every corner has a speed limit based on its radius and tyre grip. Lift off before the bend — overspeed and the car **deslots**, sliding across the table until you drag it back (with a time penalty). Barge another car during a lane change and you get a 5-second penalty; a heavy hit knocks them off too. Two off-track cars in quick succession bring out the **safety car**.

---

## Race format

The HUD has **Practice**, **Qualify** and **Race** controls:

- **Practice** – free running with a time limit.
- **Qualifying** – hot laps set the starting grid, ordered by best lap.
- **Race** – a 3-lap race from that grid with a standing countdown, live positions and final classification including penalties.

Only the host can start or skip sessions and deploy the safety car.

---

## Multiplayer (no server)

1. Host clicks **Host Multiplayer**, then **Create invite code**.
2. They send the `SCA1:...` code to their friend (chat, email, anything).
3. The guest clicks **Join Multiplayer**, pastes the invite and clicks **Generate answer code**, then sends the resulting code back.
4. The host pastes the answer into **Paste their answer** and clicks **Connect player**.

Repeat steps 1–4 for each additional driver. The host simulates the race and broadcasts state; guests send only their inputs. There is no authoritative server anywhere.

**STUN:** the network dialog has a *Use STUN* checkbox. Keep it on for players on different networks — it only asks public STUN servers for your IP/port, it does not host the game. If both players are on the same LAN (or two tabs on the same machine) and the connection stalls with STUN enabled, turn it off and create a fresh invite.

---

## Custom tracks

**Track Editor** lets you click points onto a top-down canvas, drag them around, right-click to remove them, and set the name, author, theme (day / dusk / night), width, lane count and pit-lane section. Tracks are saved to `localStorage` and appear in **Track Library** and on the main menu. **Export JSON** downloads a portable `.slotcar.json` file; **Import JSON file** in the library loads one from disk. Anyone can share map files and import them.

### Map file format

```json
{
  "format": "slotcar-map",
  "version": 1,
  "id": "my_track_01",
  "name": "My Track",
  "author": "You",
  "theme": "night",
  "width": 7.6,
  "laneCount": 3,
  "pit": { "start": 0.01, "end": 0.16 },
  "description": "Optional description",
  "points": [
    { "x": -55, "z": 0 },
    { "x": 0, "z": 0 },
    { "x": 55, "z": 0 }
  ]
}
```

- `points` are control points of a closed Catmull–Rom spline in world **metres** (X/Z plane). At least 4 are required.
- `pit.start` / `pit.end` are fractions of a lap (0–1) where the parallel pit lane runs.
- `theme` is `day`, `dusk` or `night` (night adds streetlights and glowing edge strips).
- Imported maps are validated and given a fresh id, so sharing never overwrites your own copy.

---

## Deploying to GitHub Pages

1. Create a GitHub repository and push this folder to it.
2. In the repo, go to **Settings → Pages → Build and deployment** and set **Source** to **GitHub Actions**.
3. The included workflow (`.github/workflows/deploy.yml`) builds and deploys on every push to `main` / `master`.
4. Open the Pages URL shown in the repo to play.

`vite.config.ts` uses a relative `base`, so the game works from a project sub-path.

---

## Project layout

```
src/
  core/     types, Game orchestrator, entry point
  track/    spline model, built-in maps, map validation, localStorage library
  physics/  car dynamics, grip/deslot, lane changes, collisions, recovery
  game/     race director (sessions, laps, grid, penalties, safety car)
  render/   Three.js scene, track mesh, cars, lighting, cameras
  net/      manual-signalling WebRTC transport
  ui/       menu, HUD, modals, map editor
```
