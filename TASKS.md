# Task list

Backlog of gameplay, physics, visuals and content work for SlotCar Arena.

## Physics & handling

- [x] Raise the deslotting limit further so there is more tolerance before a car comes off the slot.
- [x] Make deslotting physics look realistic — especially which direction the car flies out.
- [x] Make the car decelerate faster when no power is detected, like a real slot car.
- [x] Automatically reslot the player's car after it falls out (instead of requiring manual recovery).
- [x] Remove manual reslotting entirely — a deslotted car can only wait for the marshal, so coming off always costs the same fixed time.
- [x] Overall: give the game the feel of real slot-car racing.
- [x] Raise cornering speed, acceleration and deceleration a bit further.
- [x] Make deslotting on a bridge look like the car falls off the track.
- [x] Fix the curvature jitter on the default circuits that deslotted cars on flat track; smoothing now works in metres, not samples.
- [x] Make deslotting more forgiving: brief grip spikes are forgiven, slide recovers faster, and contact penalties cool off instead of sticking for the rest of the race.
- [x] Make the car slide the correct way in corners — tail out, nose into the turn — with the slip angle growing with speed like a real slot car.

## Lane switching

- [x] Make the lane-switching graphics less barebone: more natural and smoother.
- [x] When a car uses a lane switcher, make it visibly follow the switch itself, not drift off at a separate, longer random angle.
- [x] Polish the lane-switching lines so they are not just slapped-on lines — use real Carrera Digital tracks as a visual reference.

## Pit lane & safety car

- [x] Fix the pit lane entry and exit so they follow a proper painted line.
- [x] Give the pit lane real functionality: tyre-wear and fuel simulation that forces players to pit during a run.
- [x] Add a dedicated safety-car pit lane that the player cannot enter; the safety car should deploy from it and be faster.
- [x] Make the safety car an optional feature — automatic reslotting is already enough of a penalty for a deslotting player.
- [x] Enter the box with the lane-change control at the pit entry line — remove the extra pit button/key.
- [x] Let players enter the box whenever they want: any road lane works and traffic never locks the door.

## Tracks

- [x] Create more interesting circuits instead of just ovals — use real F1 tracks as references.
- [x] Have the track editor automatically generate bridges where track parts overlap; allow setting each crossing as a bridge or a flat crossing.
- [x] Fix track generation so props do not clip into each other.
- [x] Stack multi-level bridges when three or more passes overlap (0 / 5 / 10 m), with a fixpoint so every pass clears the one below it.
- [x] Validate custom tracks live in the editor: overlapping sections, impossible corners, tiny laps and crossed pit/safety lanes block saving and racing.
- [x] Make "Race this track" a round trip: a Back-to-editor button on the HUD and menu reopens the draft exactly as raced.

## Sound

- [x] Improve the engine sound with a richer, layered motor note.
- [x] Start the tyre-squeal / drift sound sooner, as the car approaches its grip limit, so players get feedback before deslotting.
- [x] Make the screech louder and kick in from half the grip budget so "almost too fast" is always audible.

## Visuals

- [x] Proper tyre-smoke effect on screeching and sliding: puffs spawn at the rear wheels in world space, driven by the same strain curve as the squeal, growing into a plume as the car reaches its limit.
- [x] Angle cars to the track elevation: the body pitches nose-up on climbs and nose-down on descents (and banks through slides) instead of sitting horizontal on slopes.
- [x] Proper Carrera Digital 124-style slide: the tail hangs out as soon as a corner eats into the grip budget, growing with speed, so a merely-too-fast corner already looks like drifting.

## HUD & camera

- [x] Make fuel and tyres prominent HUD elements with icons, plus a clear on-screen "pit now" alert when they run out.
- [x] Default the camera to follow view.
- [x] Move the fuel and tyre cards to the bottom-right corner and make them bigger.
- [x] Add a cockpit view: the camera rides in front of the driver's helmet, looks down the road, pitches with the gradients and swings with the drift.

## Multiplayer

- [x] Show each player's name on their car so players can tell who they are racing against.
- [x] Simplify joining: the host shares one link, opening or pasting it joins automatically and the guest's reply link is generated and copied for them.
- [x] Make remote cars glide for guests instead of glitching: render from a buffered, delayed-clock interpolation of the host's 33 ms snapshots rather than chasing each arrival.

## F1 race weekend

- [x] Add a proper F1-style race weekend: Practice → Qualifying → Race, chained automatically from one menu button.
- [x] Let players press READY during practice (button or R key); when every human driver is ready the weekend switches to qualifying by itself.
- [x] Gate the race the same way: qualifying sets the grid, parks the field on its grid boxes and waits for everyone to ready up (with a timer so one absent driver cannot stall the weekend).
- [x] Give every race start the real F1 procedure: five red lights at one-second intervals on the 3D gantry and a HUD panel, then lights out after a random hold so the start cannot be timed.
- [x] Add jump-start detection: the grid is live while the lights are on, and a car that moves before lights out takes a +5 s penalty; AI drivers wait and launch with a human-like reaction delay.
- [x] Punish a jump start by grid demotion instead of a time penalty: the offender is restaged at the very back of the grid and its throttle is dead until lights out.
- [x] Tell a false starter why they were demoted: a centre-screen verdict ("JUMP START!") stays up through the light sequence, plus the immediate penalty chime.
- [x] Base the starting grid on the qualifying classification — pole ahead, staggered rows, everyone else at the back.
