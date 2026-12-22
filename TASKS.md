# Task list

Backlog of gameplay, physics, visuals and content work for SlotCar Arena.

## Physics & handling

- [x] Raise the deslotting limit further so there is more tolerance before a car comes off the slot.
- [x] Make deslotting physics look realistic — especially which direction the car flies out.
- [x] Make the car decelerate faster when no power is detected, like a real slot car.
- [x] Automatically reslot the player's car after it falls out (instead of requiring manual recovery).
- [x] Remove manual reslotting entirely — a deslotted car can only wait for the marshal, so coming off always costs the same fixed time.
- [x] Overall: give the game the feel of real slot-car racing.
- [x] Make the cars decelerate faster: tried a stronger lift-off motor brake (up to 38 m/s²) and went back to the original 22 m/s², which felt right.
- [x] Raise cornering speed, acceleration and deceleration a bit further.
- [x] Make deslotting on a bridge look like the car falls off the track.
- [x] Fix the curvature jitter on the default circuits that deslotted cars on flat track; smoothing now works in metres, not samples.
- [x] Make deslotting more forgiving: brief grip spikes are forgiven, slide recovers faster, and contact penalties cool off instead of sticking for the rest of the race.
- [x] Make the car slide the correct way in corners — tail out, nose into the turn — with the slip angle growing with speed like a real slot car.
- [x] Fix the jitter that occurs at the start of the race track: the closing segment of the lap now interpolates into sample 0 instead of freezing the car and snapping it over the line.
- [x] Make deslotting look realistic, especially on bridges: a deslotted car skids along the bridge deck and only drops once it goes over the edge, tipping toward the drop; roll and pitch are simulated (free tumble in the air, a bounce on landing) so a car can end up on its side or roof until the marshal reslots it, and the old sine wobble is gone. Guests see the same tumble.

- [x] Let drivers push a stalled car (driver disconnected or stuck) out of the way: after 1.5 s off the throttle a pushed car freewheels, the AI shoves it along and pulls out past it at the next lane change, and none of that counts as an incident.
- [x] Balance the car-setup options: a strong magnet is close to a dominant choice. `setupFactors` (`types.ts:145-149`) gives magnet 0→1 **+32.6% grip** but only **−5.8% top speed** and **+22% tyre wear**, and corner speed scales with √grip, so the grip gain outweighs the drag on most circuits — especially sprints where wear never bites. Gearing is similarly lopsided (accel swings ~31% for only ~10.5% top speed). Retune the trade-offs (e.g. diminishing grip returns, a larger top-speed/accel penalty, or wear that matters over a short race) and add a balance test across the built-in tracks and race lengths proving no setup is strictly best. Re-check the AI, which plans corners from `setupFactors` too (`AIDriver.ts:223`, `:302`).

## Lane switching

- [x] Make the lane-switching graphics less barebone: more natural and smoother.
- [x] When a car uses a lane switcher, make it visibly follow the switch itself, not drift off at a separate, longer random angle.
- [x] Polish the lane-switching lines so they are not just slapped-on lines — use real Carrera Digital tracks as a visual reference.
- [x] Add a few more lane-switching places to every track: nine per circuit, aimed at even shares of the lap instead of bunching on the first straights.
- [x] Move lane changes further from the pit lane branches: every built-in switch now sits at least 45 m from the box entry and exit, so a press near the pit line is never ambiguous.
- [x] On 3- and 4-lane roads, split every two-way X crossover into a left-only piece and a right-only piece 30 m apart, so drivers pick the side by picking the piece; the HUD's next-change arrow now points the right way (it showed left switches as →).

## Pit lane & safety car

