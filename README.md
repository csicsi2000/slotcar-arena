# SlotCar Arena

A 3D slot-car racing game that runs entirely in the browser. **No game server, no account, no downloads.** Multiplayer is real peer-to-peer WebRTC: the host shares a short room code or link, the guest opens it, and the two browsers connect directly. The free public [PeerJS](https://peerjs.com) server only introduces them.

Built with TypeScript, Vite and Three.js. Deployed as a static site on GitHub Pages.

---

## Play

Playing online: **https://csicsi2000.github.io/slotcar-arena/**

For local development:

```bash
npm install
npm run dev
```

Then open the URL Vite prints (usually `http://localhost:5173`). Build with `npm run build`; the static site is in `dist/`.

### Controls

| Action | Keyboard / mouse | Controller |
| --- | --- | --- |
| Throttle (analog) | Drag the **throttle lever** up, hold **left mouse**, or hold **W / ↑** | **Right trigger (RT / R2)** — fully analog |
| Lane change / enter box (hold) | **Space**, **F**, **right mouse**, or the **LANE CHANGE** button — held at the painted pit-entry line it takes you into the box from any lane | **A / Cross** or **RB / R1** |
| Horn (hold) | **E** or the **HORN** button | **X / Square** |
| Push-to-pass: boost / DRS (hold) | **Shift** or the **BOOST** button (split-screen P2: **↓**), only in races with push-to-pass on | **LT / L2** or **B / Circle** |
| Ready up (race weekend) | **R** or the **READY** button | — |
| Camera view (cycle) | **C** or the **VIEW** button — Follow → **Cockpit** → Overview | **Y / Triangle** |
| Zoom / pan | Mouse wheel, pinch, on-screen **ZOOM + / −** (also zooms the follow view; the cockpit has no zoom), middle-mouse drag to pan | — |
| Menu | **Esc** | **Start** |

There is no brake: like a real slot car, lifting off shorts the motor and that is how you slow down.

There is always a compact **Controls** card on screen while driving, and a full **Controls** dialog in the menu and HUD. Both are generated from one table in `src/ui/controls.ts`, so they never disagree.

Everyone can **honk**: hold **E** (or the HORN button / controller **X**). Your own horn is loud; rivals' horns fade with distance, and impatient AI drivers stuck right behind someone give the odd toot too.

### Your racer

The menu's racer card holds your **name**, your **paint** (eight colours) and your **car** — Formula, GT coupé, Le Mans prototype, Muscle car, Rally hatch, Can-Am roadster or Vintage cigar. The setup is saved in your browser's local storage and loaded next time; in multiplayer the host and every rival see your choice, and changing it from the menu updates your car on everyone's screen.

### Mobile / tablets

Touch devices automatically get a **landscape touch layout**: a large analog throttle pedal (press and slide up), a big hold-to-change **LANE CHANGE** button (also used to enter the box), a **FOLLOW VIEW** toggle and **MENU**. In portrait, a rotation prompt locks the game until the device is turned sideways — there is simply not enough room otherwise. Use two fingers on the track view to pan and pinch to zoom — this works in the follow view too — or tap the on-screen **ZOOM + / −** buttons. You can preview the touch layout on a desktop by opening the game with `?mobile=1` (the rotation lock only applies to real touch devices).

Every built-in circuit has **two parallel lanes** and **nine lane-change points**, spread evenly round the lap. Cyan chevrons allow switching either way; amber chevrons are one-way. Silver slot rails, dashed lane dividers, bright chevrons, glowing edge posts and a "next change" HUD readout make upcoming switches easy to see — even in the zoomed follow view. A car cannot switch into a lane already occupied at that point, and **cars in the same lane can never pass each other** — the trailing car is held back and matches the leader's speed.

The built-in circuits are assembled the way a real slot-car set is: each corner is one **constant-radius piece** between straights, a closed polygon filleted into clean curves, so a bend never sharpens halfway round and throws you off. Every circuit is imaginary: Pinewood Park, Ardenwald Ring, Port Lumière, Kurogane Eight, Lagoa Verde, Hawksmoor Airfield and the Dustbowl Ring are grand-prix style layouts; Kurogane Eight and Neon City are true figure-eights that **cross on real bridges**, **Canyon Knot** is a trefoil that runs over and under itself on three bridges, while Alpine Pass climbs a ridge viaduct and Sunset Speedway is a long paperclip with a dogleg. The big circuits have much longer straights: **Redline Motorplex** (a huge pit straight and a tight stadium section), **Saltflat Superoval** (a banked tri-oval with a bus-stop chicane) and **Copperhead Coil**, a spiral that bridges back out over its own ring road. The same automatic bridge planner serves the track editor, so custom tracks get proper overpasses too.

Six character circuits each take one idea to the limit. **Crowsnest Climb** sends you up a ladder of four switchback hairpins on viaducts to the highest point in the game, then lets you fall down the long, sweeping Plunge to the line. **Brackwater Dogbone** is a sprint between two tight bulb hairpins, where the straights squeeze so close at the Waist that you pass oncoming cars a door-width away. On **Skyway Terminal** you drive out along the pier at street level, loop the Turning Circle and come back on the upper deck right on top of the road you just used. **Steepwall Velodrome** pairs a tiny bowl banked to a wall-steep 30° with a flat infield road course that drops off the boards and cuts across the middle. **Gaslight Downtown** is a night-time city grid of right angles and the square Post Office box chicane, without a single sweeper. **Willowmere Esses** is one flowing chain of riverside S-bends, with hardly a straight long enough to breathe on (and so no DRS zone).

The **box lane** is modelled as a real extra lane: hold lane change at the painted pit-entry line to enter it smoothly **from any road lane** — even with a car alongside you, and never blocked by traffic (a busy pit simply queues, since the box is speed-capped and cars in the same lane cannot pass each other). It refuels/changes tyres; at the end it **merges back into the outer lane automatically**, queueing if that lane is occupied. Big **FUEL** and **TYRES** cards with icons sit in the bottom-right corner, and a flashing **BOX, BOX!** warning appears in the middle of the display when you need to stop.

The camera starts in **follow view** behind your car; press **C** / **Y** or the view button to switch to the tabletop overview, and again for the **cockpit view** — the camera sits inside your driver's helmet and is bolted to the car: the car stays perfectly still in the picture however fast you go, and the world pitches with the bridge gradients, banks with the car's weight transfer and swings with the drift around it. Press **C** once more to return to the follow view.

The follow camera reacts to the driving: the lens opens and the camera drops back as you gain speed, tightens when you lift, and looks into the bend ahead. When you deslot, the moment holds for a blink (solo only), parts fly off, and the camera watches the tumble until a giant marshal's hand puts the car back in its slot. *Settings → Motion: Reduced* turns all of this movement off.

### Physics

Corners have a radius-based grip limit. Grip demand combines corner curvature, the abruptness of corner entry, and the extra lateral load of a lane change; available grip falls with tyre wear and briefly after a bump (it cools off over a few clean seconds). Track curvature is smoothed in metres so spline wiggle cannot become fake grip demand — deslotting is caused by real corners, not jitter. Like a real **Carrera Digital 124**, the car pivots on its guide pin long before it lets go: as soon as a corner eats into the grip budget the tail starts stepping out and the car visibly drifts through the bend, more and more the faster you take it — the same curve drives the body yaw, the roll, the tyre smoke and the cockpit camera, so what you see, hear and feel always agree. Past the limit the car slides: it scrubs speed, the wheels spin and the motor pulls less, and the slide keeps building until the car deslots. A brief spike is forgiven, a long slide is not, and far over the limit it goes at once. The fastest way round is just past the slide threshold (`scripts/grip-sweep.ts` measures it). Driving a bend right at the limit without sliding earns a **clean exit**: about a second of extra pull on the way out, shown on the grip gauge. The tyre screech starts at about half the grip budget and rises to a scream as the limit nears, so you always hear it coming — and the rear wheels shed tyre smoke over the same curve, from a faint haze when the car is merely flirting with its limit to a proper plume when it is sliding. A deslot means waiting for the marshal: the car drops back on (or onto the table if it fell off a bridge) and is put back into its slot automatically after a moment — there is no manual recovery, so coming off always costs the same fixed time. Collisions (especially during a lane change) cost 5 seconds, and a heavy hit can knock the other car off, adding another penalty. A deslot during a race automatically deploys the safety car from its bay.

### Tests

Run `npm test` (Vitest) for the track, physics, pit-lane, contact, race-director, AI, championship, ghost and replay suites; `npm run typecheck` and `npm run build` verify the TypeScript build.

`npm run test:e2e` runs a Playwright smoke test in your installed Google Chrome (no browser download): it boots the game, runs a quick race, and connects a host and a guest in two browser contexts through the manual link flow. Playwright starts its own Vite server on port 5199. Set `E2E_SWIFTSHADER=1` on a machine without a GPU (slow).

`npx vite-node scripts/ai-bench.ts` races the three AI levels against each other and prints lap times, pit stops and incidents.

---

## Race format and AI

Play single sessions, or run a full **Race Weekend** F1-style:

- **Race Weekend** (menu button) chains the three sessions automatically. It opens with **Practice**, where every driver gets a **READY** button (or presses **R**) — the moment all human drivers are ready, the weekend moves to **Qualifying** (practice time running out does the same). Qualifying sets the **starting grid**, parks the field on its grid boxes and opens a second READY gate; when everyone readies up, the race begins. If the grid timer runs out first, **only the drivers who pressed READY take the start** — anyone who did not sits that race out and is back for the next session. If nobody is ready at all, the grid simply keeps waiting.
- **Practice** – free running with a time limit.
- **Qualifying** – hot laps set the starting grid, ordered by best lap.
- **Race** – an 8-lap race from that grid with live positions, per-driver lap times (the **Lap Times** panel) and a final classification including penalties. Started directly (Quick Race or the Race button) it uses the last known grid.

**Every race start is the full F1 procedure.** Five red lights come on one a second — on the overhead gantry in the 3D world and on the big start panel — and then go out together after a **random hold of up to three seconds**. The grid is live the whole time: throttle works while the lights are on, so anticipating the start is a skill — but a car that moves before the lights go out is **sent to the back of the grid**. AI drivers never jump and react to lights-out with a human-like delay.

Before a session you can add **0–7 AI opponents** and choose **Easy / Medium / Hard**. AI drivers lift off for corners, use lane-change points, defend their line, pit when worn and occasionally make mistakes; the difficulty changes their pace, reaction time and error rate.

Only the host can start or skip sessions and deploy the safety car manually.

**Sector times.** Every lap is split into three sectors. Each split is coloured F1-style: purple for the fastest of anyone in the session, green for your personal best, yellow otherwise. Live splits appear under your lap times in the HUD and in the **Lap Times** panel, along with your best sectors and ideal lap. In multiplayer the host times the sectors, so every guest sees the same numbers, and the party-mode timing tower shows three mini-sector bars per driver.

**Push-to-pass** is an optional race setting (Quick Race, Race Weekend, Championship; the host picks it in rooms and party mode), off by default:

- **Boost** gives every car a small budget of extra power, about a second per race lap (4–20 s). Hold the push-to-pass control for more top speed and acceleration, but let go before the corners: the extra speed needs extra grip, and holding it into a tight bend puts you off the slot.
- **DRS** opens zones on the longest straights. Cross the white detection line within a second of the car ahead (from lap 2, not behind the safety car) and you can hold the control in the green-marked zone to open the flap and cut drag.

The HUD shows your boost left or your DRS state, the car glows at the back while pushing, and the broadcast tower tags cars that are boosting. Push-to-pass is not available in practice, qualifying or time trial.

**The safety car runs a real train.** When it is called, every car drops to a *delta* speed (slower than racing, faster than the safety car) and lane changes are off. The safety car waits in its bay until the race leader comes by, then pulls out just ahead of it. Behind it the cars queue in road order: each one can only close up to about two car lengths on the car in front, so nobody can overtake. Cars caught between the safety car and the leader are a lap down; they are **waved by** to pass it and rejoin at the back. After a while the safety car comes in. The leader then sets the pace and the queue holds until the leader crosses the line, then the **green flag**. Tyres cool off behind the safety car and cost a few percent of grip until about a lap of racing has warmed them up again. The HUD banner tells each driver what to do: their place in the queue, wave-by, or the restart.

---

## Game modes

- **Quick Race / Race Weekend** — single race, or practice → qualifying → race. Pick the distance in the menu: 3, 5, 8, 12 or 20 laps, or 3/5/10 minutes (the leader takes the flag after time runs out). Fuel and tyre use scale with distance so every race from 5 laps up needs exactly one stop; 3–4 laps is a sprint.
- **Time Trial** — solo, no rivals, unlimited time, no fuel or tyre wear. Every lap that beats your best is saved per circuit as a ghost car (browser storage; a best set before the handling last changed is set aside), and the HUD shows a live delta against it, plus a sector delta. Export your ghost as a `.slotcar-ghost.json` file and import a friend's as a rival ghost. *Race against* picks your best lap, the rival ghost or the **next medal** ghost.
  - **Medals:** every circuit, including your own custom tracks, has bronze, silver and gold lap times, plus a hidden **author** time that appears once you win gold. The targets come from a reference lap driven by the Hard AI on the neutral setup with no tyre wear: author is that lap, gold is 4% slower, silver 10% and bronze 20%. Medals are won with clean time-trial laps. Your best medal shows on each circuit's thumbnail in the track list, and your racer card counts them. The next-medal ghost drives exactly at your next target's pace. Built-in times are fixed in `src/game/medalTable.ts`; regenerate them with `npx vite-node scripts/medal-table.ts` after changing physics. Custom-track medals are worked out the first time you open a time trial there and saved in your browser.
  - **Lift-off coach:** a slot car has no brake, so where you lift off is the skill. After each lap the coach plots your speed against the ghost you are racing, or the medal reference lap. It marks, corner by corner, whether you lifted earlier or later than the reference, where you came off the slot, and the biggest thing to fix. Collapse or close it whenever you like; on phones it stays a one-line chip until you tap it.
- **Pursuit** — pick *Pursuit* as the race mode and the cars start spread evenly round the lap, each one hunting the car in front. Catch your target, either by running into the back of it in your lane or by getting past it in the other lane, and it is out: it pulls off and you take over its target. The last car running wins. If more than one car is still running at the lap limit (your chosen race distance), the win goes to the driver who gained the most ground on their target. The HUD shows who you are chasing and who is chasing you, in metres and seconds. Fuel and tyres don't matter, a deslot never brings out the safety car (the marshal still costs you time), and a jump start moves your slot back towards your chaser. Pursuit works in split screen, online and in party mode, and only scores championship points in a championship set up as a pursuit championship (*Race type* on the New championship form).
- **Championship** — pick circuits and a round format (single race or full weekend); F1 points (25-18-15-12-10-8-6-4-2-1 + 1 for the fastest lap), standings after every round, saved in the browser. Works when hosting too.
- **Split screen** — two players on one screen (solo). Player 2 uses the arrow keys (↑ throttle, ↓ push-to-pass, ← / Enter lane change, → horn) and V for the camera; with gamepads connected, one pad per player (a single pad goes to player 2).
- **Instant replay** — the last 25 seconds are recorded; the results screen offers a replay with pause, seek and slow motion. A finish closer than 0.25 s opens as a slow-motion **photo finish**.
- **Post-race awards** — after every race, the results screen and the party podium hand out Driver of the Day, Hard Charger, Best Overtake, Cleanest Driver, Gravel Collector, Fastest Pit Stop and Top Speed. Driver of the Day is worked out from places gained and clean laps, unless the party phones vote for it.
- **Shareable result card** — *Share result* on the results screen makes an image with the circuit outline, the classification and the awards. It opens your device's share sheet, or downloads the image where sharing is not available.

### Achievements and unlocks

More than thirty achievements reward wins, comebacks, clean racing, quick pit work, career milestones, medals and the special modes (pursuit, boost). Progress is saved in the browser, and an unlock pops a toast that screen readers announce. The **Achievements** button at the top of the menu shows progress bars, what is still locked, and what each one unlocks.

Achievements and medals unlock **cosmetics** for your racer card: paint finishes (metallic, matte, chrome, glowing paint that lights up on night tracks, gold leaf), livery stripes, racing numbers and horn sounds. Locked items are greyed out with their unlock condition. Your choices follow your car into multiplayer races, where other players see and hear them.

Behind both, the host records what happens in a race as **structured events**: laps, finishes, overtakes (including passes through a lane switch), deslots, contacts, pit stops graded by the crew dial, jump starts, catches and the final classification. The events ride along with the race snapshots, so every guest earns achievements from the same stream, and validation cleans them on arrival.

### Car setup

In the menu profile: **magnet** (strong = more corner grip, faster tyre wear, slightly lower top speed) and **gearing** (short = quicker acceleration, long = higher top speed). Sent to the host in multiplayer.

### Driving HUD

While you drive, the Practice / Qualify / Race / Skip buttons fold into one **Session** button, and the controls card goes away after your first lap (the **Controls** button still opens the full list). The **grip gauge** under the car shows how much of its grip you are using: green is the fast zone, the white mark is where the car starts to slide, red means lift now. The same signal shakes a gamepad (or a phone) as grip runs out. *Settings* has switches for vibration and for the on-screen throttle lever on desktop.

### Look of the set

The track is built from plastic pieces, with visible joints you can hear the car click over, metal rails, a rubbered-in line that is darker in the bends, and skid marks that stay until the next grid. *Settings → Setting* moves the whole circuit from the countryside to the floor of a **living room**; both are identical to drive. On High graphics, dusk and night circuits glow (bloom), and the sky lights and reflects in the cars.

### Settings and tutorial

Settings: master / engine / effects / horn volumes, graphics quality (low drops shadows and most smoke and renders at 1× pixel density), and rebindable keys for both split-screen players. A short tutorial runs on first launch (and from **How to Play**): throttle and the tyre screech, deslots, lanes, fuel and tyre wear, pit stops and the start lights.

### Banked corners

Maps can set `banking` (0–30°, the bank of the tightest corner). Banking scales with curvature, stays flat on bridges and at flat crossings, and lets cars corner faster: the grip demand becomes `v²k/g·cos²θ − sinθ`. Sunset Speedway is banked at 24°. Optional `bankZones` (`[{ from, to, banking }]`, lap fractions 0–1) give a stretch of the lap its own bank angle, scaled against that zone's tightest corner: Steepwall Velodrome's bowl is banked at 30° while its infield stays flat.

## Multiplayer (no game server)

1. Host clicks **Host Multiplayer**. A room opens straight away with a 6-character code (for example `B82VDD`). Press **Copy invite link** and send it to your friends.
2. A friend opens the link and joins the race. They can also press **Join Multiplayer** and type the code: pasting a link or pressing Enter connects, and case, spaces and dashes don't matter.

One code works for every driver, **at any time**: the host's **Invite** button (HUD) or **Invite players** (menu) shows the room again while the race keeps running. A driver who joins mid-session rolls out of the pit lane instead of being dropped into traffic. In a room nothing pauses: when the host opens a menu, their car just coasts.

**How rooms work:** the host registers the room on the free public PeerJS cloud server (`0.peerjs.com`) as `slotcar-arena-room-<CODE>`. Guests use it only to find the host and swap WebRTC handshakes. Game traffic then flows directly between the browsers. When strict NATs block a direct path, it goes through the free PeerJS TURN relay instead. The PeerJS client is loaded only when you host or join, so solo play never contacts it.

**Your own signalling service (optional):** build with `VITE_SIGNAL_URL=wss://…` and rooms use the small Cloudflare Worker in `server/` (`signal-worker.ts`, deploy with `server/wrangler.toml`) instead of PeerJS. It relays only the handshake. With `TURN_KEY_ID` / `TURN_KEY_API_TOKEN` set, it also hands every player short-lived Cloudflare TURN credentials, so strict NATs still connect. It also enforces room capacity and lets a migrating host reclaim the old code.

**Manual links (no server at all):** if the PeerJS service is unreachable, open *Manual link* in the same panel. The host creates an invite link, the friend opens it and sends back the reply link that is generated for them, and the host pastes it in. Repeat for each driver. The raw `SCA1:...` codes still work in the paste boxes.

The host gets a distinct **host view**: a purple *Hosting* badge, the Invite button, all the session controls and a "you are hosting this room" banner in the menu. Guests get a green *Guest* badge, no session controls, and a menu that shows whose room they are in.

The host simulates the race (including AI cars) and broadcasts state; guests send only their inputs. There is no authoritative server anywhere.

**Extras:**
- **Watch a Race** joins a room without a car. The camera follows the leader.
- **Reconnect:** if a guest's link drops, their tab retries the room code for a few seconds. The host keeps their car for two minutes, so they slot straight back into it.
- **Host migration:** if the host leaves, the race carries on. Every guest works out the same successor from the last snapshot: the connected driver with the lowest car number. That driver's tab reclaims the room code and restarts the race from that snapshot, with the same laps, times, fuel and tyres. The others rejoin the same code and claim their cars back. Until they do, the AI drives their cars, and the old host's car too. If that fails, a *Host left — re-host?* banner offers to carry the race on in a new room.
- **Room PIN and capacity:** the host can set an optional PIN in the room panel; drivers and spectators are asked for it when they join. A room takes up to 11 guest drivers, and a full room offers to let you watch instead. The track is sent with a checksum, so a guest notices a corrupted circuit.
- **Ping:** the live standings show each guest's round-trip time to the host.
- **Rematch:** guests vote on the results screen. When every racing guest has voted, the host's next race starts by itself.
- **Save this circuit:** a guest can save the host's custom track to their own library from the menu.

### Party mode (big screen + phones)

**Party Mode** in the menu turns this screen (a TV, a projector) into the race venue. The host has no car: the screen shows a lobby with a big **QR code**, the room code and the join link. Everyone scans the code (or opens the link) on their phone, picks a name, paint and car, and presses READY. The phone then becomes their controller. The host picks the circuit, the AI field and the race length, and starts a **race** or a **race weekend**. Drivers can scan in at any time, even mid-race; they roll out of the pit lane.

During the session the big screen runs like a TV broadcast:

- **Auto-director:** cameras cut between the stories on track: close battles (framed from trackside cameras that pan and zoom as the cars pass), the leader, deslots, pit stops and the whole field from above. Shots are held for a few seconds and the angle changes on every cut: trackside, chase, onboard, helicopter or overview.
- **Highlight replays:** a big overtake or a deslot is replayed in slow motion a few seconds later, with a REPLAY sting.
- **Graphics:** a timing tower with live gaps (interval and gap to the leader, measured at timing loops round the lap), pit/out/finished tags and the fastest lap; a top bar with the circuit, session and clock; SAFETY CAR, FINAL LAP and chequered-flag banners; the start lights; a lower third for the car on camera (position, speed, lap, last and best lap, tyres, fuel); pop-ups for overtakes, fastest laps, deslots and pit stops; a live track map; and a small QR code in the corner so latecomers can still join.
- **Classification:** at the flag, a podium and the full result with gaps, pit stops and the fastest lap, then *Race again*, *Race weekend* or *Back to lobby*.
- **Predictions:** before lights out, everyone with a phone, drivers and spectators alike, can call the winner, the first car to deslot and the fastest lap from the Predictions card in their lobby. Picks lock when the lights go out. A correct winner is worth 3 points and each other correct pick 2. The big screen shows who picked what under the start lights, and the lobby and the classification keep a prediction league for the evening, which starts over when the party ends.
- **Driver of the Day:** after the chequered flag every phone gets a 15-second vote for any finisher except its own driver. Votes can change until time runs out, each phone counts once, and the big screen shows the countdown and then the winner with their vote count.
- **Emoji reactions:** phones in party mode and guests in online rooms can send one of six reactions (🎉 🔥 👏 😮 😂 😬) from the small smiley button. They float up over the big screen, or over the HUD online, next to the sender's name; with reduced motion they fade in place. The host allows about one every 1.5 seconds per player. *Settings → Reactions* hides them.
- **Head-to-head records:** every finished race you and another human driver both complete counts as a win for whoever finished ahead (a retirement does not count). Records follow your driver identity, not your name, and show the latest name ("You lead Alex 7–4") in the lobby and on the results screen, online and in party mode.

Click a driver in the timing tower (or press **1–9** for that position) to pin the cameras to them, click again or press **A** to hand control back to the director. **Esc** opens the lobby; the race keeps running behind it.

Phones can only open the link if the page is served from an address they can reach: use the published site, or start the dev server with `npx vite --host` and open the game from your network address. The lobby warns when it is running on `localhost`.

**STUN / TURN:** the network dialog has a *Use STUN / TURN* checkbox. Keep it on for players on different networks. It only asks public STUN servers for your IP and port, and uses the PeerJS relay only when a direct path is impossible. If both players are on the same LAN (or two tabs on the same machine) and the connection stalls, turn it off and open the panel again.

---

## Custom tracks

**Track Editor** lets you click points onto a top-down canvas, drag them around, right-click to remove them, and set the name, author, theme (day / dusk / night), width, lane count, pit-lane section, automatic bridges with supports and guardrails, and the number of lane-change points.

The editor **validates the track live** while you draw: a panel lists every problem it can find — overlapping sections, corners too tight for a slot car, a lap too short to race, a pit or safety-car lane crossed by another part of the track. Errors (red) must be fixed before the track can be saved or raced; warnings (amber) are only advice. **Race this track** drops you straight into a practice session — and a **Back to editor** button on the HUD (and in the menu) puts you back in the editor with your draft exactly as you raced it, so trying out a track is a round trip, not a one-way door.

**Bridges are planned automatically.** Wherever the centreline crosses itself the editor offers a bridge (one pass lifted over the other) or a flat crossing, and where **three or more passes overlap it stacks real multi-level bridges** — a triple crossing becomes a 5 m viaduct over a 10 m viaduct over the table (the level height is yours to choose). Crossings whose ramps could not fit without dragging the other pass up stay flat and are marked as conflicts.

**Set pieces mode** builds a track the way you would build a real slot-car set: straights (5–30 m), curves in four radius classes (14–32 m) turning left or right by 22.5°, 45° or 90°, and lane-change straights. **Close loop** fixes a small gap at the end. **Banked corners** (0–30°) works in both modes.

**Share as a link:** **Copy share link** in the editor, or **Share link** in the library, puts the whole track into a URL (`#track=…`, compressed). Opening that URL adds the track to your library and selects it, with no server and no file involved.

Tracks are saved to `localStorage` and appear in **Track Library** and on the main menu. **Export JSON** downloads a portable `.slotcar.json` file; **Import JSON file** in the library loads one from disk. Anyone can share map files and import them.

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
- `elevations` describe smooth height changes (bridges/viaducts). Where several passes overlap, heights stack into multi-level bridges (5 m / 10 m / 15 m …). `safetySpot` is where the safety car waits.
- `theme` is `day`, `dusk` or `night` (night adds streetlights and glowing edge strips).
- Imported maps are validated and given a fresh id, so sharing never overwrites your own copy.

---

## Sounds

All audio is synthesised with the Web Audio API — engine note that follows speed and throttle, tyre squeal while sliding, a two-tone horn, rival cars passing with a pitch drop, clicks over the track joints, a crowd by the start line, lane-change clicks, collision bangs, countdown beeps, safety-car siren and a finish jingle. No sound files are downloaded. Use the **Sound** button to mute/unmute.

---

## Deploying to GitHub Pages

This project is deployed at **https://csicsi2000.github.io/slotcar-arena/** from `csicsi2000/slotcar-arena`.

1. Pages is configured with **Source: GitHub Actions**.
2. The included workflow (`.github/workflows/deploy.yml`) tests, builds and deploys on every push to `main` / `master` using Node 22 (it runs `npm ci`, `npm test`, `npm run build`, then uploads `dist/`). Deployments are serialized so an in-progress publish is never cancelled midway.
3. To deploy your own fork, enable Pages with the GitHub Actions source and push to `main`.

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
  net/      WebRTC transport: PeerJS rooms plus manual links, room codes
  ui/       menu, HUD, throttle lever, lap times, modals, map editor
```
