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