- [x] Fix the pit lane entry and exit so they follow a proper painted line.
- [x] Give the pit lane real functionality: tyre-wear and fuel simulation that forces players to pit during a run.
- [x] Add a dedicated safety-car pit lane that the player cannot enter; the safety car should deploy from it and be faster.
- [x] Make the safety car an optional feature — automatic reslotting is already enough of a penalty for a deslotting player.
- [x] Enter the box with the lane-change control at the pit entry line — remove the extra pit button/key.
- [x] Let players enter the box whenever they want: any road lane works and traffic never locks the door.
- [x] Make the pit-crew QTE host-authoritative: a guest currently sends the grade it rolled and `CarPhysics.ts:436` trusts it, so a modified client can multiply `pitTimer` every frame for an instant stop. Grade on the host from a synchronized pointer + tick, accept one grade per pit job with a cooldown, and reject grades outside the box window.
- [x] Make the safety car a real train instead of a global speed cap: enforce queueing behind it, wave-by/lapped-car rules, delta timing and a tyre-temperature reset. *Done in `src/game/SafetyTrain.ts`: the field drops to a 32 m/s delta at once, and the safety car waits in its bay to pull out ahead of the leader. The queue is kept in road order with a gap-based limit, so nobody overtakes. Cars between the safety car and the leader are waved by, with lane changes allowed for them. "SC in this lap" holds the queue until the leader crosses the line, then the green flag. Tyres cool behind the safety car (up to −7% grip) and warm back up over about a lap. The HUD banner shows each driver's role, and each car's limit goes to guests for prediction.*

## Tracks

- [x] Create more interesting circuits instead of just ovals — use real F1 tracks as references.
- [x] Rebuild every built-in circuit from constant-radius corner pieces and real straights, so bends hold one clean curve instead of sharpening mid-turn; add real bridges/crossovers (Kurogane Eight and Neon City are figure-eights).
- [x] Have the track editor automatically generate bridges where track parts overlap; allow setting each crossing as a bridge or a flat crossing.
- [x] Fix track generation so props do not clip into each other.
- [x] Stack multi-level bridges when three or more passes overlap (0 / 5 / 10 m), with a fixpoint so every pass clears the one below it.
- [x] Validate custom tracks live in the editor: overlapping sections, impossible corners, tiny laps and crossed pit/safety lanes block saving and racing.
- [x] Make "Race this track" a round trip: a Back-to-editor button on the HUD and menu reopens the draft exactly as raced.
- [x] Extend the track list with more complex circuits: Hawksmoor Airfield, the Dustbowl Ring and Canyon Knot (a trefoil with three bridges).
- [x] Make the existing maps bigger so they have longer straights: every built-in corner polygon is stretched 1.3× with the corner radii kept, so the bends drive the same and the straights grow (laps are ~30% longer). Ghosts from the old layouts are ignored.
- [x] Make the small track preview pictures less blocky: they now draw the real spline-smoothed centreline at road width, with bridges passing over the road below and a chequered start line.
- [x] Show each track's length in the track list so players know how long a lap is before choosing it.
- [x] Add bigger circuits with much longer straights: Redline Motorplex (a ~460 m pit straight and a stadium section), Saltflat Superoval (a banked tri-oval with a bus-stop chicane) and Copperhead Coil (a two-turn spiral that bridges back over its own ring road). Each has a near-straight kink behind the line so the whole grid stands on the straight.
- [x] Widen 3- and 4-lane tracks so cars in neighbouring lanes fit side by side (lanes are at least 2.6 m), and add three multilane circuits: Quadrant Raceway (4 lanes), Riverside Club (3 lanes) and Neon Quad Arena (4 lanes, night).
- [x] Fix banked turns: they leaned outward and their low edge sank into the ground. Corners now lean into the turn with the inside edge resting on the ground and the outside raised on a grass embankment; cars pitch with the ramps in and out, and a car sliding off the raised side rides down the bank.

## Track editor

- [x] Fix the map editor so it is better and more usable overall: freehand undo/redo (Ctrl+Z / Ctrl+Y and buttons), pan (Shift/right/middle drag, two-finger drag), zoom at the cursor, pinch zoom, zoom buttons, Fit view (F), Del removes the selected point, lap length and a direction arrow in freehand, and Clear and Close no longer throw work away silently.

## Sound

- [x] Improve the engine sound with a richer, layered motor note.
- [x] Start the tyre-squeal / drift sound sooner, as the car approaches its grip limit, so players get feedback before deslotting.
- [x] Make the screech louder and kick in from half the grip budget so "almost too fast" is always audible.
- [x] Add honking to the game: hold H / HORN / controller X; everyone hears it (rivals fade with distance), and stuck AI drivers toot too.

## Visuals

- [x] Proper tyre-smoke effect on screeching and sliding: puffs spawn at the rear wheels in world space, driven by the same strain curve as the squeal, growing into a plume as the car reaches its limit.
- [x] Angle cars to the track elevation: the body pitches nose-up on climbs and nose-down on descents (and banks through slides) instead of sitting horizontal on slopes.
- [x] Proper Carrera Digital 124-style slide: the tail hangs out as soon as a corner eats into the grip budget, growing with speed, so a merely-too-fast corner already looks like drifting.
- [x] Add more car designs so players have more options when customising their car: Rally hatch, Can-Am roadster and Vintage cigar join the four originals, and the body is chosen independently of the paint.
- [x] Replace the gridded tabletop with a living landscape: grass to the horizon, a sky dome (stars and moon at night, a low sun at dusk), hills and mountains, woods and meadows, clouds and hot-air balloons.
- [x] Remove the placeholder scenery: several tree species (autumn colours at dusk), shrubs and rocks, covered grandstands full of fans, spectator banks along the straights, marshal posts at the sharp bends, a TV camera tower, a paddock fan zone, and gravel traps behind the kerbs. Built from shared vertex-coloured parts, so draw calls went down, not up.
- [x] Paint a proper starting grid: a box per slot with the grid number, POLE on the first.
- [x] Give the pit lane real buildings and a clear pit box: a continuous garage row in team colours with hospitality suites and a race-control tower, a lit PIT STOP gantry, red-and-yellow service boxes with BOX lettering, PIT IN / PIT OUT, a crew waiting at the box and a proper pit wall.
- [x] Fix z-fighting on the track: from the overview the grass showed through the asphalt and grooves and lines flickered. The camera's near plane now scales with its distance, and each road layer gets a polygon offset matching its height.

## HUD & camera

- [x] Name the joker lap on screen as "1 PIT TO GO" (then "PIT DONE") so players understand it.
- [x] Make fuel and tyres prominent HUD elements with icons, plus a clear on-screen "pit now" alert when they run out.
- [x] Default the camera to follow view.
- [x] Move the fuel and tyre cards to the bottom-right corner and make them bigger.
- [x] Add a cockpit view: the camera is welded in front of the driver's helmet, looks down the road, pitches with the gradients, banks with the car's roll and swings with the drift.
- [x] Fix the cockpit camera so it stays fixed to the driver's head and does not move around at speed: the eye sits in each body's helmet and copies the car's exact pose with no smoothing.

## Controls & input

- [x] Clean up the controls and remove whatever is no longer needed: one controls table feeds the HUD card, the dialog and the menu hint; the stale P/B pit keys and the dead lane/pit/chat/command network messages are gone.
- [x] Remove the brake control: it is overpowered when other players are not using it. Lifting off is the only braking now, for players and AI alike.

## Multiplayer

- [x] Show each player's name on their car so players can tell who they are racing against.
- [x] Simplify joining: the host shares one link, opening or pasting it joins automatically and the guest's reply link is generated and copied for them.
- [x] Make remote cars glide for guests instead of glitching: render from a buffered, delayed-clock interpolation of the host's 33 ms snapshots rather than chasing each arrival.
- [x] Let players configure their name and car, persisted in browser local storage so the same setup can be loaded next time.
- [x] Allow players to join a session mid-race (after the room is already running), not just from the lobby: the room never pauses, the host can invite from the HUD, and late joiners start from the pit lane.
- [x] Give the host a distinct UI when they are hosting a room (host controls/status vs. guest view).
- [x] Replace full-SDP invite links with short room codes so guests join with one link or tap and no reply copy-paste. Done with the free public PeerJS server (`0.peerjs.com`) plus its TURN relay; manual links remain as a fallback. The Cloudflare `RoomSignaller` in `src/net/signalling.ts` is still unused, if we ever want our own service.
- [x] Party mode: the host runs the room on a big screen without a car. Players join by scanning a QR code or opening the link on their phones. The host starts the race and the screen shows a TV broadcast: an auto-director camera (trackside, chase, onboard, helicopter, overview), highlight replays, a timing tower with live gaps, a lower third, pop-ups for broadcast moments, a live track map and a podium classification.
- [x] Fix guests' own car clipping into the car ahead: the locally predicted car now keeps one car length behind (and is nudged ahead of) the other cars exactly as they are drawn, matching the host's contact rule.
- [x] Validate every inbound network message at the transport boundary (`P2P.ts:274`, `NetSession.ts:304`): `Roster.applyInput` currently trusts `msg.throttle`, and `clamp(NaN)` stays NaN, so a malformed or modified client can poison the host simulation. Coerce booleans, require finite numbers, and clamp ranges.
- [x] Add a stale-input timeout: a backgrounded guest that was holding throttle keeps its car at full throttle forever (`Game.ts:631`, `Roster.ts:167`). Stamp `lastInputAt` and decay throttle to zero after ~500 ms of silence.
- [x] Expire parked cars: a dropped driver's car is parked for 120 s (`Roster.ts:169`) but nothing prunes it or hands it to an AI, so it becomes a stationary obstacle on the racing line (`NetSession.ts:296`, `Game.ts:1162`). On grace expiry, hand the car to an AI or remove it.
- [x] Clean up on reconnect/reclaim: `Roster.reclaimCar` leaves `rematchVotes`, `lobbyReady` and `spectators` behind and never closes the old peer, causing phantom "left" toasts and skewed votes; duplicate tabs also share a `sessionStorage` token. Tear down the old peer, clear all its state, and reject a token held by an open connection.
- [x] Ignore messages from an old transport: handlers close over `this` with no generation id, so a late packet from a closed room can overwrite the new session's snapshot or drop a reissued peer id. Tag each transport with a generation and ignore non-current events.
- [x] Guard room/join races: `joinRoom` never cancels the loser of its 20 s timeout race (`P2P.ts:363`), and `hostRoom`/`joinRoom` have no in-flight guard, so a double-click can leak a room. Use a `settled` flag and a shared in-flight promise.
- [x] Share disconnect detection between room and manual links: manual peers only react to `failed`/`close`, `conn.on('error')` only logs, and `failed` + `close` fire `onDisconnected` twice. Reuse the ICE grace logic, route errors through `onDisconnected`, dedupe per peer, and add a ping-timeout fallback.
- [x] Scope the rematch timer to the session: repeated votes re-arm it, `stop()` doesn't clear it, and a callback from the old session can start a rematch after leaving and re-hosting. Clear on start/stop and capture a generation id.
- [x] Stop re-stringifying the snapshot per guest: `publishSnapshot` sends 30 Hz and `P2P.sendTo` serialises the full snapshot for each peer on a reliable ordered channel, so one lost packet head-of-line-blocks every later one. Serialise once, move state to an unreliable channel, and send deltas. *Done: one `JSON.stringify` per broadcast, an unordered no-retransmit state channel, and slow-field deltas (`src/net/SnapshotDelta.ts`): names, setups, lap lists, events, results and the grid are only sent when changed (repeated 6 frames) or on a key frame every 0.5 s.*
- [x] Handle `visibilitychange`/`document.hidden`: the rAF loop (`Game.ts:421`) is throttled when the host tab is hidden, freezing the room for everyone. Pause and inform guests, or move the simulation tick to a worker.
- [x] Handle `pagehide`/bfcache: `Game.ts:184` closes the transport unconditionally, so returning via bfcache leaves a host that looks connected but whose room code is dead, and a guest that never reconnects. Only tear down when `!event.persisted`, and resume on `pageshow`.
- [x] Host migration: promote the lowest peer id to reclaim the room code and seed `RaceManager` from the last snapshot; otherwise show a "host left — re-host?" screen. *Done (`src/net/HostMigration.ts`): snapshots mark the connected guests' cars (`human`). The lowest such car id reclaims the code and takes car 0, swapping with the old host's car. The others rejoin and claim their car by its new id; the AI drives unclaimed cars. If the migration fails, the network overlay shows a "host left — re-host?" banner that carries the race on in a new room.*
- [x] Add a `resume` handshake so a guest can rejoin with its token and last snapshot time and receive the map, welcome and missed events — this also gives manual links real resume.
- [x] Echo `lastProcessedSeq` in snapshots so `OwnCarPredictor` can replay unacknowledged input instead of only easing error, and so input loss is detectable.
- [x] Add a network-quality overlay: ping, render delay, reconnect count, and a proper "reconnecting… / exit to menu" flow instead of toast-only feedback.
- [x] Wire up `RoomSignaller` (`src/net/signalling.ts`, complete but unused) for TURN credentials, plus room capacity, an optional PIN and a map checksum. *Done: with `VITE_SIGNAL_URL` set, `NetSession` hosts and joins rooms through `RoomSignaller`, with TURN credentials from the service, a requested code for host migration, and capacity. A reference Cloudflare Worker is in `server/`. The room PIN (now with a field in the host panel), the 11-driver capacity and the map checksum are checked in the game protocol, so they work on every signalling path.*
- [x] Fix client-side jumping and glitch-backs (especially during lane switching) so guests get the same smooth gameplay experience as the host: in `OwnCarPredictor.reconcile` (`src/net/OwnCarPredictor.ts:105-114`), `worldJump` compares the un-replayed `v.world` against the predicted `car.world` (causing snaps at speed under RTT), `v.lane`/`v.inPit` are checked before input replay rather than against `replayed`, `replayFrom` discards `lane`/`targetLane`/`lateral`/`inPit`/`world`, and `seed`/`build` reset `laneT = 0` without replaying `history` or smoothly easing lateral/lane corrections. Audit snapshot interpolation (`SnapshotBuffer.ts`), lane-change sync (`CarVisual` lacks `targetLane`/`laneT`), and reconciliation smoothing end-to-end so guests never visibly snap backward or flicker across lanes.

## F1 race weekend

- [x] Add a proper F1-style race weekend: Practice → Qualifying → Race, chained automatically from one menu button.
- [x] Let players press READY during practice (button or R key); when every human driver is ready the weekend switches to qualifying by itself.
- [x] Gate the race the same way: qualifying sets the grid, parks the field on its grid boxes and waits for everyone to ready up (with a timer so one absent driver cannot stall the weekend).
- [x] Give every race start the real F1 procedure: five red lights at one-second intervals on the 3D gantry and a HUD panel, then lights out after a random hold so the start cannot be timed.
- [x] Add jump-start detection: the grid is live while the lights are on, and a car that moves before lights out takes a +5 s penalty; AI drivers wait and launch with a human-like reaction delay.
- [x] Punish a jump start by grid demotion instead of a time penalty: the offender is restaged at the very back of the grid and its throttle is dead until lights out.
- [x] Tell a false starter why they were demoted: a centre-screen verdict ("JUMP START!") stays up through the light sequence, plus the immediate penalty chime.
- [x] Base the starting grid on the qualifying classification — pole ahead, staggered rows, everyone else at the back.
- [x] Fix ready-up / ready timer so the race never starts with drivers who have not pressed ready when the time limit expires: they sit the race out and return next session; with nobody ready the grid keeps waiting.

## Race correctness

- [x] Order same-frame finishes by crossing time, not array order: `checkLap` runs before `updatePositions` (`RaceManager.ts:687`), so two cars crossing in one frame tie on `finishTime` and keep insertion order — often declaring the host/P1 the winner. Interpolate the crossing from `prevS`/`s`/speed and add a two-cars-one-frame test.
- [x] Fix timed-race finishes reading the previous frame's position: `checkLap` tests `car.position === 1` (`RaceManager.ts:825`) before positions are assigned at `:691`, so a lead change on the clock-expiry crossing flags the wrong car. Compute the order first or use `leader()`.
- [x] Stop awarding championship points and the fastest-lap bonus to DNFs: `Championship.ts:67` and `:86` ignore `ResultRow.finished`. Require `finished` (optionally a 90%-distance classified rule) and classify retirements with no points.
- [x] Give human championship entries a stable identity: `Championship.ts:43` keys them by lower-cased display name, so two "Alex" players share one entry and renaming loses history. Key by a persistent profile/token id and migrate existing saves.
- [x] Count low-speed line crossings: `RaceManager.ts:801` requires `speed > 1`, so a car that creeps over the line or is reslotted just before it during the grace period never registers a lap (an unfair final-lap DNF). Detect the crossing from `prevS`/`s`/`forwardDistance` and narrow the reslot guard.
- [x] Store exact finish times for the photo finish: replay frames are quantised to 30 Hz (`Replay.ts:5`), so distinct crossings can show "0.000 s". Keep each car's `finishTime` in the frame or read `session.results`, interpolate, and display meaningful precision.
- [x] Fix the unreachable backwards-clock reset in `Replay.ts:26-29` (it sits after the `nextAt` early return).

## Modes, polish and code health

- [x] Split-screen local multiplayer: two cars and two cameras on one screen, a second key set or one gamepad per player, and a player-2 HUD.
- [x] Time trial with ghost cars: unlimited practice with no wear, a best-lap ghost saved per circuit, a live delta, and ghost export/import to race a friend.
- [x] Piece-based track editor ("Set pieces"): straights, curves in four radius classes, lane-change pieces, and a close-loop helper.
- [x] Car setup: magnet strength (grip vs. tyre wear and drag) and gearing (acceleration vs. top speed).
- [x] Championship mode with F1 points, standings after each round, saved in the browser.
- [x] Race length options: 3/5/8/12/20 laps or 3/5/10 minutes; fuel and tyre use scale so longer races need exactly one stop.
- [x] Banked corners: maps set a bank angle; it is applied in the physics, the rendering and the AI. Sunset Speedway is banked.
- [x] Multiplayer: spectator seat, reconnect to your own car, ping in the standings, rematch votes, and saving the host's track.
- [x] Share tracks as a link (`#track=`, compressed into the URL).
- [x] Installable PWA with an offline cache and an install button.
- [x] Instant replay with a slow-motion photo finish.
- [x] Settings: volume mixer, rebindable keys for both players, graphics quality.
- [x] First-launch tutorial, including how fuel and tyre wear affect the car.
- [x] AI: corner speed and braking planned from the track, racecraft (follow, set up, pass, defend), and a fuel and tyre strategy. Hard is now about 25% faster than before and Easy, Medium and Hard finish in that order.
- [x] Code health: input moved to Input.ts and settings to Settings.ts; new screens in ui/Panels.ts.
- [x] Browser smoke test (`npm run test:e2e`, Playwright in installed Chrome): boot, quick race, two tabs connecting.
- [ ] Mobile performance on a real phone. *Static trackside meshes are now merged per material (`src/render/batchStatic.ts`): night Port Lumière's track scenery went from ~716 objects / 320 shadow casters to 80 / 13, and in-game it is ~142 draw calls with 8 cars. Cars are now batched too: each car's static bodywork is baked into one mesh per material and the four wheels are instanced (seven parts each, one InstancedMesh per part), so a car went from ~79 meshes to ~22; with three cars on Port Lumière a frame dropped from ~300 to ~164 draw calls. Still to do: measure on a real phone.* Desktop measurements with an 8-car field on night Port Lumière at phone size: about 1000 draw calls on high or medium and 478 on low. Batching trackside objects (instancing) would help weaker phones.
- [x] Split the network code out of Game.ts into its own module: `src/net/NetSession.ts` (transport, messages, reconnect, snapshot/input streams) and `src/net/Roster.ts` (the host's per-peer bookkeeping, unit-tested).

## Performance & robustness

- [x] Cache HUD element references and stop rebuilding per frame: `UI.updateHUD` runs ~30–40 `querySelector`s and regenerates the standings `innerHTML` at 60 Hz (`UI.ts:1130`, `:1355`), even though `.standings` is hidden on phones. Write only changed values, throttle standings to 5–10 Hz, and skip hidden sections.
- [x] Do the same for the broadcast HUD: `BroadcastHud.ts:242` rebuilds the focus card every frame and rewrites five SVG attributes per car per frame.
- [x] Render on demand while paused: the menu/editor freeze simulation (`Game.ts:426`) but `:524` still renders every frame behind a translucent overlay. Render once on pause/resume and skip the loop while `document.hidden`.
- [x] Let graphics quality reach the expensive knobs: `setQuality` (`GameRenderer.ts:127`) only changes DPR, shadow on/off and smoke, while the shadow map is always 2048² (`Environment.ts:138`), antialias is always on, and night scenes always allocate 8 point lights (`Environment.ts:405`). Scale all of them per tier.
- [x] Make tyre smoke one draw call: the 160 pooled sprites each have their own `SpriteMaterial` (`SmokeSystem.ts:54`), so a multi-car slide issues up to 160 transparent draws. Use one `Points`/`InstancedMesh` with per-instance size and alpha.
- [x] Feed `GameRenderer.stats` (`GameRenderer.ts:282`) into adaptive quality: drop DPR/shadow size/smoke from a frame-time EMA before the player notices.
- [x] Add an F3 performance overlay showing draw calls, triangles and quality.
- [x] Self-host the Google Fonts `@import` (`style.css:1`): it is render-blocking and the service worker only caches same-origin, so a cold offline launch falls back to system fonts and shifts layout. Ship woff2 files and preload them.
- [x] Add an update prompt instead of `skipWaiting()`/`clients.claim()`: the service worker deletes old caches on activate, and a long-lived tab that lazily imports `peerjs` (`P2P.ts:100`) can request a chunk that no longer exists, breaking Host/Join after a deploy.
- [x] Surface storage failures: `MapStore.persist` (`MapStore.ts:29`) only logs quota errors, so a player can "save" a track and lose it. Show the error and offer file export.
- [x] Handle WebGL failure and context loss: `main.ts:12` constructs `Game` unguarded and there is no `webglcontextlost` listener, so unsupported devices or a mobile context loss get a blank screen.

## Accessibility & polish

- [x] Allow pinch zoom: `index.html:5` sets `maximum-scale=1, user-scalable=no`.
- [x] Announce race events to screen readers: toasts (`UI.ts:308`) and centre banners have no `aria-live`, so "Fuel critical" and "BOX, BOX!" are silent. Label the canvas too.
- [x] Honour `prefers-reduced-motion` (many CSS animations) and add UI scale and high-contrast/colorblind-safe car markers.
- [x] Fix keybinding listeners accumulating: each "Press a key…" click in `Panels.ts:110` adds a capture-phase handler that is only removed when it fires, so closing/re-arming leaves stale listeners that swallow the next key.
- [x] Add Open Graph/Twitter meta tags and a preview image, since link sharing is a core feature.

## Engagement & progression

- [x] Medals on every circuit: bronze / silver / gold lap times per circuit, plus a hidden "author" time that shows up only after gold. Derive the targets from a reference lap driven by the Hard AI (fixed setup, no wear), so custom tracks get medals automatically, and pin the built-in values in a test so physics changes cannot quietly move them. Save the best medal per circuit in local storage, show it on the track-list thumbnails and in a medal count on the racer card, and let time trial race a "next medal" ghost recorded from the reference lap.
- [x] Sector times: split every lap into three sectors (reuse the broadcast timing loops) and colour each split purple (overall best), green (personal best) or yellow. Show live splits in the HUD and the Lap Times panel, add a sector delta to the time-trial ghost readout, and add sector columns to the party-mode timing tower.
- [x] Lift-off coach: after a time-trial lap, show a speed trace against the ghost or the medal reference, with markers for where the player lifted earlier or later than the reference into each corner and where they deslotted. Since there is no brake, the lift-off point is the skill; make it visible.
- [x] Challenges & achievements: an event-driven tracker that listens to race events (finishes, overtakes, deslots, pit stops, jump starts, lane changes, medals) and saves progress in local storage. Start with ~25, e.g. win from the back after a jump start, finish a 12-lap race with no deslots, pass three cars through one lane switch, pit stop under 2 s with a perfect crew dial, gold on every circuit, win a pursuit. Show an unlock toast (aria-live), an Achievements panel in the menu with progress bars. Guests earn them too, tracked locally from snapshots.
- [x] Cosmetic unlocks tied to achievements and medals: paint finishes (metallic, chrome, matte, glow on night tracks), horn sounds, racing numbers and simple livery stripes. Unlocked items appear on the racer card; in multiplayer they travel with the profile like paint and car do now.

## Race modes & gameplay

- [x] Push-to-pass: a race option with two variants. **Boost** gives every car a small energy budget (e.g. 8 s per race, scaled with distance) that adds voltage, so more top speed and acceleration but more grip demand, which makes using it into a corner a deslot risk. **DRS** opens zones on the long straights, usable only if the car was within 1 s of the car ahead at the detection line. Add a hold control to the controls table (keyboard, controller, touch button, split-screen player 2), a HUD meter, a host-authoritative budget so guests cannot fake it, AI usage on straights and when attacking or defending, a broadcast-HUD indicator, and the boost sound plus a visual cue (exhaust glow, motor pitch).
- [x] Pursuit mode: cars start spread evenly round the lap (two cars half a lap apart, more cars at equal gaps). Catching the car ahead (contact in the same lane, or passing it in another lane) eliminates it; the last car left wins. If nobody is caught within a lap limit, the car that gained the most ground wins. Fuel and tyre wear off by default. Needs start slots off the grid boxes, a gap-to-target readout in the HUD, AI that commits to lane changes to chase, and support in split screen, online rooms and party mode.

## Post-race & social

- [x] Post-race awards on the results screen and the party-mode podium, computed from the session statistics: Driver of the Day, Hard Charger (most places gained), Best Overtake, Cleanest Driver (no incidents or deslots), Gravel Collector (most deslots), Fastest Pit Stop, Top Speed. In party mode, Driver of the Day is a 15-second vote on the phones; elsewhere it is picked from places gained and clean laps.
- [x] Shareable result card: render the classification, awards and circuit thumbnail to an image (`canvas.toBlob`), then share it with the Web Share API, falling back to download.
- [x] Predictions in party mode: before lights out, phones and spectators pick the winner, the first to deslot and the fastest lap for points. Show the picks on the big screen and keep a running prediction leaderboard for the evening (reset when the lobby closes). Validate and lock picks on the host at lights out.
- [x] Emoji reactions: phones and online guests can send a small set of reactions that float up over the big screen or the HUD next to the sender's name. Rate-limit and validate them on the host, and add a setting to hide them.
- [x] Head-to-head records: keyed by the persistent driver id, track wins against each opponent in finished races ("You lead Alex 7–4"), show them in the pre-race lobby and on the results screen, and keep them in local storage. Builds on "Stable driver profiles" below.

## New circuits

Each new layout should feel unlike the existing GP polygons, figure-eights, trefoil, paperclip, tri-oval and spiral. Build them from constant-radius corner pieces like the others, keep every lane change ≥ 45 m from the box branches, and add each one to the track tests and the medal reference test.

- [x] **Switchback hillclimb** (dusk): a ladder of four or five alternating hairpins climbing a hillside on viaducts, then one long fast descent back down to the pit straight. The biggest elevation change in the game; lift-off timing changes uphill vs downhill.
- [x] **Dogbone** (day): two tight bulb hairpins joined by two long parallel straights that pinch close together in the middle, so cars race nose-to-tail past each other in opposite directions. Short lap, made for sprints, DRS and pursuit.
- [x] **Double-decker** (night): a long section where the track runs directly above itself on a parallel deck before peeling away, so you see the cars beneath you. Uses the stacked-bridge planner.
- [x] **Velodrome roval** (day): a small, steep bowl at the 30° banking limit with an infield road course that drops off the banking and crosses the oval flat in the middle. Flat-out on the bowl, slow technical infield.
- [x] **Downtown blocks** (night): a city grid of 90° corners and short-to-medium straights between blocks, with one tight square-ish chicane. No sweepers at all, so every corner is a hard lift.
- [x] **Riverbend esses** (day): a flowing chain of linked S-bends with almost no straight longer than a few car lengths. A rhythm track that rewards smooth throttle over raw speed.

## Feature ideas

- [ ] Host-verified pit crew with a synchronized pointer/tick, per-event cooldowns, a visible crew-skill stat and anti-cheat tests.
- [ ] Sub-frame finish-line camera and slow-motion photo finish tied to exact `session.results`.
- [ ] Stable driver profiles with persistent IDs, reconnect merging, head-to-head history, and dropped-score/sprint formats.
- [ ] Weather and track conditions (dry → damp → wet) feeding the existing grip model.
- [ ] Tyre compounds and fuel load as strategy choices.
- [ ] Formation lap and flags, plus a proper safety-car restart procedure.
- [ ] Career/championship expansion: multi-season persistence, teams and promotion/relegation.
- [ ] Daily seeded time trial with a static leaderboard and ghost upload.
- [ ] Ghost v2: record pose/drift/lane-change state (and a deterministic AI seed) so ghosts and AI races replay identically across clients.
- [ ] Livery/number editor with decals and per-car presets.
- [ ] Community track gallery and "remix this track" built on `ShareLink`.
- [ ] Ghost/replay vault in IndexedDB with shareable links.
- [ ] Photo mode and highlight clip export (`MediaRecorder`/`toBlob`).
- [ ] Assist modes (steering assist, throttle limiter) for younger/new players.
- [ ] Localization/i18n.
- [ ] Music and positional audio.
- [x] Haptics: gamepads and phones shake as grip runs out and on a deslot (Settings → Vibration).
- [ ] Haptics on lights-out and pit entry.
- [ ] Low-rate spectator/TV stream with camera control, reusing party mode.
- [ ] Steward/incident report: turn contact events into an investigation/penalty queue and a post-race report instead of instant +5 s.
