# ROADMAP.md

The single plan for Airfield Tycoon: what is built, what is left for MVP 1, and in which order. Scope and status live here and nowhere else. Design lives in `docs/`, starting with `docs/DESIGN_REVISION_4.md`.

Last restructured on 2026-11-12, after the revamp brief.

## Next session: start here

1. Read `CLAUDE.md`, then this file.
2. Phases 1, 2, 3, 3b and 4 are done. T81, T32, T82 (prop effects), T50 (events) and T45 (asset sharpness) closed on 2026-11-23; T83 moved to MVP 2 (owner, 2026-11-23). T35 (menus) closed on 2026-11-23, T36 (flyouts, alert center, overlay list) on 2026-11-24. T37 (three engines) closed on 2026-11-24. T38 (acceptance) closed on 2026-12-19 after the owner's 3 hour session, so MVP 1 is complete. Next work comes from section 5 (MVP 2) and `handoff/BACKLOG.md`; take it only as the owner names it.
   Phase 6 (Blue Hangar UI): R6-01 to R6-08 and DEM1 to DEM3 closed on 2026-11-25; R6-07b and R6-09 to R6-11 on 2026-12-01. R6-12 closed the same day, R6-12b and R6-13 on 2026-12-07, PL2 and PL3 on 2026-12-08. Phase 6 is done.
   Passenger flow (phase 3 follow up, owner 2026-12-01): PX5 (drawn queue lines) closed on 2026-12-01 and PX6 (individual passengers in the sim, hard rule 6 rewritten) on 2026-12-02. PX7 (individual movement) and PX8 (individual render) closed together on 2026-12-03. PX9 (navigation grid, fixture walk masks, queue lanes, routes on the grid) and PX10 (per passenger simulation, cohorts dropped) closed on 2026-12-19.
3. Build on what T59 and T47 left: `src/shared/standSnap.ts` (single stand snapping), `Stand.accepts`, the marking layout in `src/render/markings/standLayout.ts` (`sheetFunnel`, `frontZones`) with its painter in `standPaint.ts`, and the map badges in `src/render/standStates.ts`.
6. Known leftovers are in `handoff/BACKLOG.md`, known limits in `docs/ARCHITECTURE.md` section 13.
7. Browser tests in the cloud session run with `PW_CHROMIUM_PATH=/opt/pw-browsers/chromium npx playwright test --project=chromium --trace off`. Firefox and WebKit are in `/opt/pw-browsers` too: add `E2E_ALL=1 --project=firefox --workers=1` (or webkit); more workers run out of memory.

## 1. Direction

The game benchmarks the mechanics of Airport CEO and gives them its own flavor:

* Mirrored mechanics: prefab stands that must connect to a taxiway, a weekly flight planner, drawn service roads, vehicle depots, a fuel farm, hired staff, franchise tenants and incidents with choices.
* Own flavor: real world scale, free or grid placement, real aircraft data, and procedural airlines, destinations, tenants and events, so no two seeds play alike.
* Only mechanics and player experience are mirrored. No art, text or screenshot of that game enters this repository.

`docs/DESIGN_REVISION_4.md` holds the rules. Its 33 values (D1 to D33, listed in `handoff/QUESTIONS.md` under 2026-11-12 T58) are accepted as recommended by the owner on 2026-11-12. D9 and D12 were set by the user directly. Each value moves into `src/data` with a zod schema in the task that first uses it.

## 2. How to use this file

* Work goes phase by phase, top to bottom. Inside a phase, take the first `todo` task whose dependencies are `done`.
* Status values: `done`, `doing`, `todo`.
* A task gets a spec only when it starts. The `grill-me` interview settles the open decisions, and the result is written to `handoff/tasks/<id>.md`. When the task closes, its decisions go to `docs/ARCHITECTURE.md` section 12, its row here is set to `done` with the commit hashes, and the spec and work notes are deleted. Git keeps the history.
* The specs already in `handoff/tasks/` for `todo` tasks were written before the revamp. Treat them as drafts and refresh them against design revision 4 when the task starts.
* A phase closes when every exit criterion is seen working in the dev build and the full `npm run verify` is green.
* The "Replaces" column names older task ids whose content the task absorbs. Their old specs can be read with `git show 16e5468:handoff/tasks/<file>`. The old milestone checklist is `git show 16e5468:docs/ROADMAP.md`.
* Bugs passed with notice or skipped as minor are logged in `handoff/BACKLOG.md`, per the bug triage rule in `CLAUDE.md`.

## 3. What is built (2026-11-25, after T89 to T96, R6-01 to R6-08 and DEM1 to DEM3)

A player can start a seeded game, buy land, build an airport, sign airlines and watch flights operate. Aircraft move at three times real time at speed 1 and a game day takes 40 real minutes at 1x and 5 at 8x; a HUD button skips to 06:00 the next morning at the rate of a day in 30 seconds. Sandbox works finish at once, and a contact stand operates as soon as it has a gate desk. Every passenger walks as an agent of its own along flow fields that never cross walls, keeps right in loose pairs behind its group leader and keeps its distance from others, queue on a short straight stub back from each desk front with a loose crowd behind its end, or along a queue line the player draws from a desk front with belts on both sides, where one line serves the whole row of desks beside its head from one shared queue and a full line goes on single file past its end, stand at the desk or walk through the security lane while they are served, sit on free seats when they rest or wait, and wait in the lounge of their gate until the aircraft is on the ground. Terminals are zoned into Public, Secure, Commercial, Staff and International areas joined only through security lanes, security exits, eGates, customs and staff doors, with a zones overlay that shows breaches. Every transition fixture places a block of its exit zone past its exit and of its entry zone before its intake, its ghost labels the intake and the exit, and its exit badge pulses until the zone beyond is carried on; clicking a fixture or prop selects only that item, even beside a curb road or a stand. Unzoned floor starts Secure on the apron side and Public on the landside, so a security lane and exit must join them. Every fixture has a name such as Gate desk 3, shown on hover and renamable in the inspector, and picking a gate desk, a check in desk or a stand draws dashed lines to what it serves. Passengers travel in groups of individuals who get hungry, thirsty or tired, each walk alone to the shop, seat or toilet they want airside while the group waits for them, and their satisfaction drives the airport rating. Arriving passengers walk from the gate through immigration (international flights), baggage claim and customs to the curb, and their satisfaction counts in the rating. International departures queue at passport control in departure mode after security, and airlines offer and fly international routes only once a terminal holds the whole international flow (departure and arrival passport control, an international gate desk and customs). Bags travel between the bays and the aircraft on tractor trains that reverse into bay slots, bays need a service road, and a Baggage load overlay shows the belts. Domestic arrivals queue at a security exit whose rate follows its level before they reach the claim. Check in desks, 16 m security lanes, passport control and gate desks come in three levels that serve faster and cost more, placed at any level or upgraded in place through works that close the fixture, with a cancel and full refund; premium passengers want a level 3 check in and get a priority lane at a level 3 gate desk. Players furnish terminals with 100 kit props on a 0.5 m grid (seating, lounge, washroom, decoration, vending, screens, service, office and back of house) from a Furnishing menu; props block walking, washroom props of a room are its toilets, and seats and decoration raise the rating. Every fixture and prop turns in quarter turns and needs a clear use area (the side people use, and the staff side of desks) that its ghost shows hatched beside its true size sprite and that placement checks; queues start on the front side. Placed fixtures and props are selected to move, turn or remove them, a Remove card in the terminal menu takes the item under the cursor, and one undo history covers airfield and terminal edits alike. Travelator pairs of 8, 16 and 24 m from a Circulation tab carry people faster along their length. Terminal rooms get dirty as passengers use them, and cleaners based in janitor rooms walk to the dirty rooms from the nearest base and clean them, so terminal cleanliness counts in the rating. Security exits are staffed by an officer and run at half rate without one. Every airline turnaround needs an apron crew from the depot pool, drawn beside the nose, and waits at chocks with a ramp crew delay when none is free. Shops are tenant units: the player zones a rectangle of terminal floor for a convenience shop, quick food, cafe, bar, books and gifts or pharmacy, brands generated per seed apply for it, and the accepted tenant furnishes it and pays rent per m2 plus a share of the sales counted from real visits; advertising campaigns buy extra applications and the brand pool grows with yearly passengers. Vending machines are small shops that meet hunger, thirst or the shop want and give the airport a share of their sales, ad totems and LED walls earn per daily passenger, and flight boards and signs raise the wayfinding part of the rating. Every game day a seeded event director draws one event from a data deck (rain, fog, strong wind, fuel delivery delay, vehicle breakdown, VIP flight, diversion, staff shortage); an event card offers two choices with their cost, and the cheaper fallback applies after 2 game hours, so preparing for weather, paying for priority fuel, repairing a vehicle, hosting a VIP, accepting a diverted aircraft or paying overtime each trade money against service. Games start from a two step new game panel (site with a preview mini map, then airport name, codes and brand color) as a career or a sandbox with unlimited cash and the whole site owned, over a demo airport behind the main menu; the pause menu saves into the current slot or as a new named slot, and the load screen shows save cards with a map thumbnail that load, rename, duplicate and delete. The check in desk grows with its level, 2 x 2 m, then 4 x 2 m on two cells for levels 2 and 3, and an upgrade needs a free cell to its right; security lane level 1 has a simpler look. The HUD follows the Blue Hangar design: a light theme by default, a top bar with weather, clock, cash, rating and counts popovers, a grouped tool rail, build flyouts with variant tiles, a bottom task bar for modes and management sheets, and a minimap that can be opaque, faded or hidden. Service roads are 8 m with two lanes like the strip behind contact stands, bend in small curves that their markings follow, snap to road corners, any point on a road, alignment guides, angle steps and the grid, and form junctions with rounded kerbs, give way lines, lane arrows and zebras at building doors. Every demolish act asks first in a modal that shows the refund. Runways, taxiways and service roads each have a Demolish tile that removes the stretch the player drags along (runways only from an end), with a pro rata refund and an alert for each stand or bay that loses its access; a Bulldoze tool removes a single clicked item or sweeps a dragged box with a checklist of types and counts. Save format version 52.

| Area | Built |
| --- | --- |
| Foundation | Deterministic sim in a worker, fixed timestep, command log and replay, saves with migrations, autosave, export and import, crash panel, quality governor, CI with lint, tests, stress and Playwright in three engines |
| Site | Seeded terrain, parcels with purchase, wind, climate, city, two presets, minimap and camera |
| Airfield | Runways with works, taxiways with the revision 2 pavement generator, holding points, rapid exits, parallel taxiway prefab, aprons as merging polygons with remove and extend tools, single stands in four sizes that face and snap onto the nearest taxiway with R rotation and lead in along a taxiway bend (PL1), pass through stands that aircraft leave forward along a lead out to a taxiway ahead of the nose (or by push back without one), with the taxi through markings of the sheet, a lead in fork, a taxiway clearance check, their own paved slot, GA, commercial and cargo toggles and a taxiway connection line in the inspector, stand markings that follow the surfaces sheet (wing stop outline, double restraint line, stop ladder, push limit, emergency, no parking, GSE and GPU zones, zebra and STOP on the service road, GA marks per surface), red and amber connection badges on the map, GA blocks, turn pads (look frozen), obstacle surfaces, wingtip envelopes, construction grid with snapping, a marker and tooltip for every snap target in the runway, taxiway, apron and stand tools, taxiway segments drawn by press and drag, alignment guides that name what they follow and snap to the crossing of two guides, rectangles placed by click, move, click with a build confirmation, one Apron menu with build, extend and remove, aprons that join a taxiway with a paved shoulder and dashed edge, runway junction lead ins and fillets for any taxiway drawn onto a runway, a road stub ghost with the nearby road points, undo and redo. Construction grids along runways, taxiway segments, aprons and terminals show as a strip within 60 m of the cursor; stands snap to the apron grid, the apron edge and the next stand, and the apron rectangle snaps to the strips (PL2, PL3) |
| Aircraft and movement | All 42 Phase 1 aircraft types (T105), drawn from sprite variants of shared bases in four tiers; airlines fly the passenger types of their scope, business jets fly as general aviation and the four freighters wait for cargo (T53); stands take a type by span and length, so the CRJ200 and CRJ700 need medium stands, taxiing along the painted bend and junction curves, taxi network with conflict sets, routing, whole run claims on two way pavement with holding short at junctions, junction priority, push back, tow back of a pair nose to nose, aircraft kept in place through airfield edits, deadlock handling, performance checks, wake separation |
| ATC | Free standing tower with five levels and a movement budget per runway; it squares up with nearby pavement and terminals and turns to any whole degree (T103) |
| Terminal | Free size building on a 2 m grid, walls, doors and windows in three widths with swing zones, rotation and flip (T97 to T99), zones, room validation, check in, kiosk, bag drop, security, passport booth, gate desk, six shop fixtures, floor index in the data model. Furnishing props on a 0.5 m grid with wall and desk mounts, a walking block, washrooms as toilet nodes and comfort and ambience in the rating. Check in, kiosk, bag drop, security, passport, gate desk and every prop are drawn from the terminal asset kit with detail tiers and shadows, the four leveled families in the art of their level, and fixtures under works hatched. Fixtures and props are moved, turned and removed after placing, with sprite ghosts and use areas (T85). Baggage: screening machines in staff screening rooms, bays on the exterior wall and carousels placed with a baggage tool and drawn from the kit, linked automatically under the floor; departure bags flow from the desks through screening to the bay of the flight's stand, loading waits up to 15 minutes for late bags and lost bags lower satisfaction, arrival bags reach the carousel of the stand's bay; node and stand inspectors show bays, carousels, connections and warnings. Carousels come in three sizes and old belts become carousels on load. Bays need a road from a depot to the point beyond their staging lanes; tractor trains take arriving bags from the stand to a bay slot and departing bags from a slot to the aircraft, and a stand whose bay no train reaches loses its bags. The Baggage load overlay draws the under floor belts by load with flow chevrons and buffer rings. Clicking a placed fixture or prop opens a popup with Relocate, Rotate and Demolish (with a confirm), also in the inspector; a check in desk's bag chute sits behind it and shows in the ghost. Zoomed out, a terminal shows as a roof with a blue airside band and skylights (R6-12b) |
| Passengers | Every passenger travels alone with its own profile, journey, needs and queue place (PX10), walking graph on a 0.5 m navigation grid where every fixture blocks at its real shape and only its walkable section is open, drawn queue lines entered at their open end and followed to the desk (PX9), service nodes and queues, journey from curb to boarding, people atlas with 30 recipes, density, queue and walking distance overlays, arrivals through immigration, baggage claim and customs to the curb |
| Staff | Airport staff as individuals with a role, shift and station: check in and gate agents, security officers and border officers work three shifts of 8 hours from the staff center, hired automatically within a cap per role, with breaks covered by a relief. A desk or lane with nobody on it serves no one, one officer on a two officer lane serves at half speed, and a screening machine needs an officer. Staff are drawn behind their desks and walking in uniform, wages follow the hired staff, a staffing coverage overlay shows each station by the percent short, and the Staff sheet in the staff category sets the cap per role. Security exits need one officer (half rate without), apron crews of two work from the depot for each airline turnaround, and cleaners from janitor rooms keep the terminal rooms clean (T81). Save format 38 |
| Flights | A destination network of 80 generated airports per seed, airlines that sign with flight series on fixed weekdays, a weekly planner with day tabs where one drop places a series on all its days, an auto planner, airline satisfaction with cancellations, renewals and new airlines approaching as stars grow, flights board, general aviation arriving on its own |
| Ground handling | A ground handling depot that stores the fleet (24 vehicles each, a starter set on build) and service roads the player draws, joined to the road strips of contact stands, with hold lines where they cross a taxiway. Vehicles leave the depot, drive the road keeping right and giving way at junctions and to aircraft at crossings, take stand paths that never cross the aircraft to door positions from data, and drive home. Tractors tow 1 to 4 carts by stand size. A commercial stand with no road from a depot turns around 25 percent slower and shows an amber badge. Supporting buildings: a fuel farm with tanker deliveries that sells fuel and holds flights it cannot fuel, a fire station whose vehicles set the fire category that airline types need after a 7 day grace, a catering unit that sends its own trucks, and a staff center, cleaning depot and maintenance workshop that wait for later tasks. Aircraft stop with the nose gear on their stop line. Airline turnarounds run a task list (chocks, power, stairs, deboarding, unloading, cleaning, catering, fuel, water and waste, loading, boarding, doors) whose vehicle tasks wait for a docked vehicle of the owned fleet, and the flights board shows each delay with its cause and whether the airport or the airline owns it. GA keeps a fixed turnaround time. Stand upgrades through works: a hydrant pit fuels by dispenser, fixed ground power replaces the GPU, a bus bay lets a stand far from its gate board by bus. The stand inspector assigns the gate desk |
| Business | Seven generated airline slots with rating gates, contracts and fees, stars from passenger and airline experience (cleanliness and ground handling included), daily ledger, one term loan, tenant units with generated brands, applications, campaigns, rent and sales share (T32), ratings, a seeded event director with a deck of eight events and two choices each (T50) |
| UI | Main menu over a demo airport, a three step new career wizard with seed, site report, live site preview, airport name and codes and brand color (R6-10), career and sandbox modes, named saves with thumbnail cards, settings, credits and a full pause menu (T35), build flyouts beside the left rail, a right panel with Select, Build and Edit modes and a UI scale setting (R6-07b), an alert center with grouped alerts and a jump to the stand, an overlay list with every overlay and map layer (T36), top bar, tool rail, build menu, context bar, inspectors, sheets, toasts, guided start checklist |


## 4. MVP 1 phases

MVP 1 ends with the acceptance task T38.

| Phase | Theme | Tasks | Status |
| --- | --- | --- | --- |
| 0 | Repair | T57, T58, T69 | done |
| 1 | Stands and flight planning | T59, T47, T61, T62, T72, T70, T71 | done |
| 2 | Ground handling | T60, T64, T65, T63, T43, T66, T78 | done |
| 3 | People | T54, T67, T20, T68, T79, T80, T81 | done |
| 3b | Terminal kit | T73, T74, T75, T76, T77 | done |
| 4 | Tenants and events | T32, T82, T50 | done |
| 5 | Shell and release | T35, T36, T45, T37, T84, T85, T86, T87, T88, PX9, PX10, T38 | done |

Phase 3 depends only on finished work until T20, so T54 and T67 may run in a second session beside phase 1 or 2. Phase 3b depends only on finished work and may run beside phase 2 or 3. Every other phase waits for the one before it.

### Phase 0. Repair

Goal: the current game is visually clean before new mechanics land on it.

| Id | Task | Replaces | Depends | Status |
| --- | --- | --- | --- | --- |
| T58 | Design revision 4 and its decision batch |  |  | done |
| T57 | Visual repair: stand clearance against taxiways, continuous lead in paint, vehicles outside the aircraft footprint with shadows, apron remove and extend tools, stands that pave their own box |  |  | done fc6109e d7a327b eff1eda 09798a2 16e5468 c064f8c 7ec0edc cf7887c ccb2eb8 b55fc1a. Leftovers in `handoff/BACKLOG.md` |
| T69 | Housekeeping after T57: legacy plan files, finished specs and reports, unused functions and strings deleted |  | T57 | done |
| TIME1 | Game speed: motion at twice real time at speed 1, calendar 12 times faster than motion, turnarounds and waits rebalanced, save version 15 |  |  | done 9008a32 |

Exit, met on 2026-11-12: no parked aircraft breaks a taxiway, no vehicle is drawn through an aircraft, aprons can be cut and extended, and this file is the only plan in the repository.

### Phase 1. Stands and flight planning

Goal: stands become prefabs in four sizes, and flights are planned by the week from generated airlines and destinations.

| Id | Task | Replaces | Depends | Status |
| --- | --- | --- | --- | --- |
| T59 | Stand sizes small to extra large with nose in or pass through layout, GA, commercial and cargo toggles, single placement with rotation, lead in snapping to a centerline, live connection states, save migration (revision 4 section 2.1 to 2.4, user answers of 2026-11-17) |  | T57 | done 5bb09f6 0689ecf b7e005a. Pass through moved to T72, map icons to T47 |
| T47 | Stand markings per design revision 3, regenerated from class, access type and upgrades, with connection state icons on the stand and the box drawn on stands with no lead in (moved from T59) |  | T59 | done df63182. Taxi through markings moved to T72, MARS stays MVP 2 |
| T61 | Weekly planner and flight series with a seven day stand timeline, auto planner, rotations migrated to daily series (section 3.1, 3.2, 3.5) | T41 model, T31 | T59 | done 460015f. Built with T62 |
| T62 | Procedural destination network, generated airlines, series offers that grow with the rating, airline satisfaction (section 3.3, 3.4). Keep invented names and fleets limited to the MVP 1 types | T30, T31 | T61 | done 460015f. Cleanliness joins the rating in T63 |
| T72 | Pass through stands in all four sizes: layout picker in the stand tool, a lead out from the nose to a centerline ahead, departure forward with no push back, never a jet bridge, and the taxi through markings of `surfaces_stands.png` (lead in and out line with arrow, marshaller spot, fuel truck box, zebra walkway, bus only bay) (user, 2026-11-17, split from T59 and T47) |  | T59 | done a24faca fed30a7. Price assumed equal to remote |
| T70 | Snap markers and tooltips for every snap kind in the runway, taxiway, apron and stand tools; press and drag draws a taxiway segment (user, 2026-11-16) |  | T59 | done 3c7fd45 |
| T71 | Taxiway sections: a taxiway splits into separate records at every junction when one is built, with no seam in the pavement (user, 2026-11-16) |  | T59 | done 3875d8d |

Exit: a new seed offers its own airlines and destinations, a series dropped once appears on all its operating days, a stand shows why it cannot be booked, and old saves load with their flights intact.

### Phase 2. Ground handling

Goal: vehicles live in buildings, drive on roads the player draws, and service each aircraft through a task list.

| Id | Task | Replaces | Depends | Status |
| --- | --- | --- | --- | --- |
| T60 | Service roads and apron lanes as a graph with reservations, one connection point per stand, trailer kinematics with an off tracking test (section 4) | T24, T25 | T59 | done 0239289 da11972. The ground handling depot of T65 came with it (user). Vehicles join saves in T63 |
| T64 | Footprints, keep out zones, the collision test over every stand class and type, draw order. T57 delivers the hard footprint, this task finishes the port of `gse.py` | T26, T27 | T60 | done 1ca67d1 |
| T65 | Supporting buildings (the ground handling depot was built in T60): fuel farm with stock and road tankers, catering unit, fire station with categories, staff center, cleaning depot, maintenance workshop (section 5) | depot part of T24 | T60 | done 73174f8 315ea48. Fire grace, fuel liters per type and building upkeep from the 2026-11-18 answers |
| T63 | Turnaround task lists per type with dependencies, docking poses per service point, delays shown with their cause and whether the airport or the airline owns it (section 4) | T22, T23 | T64, T65 | done be7ab3f 3061721. No aircraft inspector yet, so the cause shows on the flights board only |
| T43 | Baggage network per `docs/BAGGAGE.md`: drop points, screening machines in a screening room, bays assigned to stands, carousels, automatic under floor links (rules A to F, reference `baggage_links.py`), ramp stubs, connections tab read only, kit sprites from `baggage_kit.png` |  | T63, T73 | done 52b5dc9 edce24e 3bf0641 0246863 e2c4b21 7c80403 70504ac 841ba11 ab77477. Road connection of bays, tractor trips from bay slots, the baggage overlay and the legacy belt migration moved to T78 |
| T66 | Stand upgrades through works (five jet bridge access types, stairs and bus bay, hydrant pit, fixed ground power) and stand assignments for gate, desk, chute and carousel (section 2.5, 2.6). The jet bridge painter was removed until bridges are built here; restore it from git history (`paintBridges` in `standPaint.ts`) | T48, T23 | T59, T43 | done fcde332 788b3f5 acc32f3 5880d8f. Jet bridges wait for T51 (owner, 2026-11-18) |
| T78 | Baggage follow up: bay truck edge connected to the service road graph with the Not connected state, tractor and cart trips between bay slots and stands, the baggage overlay and alerts of `docs/BAGGAGE.md` section 6, the legacy belt to carousel migration, a busy baggage stress scenario, ramp stub visual tests |  | T43 | done f185429 a6df777 6d0e46a 277e4d7 ea1e414 23a1b56 0fc6a69. Stress runs 20 stands, not 50 aircraft (backlog) |

Exit: a turnaround runs from depot to stand and back with no vehicle crossing an aircraft, a missing vehicle or empty fuel farm delays the flight with a visible cause, bags reach the aircraft and the carousel, and passengers board by bridge, stairs or bus.

### Phase 3. People

Goal: passengers and staff are individuals with needs, carried on the cohort substrate.

| Id | Task | Replaces | Depends | Status |
| --- | --- | --- | --- | --- |
| T54 | People walk and dwell along routes with spacing (needs a from node in the cohort store and a save migration) |  |  | done (a1cfacb, 447a52d, e99916b, 249af37, eae575b, 43ea83e, a70cf08, f04ae5f) |
| T67 | Individuals inside cohorts: traits, needs evaluated at decision points, sub cohorts, satisfaction per member rolled up to the airport rating, the stress scenario with 20 000 cohorts and 40 000 people under the 4 ms medium budget (section 6.1 to 6.3) | T17, T18 | T54 | done (481bbbf, 4e49b2e, cc9cf61, 91a82d5, b01dce2, 5044c11, 89a81fb, c3b2713, eea142f) |
| T20 | Arrival journey with immigration (passport control or automated gate in arrival mode), baggage claim and the customs channel (`docs/TERMINAL_ZONING.md` section 3) |  | T67, T43, T75 | done (1cecc8b, 3a25cf8, 738d95e, a137b13, 39fa3db, 3759a93, 8e10e55, c797be8, 868dcdb, 09034c2, 6477ba9, 8522eb1) |
| T79 | International departures through passport control in departure mode: departing international passengers queue at a passport booth or eGate set to departure mode after security, and international flights need the full international flow (owner, 2026-11-22) |  | T20 | done fb7d688 |
| T80 | Security exit throughput as a queue: security exits become service nodes with a rate, so arrivals and exiting passengers wait at a busy exit |  | T20 | done 6553d28 |
| T68 | Staff as individuals with role, shift, home building and breaks, staff sprites, automatic staffing with a coverage overlay (section 6.4) | T28, T33 | T67, T65 | done (4915887, caa76a0, 0e440f2, c4ff0cc, 3561b13, f07ecbe, 3da6df3, 4a5bb20, 5a93613, 02f16e1, 6c47c6b, d4cd9f4, 9a13ebf, e57015f, cd1cd44, d0d4df8, fcbef61) |
| T81 | Staff follow up, core three (owner, 2026-11-23): apron crews on turnarounds, cleaners based in janitor rooms with dirt per room (cleaning response grows with distance to the nearest one, T77), staffed security exits |  | T68 | done 79ea178 59f82b6 b960142 25e1037 0b0b37b. The rest moved to T83 |
| PX1 | Visible passenger flow (owner, 2026-11-26): walkers follow the floor cells around walls instead of cutting straight between walk nodes, keep a stable lane and never vanish, the group being served stands at the desk or walks through the security lane as its check runs, and queues draw single file back from the desk front, folding where blocked |  | T54 | done 1d8b288 |
| PX2 | Seats in use: a seated pose in the people atlas, passengers visiting a seat sit on it, and airside waiting groups take free seats near where they wait |  | PX1 | done a3f2f53 |
| PX3 | Gate lounge flow (sim): after security, passengers with a known gate walk to its lounge and sit; they line up at the gate desk only once boarding opens |  | PX2 | done 7c2b1b4 |
| PX4 | Queue belts: the placed Queue belts prop carries the queue of the desk it stands in front of along its serpentine, and the auto line is the fallback |  | PX1 | done 11f2271 |
| PX5 | Drawn queue lines (owner, 2026-12-01): a Queue line tool draws the line from a desk front on a 0.5 m grid with 90 degree turns (free angles on a key), belts drawn along both sides and priced per meter; one line feeds the whole bank of desks beside its head as one shared queue; a full line extends single file from its entry; a desk without a line gets a short straight stub with a loose crowd behind its end and an alert; Queue belt props migrate to lines |  | PX4 | done 4ee599e ba344a1 7de8cab fd790e2 |
| PX6 | Individual passengers in the sim (owner, 2026-12-01, hard rule 6 rewritten): every passenger is a struct of arrays slot with a position, a path state and a group id; groups walk together and queue one behind another; saves migrate cohorts into individuals; 20 000 live passengers inside the medium budget | f94ae17, fc1c72b | PX5 | done |
| PX7 | Individual movement: flow fields on a 0.5 m sub grid from the cached walking graph, keep right lanes and spacing from a spatial hash, never through walls, doors, desks, checkpoints or queue belts, one spot per person in queue lines | 9721497 | PX6 | done |
| PX8 | Individual render and stress: people drawn straight from the sim agents, the render sample retired, the people20k stress scenario retuned to 20 000 individuals | 9721497 | PX7 | done |

Exit: a passenger who gets hungry leaves the group, visits a shop and rejoins at the gate, arriving passengers collect bags and leave, staff change shifts at the staff center, and the rating reacts to all of it.

### Phase 3b. Terminal kit

Goal: the terminal looks and plays like the kit sheets: every fixture and prop drawn from `src/data/fixtures/`, fixtures in three levels, zones with real transitions, furniture with effects. Design: `docs/DESIGN_REVISION_5.md`, `docs/TERMINAL_FIXTURES.md`, `docs/TERMINAL_ZONING.md`. Draft specs in `handoff/tasks/T73-fixture-baker.md` to `T77-circulation.md`.

| Id | Task | Replaces | Depends | Status |
| --- | --- | --- | --- | --- |
| T73 | Fixture sprite baker: port `fixture_ops.py` to `src/render/sprites/fixtureSprite.ts`, lazy loaded sprite packs, tiers, shadows per rotation, airline livery, chunk cache; today's check in, kiosk, bag drop, security, passport, gate desk, seating and toilet fixtures drawn from the kit |  |  | done 2a746e8 bece34b ad1a020. Security keeps its block until T74 gives it the kit footprint |
| T74 | Fixture levels 1 to 3 for check in, security, passport control and gate desk: level per fixture in the grid and saves, in place upgrade through works, inspector upgrade button, values from the catalog | T44 fixture part | T73 | done 07cd504 cb5c28d 028ab7d. Security lane now 2 by 8 cells; old one cell lanes removed with a refund on load. Remote screener waits for T81 |
| T75 | Zoning revision: international zone, transition fixtures with direction, security exit in three levels, automated passport gate, customs channel, staff door wall type, breach validation in the walking graph, zones overlay with badges |  | T73 | done (c3ae229, 6bc0b5a, 03c5680, 9cd5af5, 49c4c36, 2074618, 337023d, c351408, 4f27e99, 8fba5f3, ee3e0f1, 03c66ea, b4fac60) |
| T76 | Props on a 0.5 m sub grid: seating, lounge, washroom, decoration, vending, screens, service, office and back of house items from the catalog, with comfort, ambience, wayfinding, charging, washroom capacity and staff room effects |  | T73 | done (193402e, 7faea2f, af395ad). Seating and toilet fixtures are props now and convert on load; vending, ads, wayfinding, charging and office effects moved to T82 |
| T77 | Circulation and back of house: escalators, stairs, elevators and travelators placed and drawn, travelators speed walking on one floor, janitor room as the cleaners' base; vertical links wait for T51 |  | T76 | done (2290e2f, cfa8b9d, 8f2fda1). Travelators in 8, 16 and 24 m pairs; escalators, stairs and elevators stay hidden until T51; janitor rooms are validated and wait for the cleaners of T81 |

Exit: the dev build shows a terminal that matches `docs/art/terminal_scene_kit.png` at 14 px per meter, an upgrade turns a level 1 desk into level 3 in place, a passenger can leave the secure zone only through a security exit, and a breach is reported and blocks walking.

### Phase 4. Tenants and events

Goal: the commercial side and the daily surprises come from generators, not fixed lists.

| Id | Task | Replaces | Depends | Status |
| --- | --- | --- | --- | --- |
| T32 | Tenants: zoned units, generated brands that apply, furnishing from templates, advertising, sales counted from individual visits, existing shop fixtures migrated (section 7.1, 7.2) |  | T67 | done b512a12 dfd1516 |
| T82 | Prop effects left from T76 (owner, 2026-11-23): vending machines as small shops with a sales share, ad income from ad totems and the LED wall, wayfinding from flight boards. Office workplaces and pantry effects moved to T83, the charging want dropped |  | T76, T32, T81 | done 8a0d007 |
| T50 | Seeded event director with the first deck of eight events, two choices each and a fallback (section 7.3) |  | T65, T68, T61 | done 213c9ff |

Exit: two seeds show different brands, shop income follows real visits, and each event of the deck can be played through both choices.

### Phase 5. Shell and release

Goal: MVP 1 is complete and proven in a long session.

| Id | Task | Replaces | Depends | Status |
| --- | --- | --- | --- | --- |
| T35 | Main menu, new game wizard, load screen, settings and pause menu per `docs/UI_DESIGN.md` |  | phase 4 | done 55c076d 5c7b654 |
| T36 | Left rail flyouts, alert center, overlay list |  | phase 4 | done 03d9bcd |
| T45 | Asset sharpness at maximum zoom: diagnose, then fix |  |  | done caa064b |
| T37 | Playwright smoke and visual tests in three engines |  | T35, T36 | done 729bd39 |
| T84 | Build tool feedback (owner, 2026-11-24): taxilane snapping, alignment guides from real edges with crossing guides, apron and taxiway pavement merge with a dashed edge, runway junction lead ins and fillets for drawn taxiways, one Apron menu, click move click rectangles, a road stub ghost at the cursor, aircraft taxiing along the painted turn curves |  | T36 | done e00dfd2 45a3b14 d226ff9 b50b0c4 e35e5a1 |
| T38 | MVP 1 acceptance: every exit criterion above holds, a 3 hour session at 4x runs without errors or budget breaches |  | all | done 765bbd5 729bd39. Automated part: full verify, 3 hour soak at 4x and three engines; the owner's 3 hour session passed (owner, 2026-12-19) |
| T85 | Terminal editing: shared undo across airfield and terminal, select, move, rotate and demolish placed fixtures and props, sprite ghosts with use areas, rotation for every fixture, readable walls, back to back bench facing |  |  | done 5a8ff4f 5a50b72 ca853f8 218c80a 1eb7d56 84c8da4 fa0dff6 |
| T86 | Fixture placement fixes (owner, 2026-11-24): the check in bag chute follows the desk rotation and sits behind it, the ghost shows the chute, the desk agent stands at the chair, clicking a desk selects it, a popup at a picked fixture or prop with Relocate, Rotate and Demolish (with a confirm), the legacy 1 cell reclaim belt leaves the build menu |  | T85 | done 136d946 f7ef682 |
| T87 | Taxi deadlock and edit snap fixes (owner, 2026-11-24): an aircraft claims every two way stretch on its route up to where it leaves two way pavement (its stand, a one way edge or its holding point), stand joins split blocks like junctions, opposing traffic holds short at the junction clear of the claimer and queues, an airfield edit keeps taxiing aircraft where they are and their claims, and a pair already nose to nose is resolved by towing one back |  | T84 | done deb3de5 |
| T88 | Transition fixtures and fixture selection (owner, 2026-11-24): clicking a fixture or prop selects only it (outline and inspector titled with its name), every transition fixture places 2 cells of its exit zone past its exit and 2 cells of its entry zone before its intake, the ghost shows the intake, the exit and those zone blocks, a reminder after placing, the zones overlay while the terminal tool is open and a pulsing exit badge until the zone past it is extended |  | T86 | done 6de43b3 dcf0be9 |
| T89 | Contact stands operate with an assigned, reachable gate desk; no facade reach and no jet bridge in MVP 1 (owner, 2026-11-24) |  | T66 | done 630ba7b |
| T90 | Fixture and prop selection on top of floors and stands on top of aprons: a click picks the topmost item, never the area under it (owner, 2026-11-24) |  | T88 | done 61e392b |
| T91 | Game pace (owner, 2026-11-24): a faster calendar made ground handling overrun its windows, so the clock stays at 12x and 1x runs 30 ticks per real second; speeds 1x 2x 4x 8x give 40, 20, 10 and 5 real minutes per day |  |  | done 41ab6c4 |
| T92 | Skip to next day: a HUD button runs the sim at a 30 s day rate until 06:00, with progress and cancel (owner, 2026-11-24) |  | T91 | done 41ab6c4 |
| T93 | Sandbox works finish instantly (owner, 2026-11-24) |  |  | done f2f5e08 |
| T94 | Fixture names per kind, never reused, renamable; hover tag and connection lines for gate desks, stands, check in desks (owner, 2026-11-24) |  | T88 | done 26e6db5 |
| T95 | Default secure airside: unzoned cells take the zone of their nearest outer wall (Secure facing an apron, Public otherwise) (owner, 2026-11-24) |  | T88 | done edf6732 |
| PX9 | Passenger pathing rebuild (owner, 2026-12-18): a 0.5 m navigation grid under the terminal cells on which every built object is an obstacle at its real shape and only the walkable section of a fixture is open (a security lane's lane, never its machines), a drawn queue line is a closed lane entered only at its open end and followed slot to slot along its polyline to the desk front, walkers keep a body radius from obstacles and never cut corners |  | PX8 | done (bfb5755, 42b781e, 6d8422d, 5db89b5, d0b3bb1, 9415b65, 9710c81, ce211a6, 238917f) |
| PX10 | Per passenger simulation (owner, 2026-12-18): cohorts are dropped, every passenger runs its own journey state, needs, route and queue place with no travel parties, optimized by shared flow fields, staggered updates and struct of arrays; hard rule 6 rewritten; cohort saves migrate into passengers |  | PX9 | done (2e92ed5, 3d709f2, ee15875) |
| T96 | Revision 6 slice 1 (owner, 2026-11-25): check in desk sizes on whole cells (1 x 1, then 2 x 1 for levels 2 and 3), level aware upgrade that needs room to the right, the Revision 6 kit import with floor layer ops, and the simpler security level 1 art; save format 45 |  | T95 | done 77b1224 |
| T97 | Revision 6 slice 2a, openings data and placement (owner, 2026-11-25): six opening assets (door and window, small, medium, large) as a new `openings` kit pack, schema fields `edgeSpan`, `nominalOpeningM`, `clearM`, `swingRadiusM`, `walkable`, appended wall types `DoorS 5`, `DoorL 6`, `WindowS 7`, `WindowM 8`, `WindowL 9` (old `Door` stays the medium door), per floor opening list with large openings spanning two edges, placement with rotation, flip and swing arcs as a no build zone, rendering in the wall layer with autotile skipping the edge, save migration; `handoff/tasks/REV6-terminal-assets.md` Steps 1.3, 4.1 to 4.5 |  | T96 | done a788e3a b5dc828 b3f9975 10b9da6. The player places only the medium door until T99 adds the size picker; walking through the new door bytes comes with T98 |
| T98 | Revision 6 slice 2b, openings in walking and zones: door edges walkable with no flow capacity (owner, 2026-12-01), windows blocked, window never a breach, a door between zones stays a breach unless it is a staff door or inside a transition fixture, large doors valid as exterior entrances, walking and breach tests; `REV6-terminal-assets.md` Steps 4.6 and 4.7 |  | T97 | done aeeb039 |
| T99 | Revision 6 slice 2c, openings UI: Doors and Windows cards in the Terminal flyout with S, M, L previews and widths, hotkeys, Flip control, ghost with swing arc and red reasons (Needs two free wall edges, swing blocked), inspector with size, clear width and swing side, strings, screenshot scenario for the six openings in a test building; `REV6-terminal-assets.md` Step 4b |  | T97 | done b7d5d4b cb3ee1a 4659a3b 27cc712 5e28a89 d26ca4d c5968d7 |
| T100 | Revision 6 prices and effects: build cost, upkeep and works time for the six openings and for the check in levels in `src/data/business.json` (marked TODO price until the owner confirms), and whether windows give daylight or ambience. Needs the owner decision batch T102 first |  | T97, T102 | done a788e3a. Owner prices of 2026-12-01 in `terminal.openingCost`, no upkeep, built at once; windows have no effect in MVP 1; the check in levels already had prices from T74 |
| T101 | Refresh the stale kit sheets for Revision 6: regenerate `docs/art/terminal_processing_kit.png`, `terminal_security_kit.png`, `terminal_scene_kit.png` and `fixture_catalog.png` so they show the new check in desks, the basic security level 1 and the six openings, and add `docs/art/rev6/sheet_rev6.png` to the lineup of acceptance sheets |  | T96 | done 6116887 c718934. The rev6 sheets go through Playwright when rsvg-convert is missing; the scene shows 4 level 2 and 2 level 3 desks at the new pitch |
| T102 | Revision 6 owner decisions batch for `handoff/QUESTIONS.md`: security level 1 officers (3 or 4), check in level 2 and 3 service times (105 s and 95 s proposed), refund of the price difference when a desk drops to level 1 on load, door flow rate per meter of clear width, and the open `small` stress scenario regression (run `npm run stress` on a normal machine, then decide on the baseline, never update it without approval) |  | T96 | done 98b990b. Answers in `handoff/QUESTIONS.md` 2026-12-01 |
| T103 | Build tool fixes (owner, 2026-12-02): the GA block ghost checks every stand like the sim and snaps to taxiway lead ins, stand rows and apron edges; the area bulldoze box follows the heading of what it starts on or the camera; tower, depot and supporting buildings align to nearby pavement and terminals and turn freely |  |  | done 66ebf36 1ae9e19 bda52d7 1a27eba 5747634 |
| T104 | Service road fixes (owner, 2026-12-03): one 8 m two lane width for drawn roads and the stand strip with a save migration, small rounded bends that the markings follow, junction pavement and mouths, give way lines, lane arrows, zebras at building doors, and the taxiway style snapping (segments, vertices, guides, angle steps, grid) in the road tool; vehicle sprites centered on their shadow |  |  | done c6c8fd1 38f21f1 c436f8a 28d2268 56dc45a. The 8 m width is common airside practice, not checked against a standard |
| BUG1 | Backlog sweep (owner, 2026-12-08): fix every `handoff/BACKLOG.md` entry that needs no unbuilt feature, small and medium sizes; TIME1 and T91 only after a failing reproduction |  |  | done 1122d0b d9cbb92 0260a7d 611cc22 8041f0a 4ea0a79 2aeecee 7cdffeb aa738f7 ad2d9aa 7dbdef6 5e4d21c 390e504 e1dda51 c620489 de45bec 602872a. Still logged: T73 full kit shot (not started), TIME1 and T91 (a) not reproduced, the T91 exit gridlock under an extreme edit burst, R6-12 cold build, T78 stands past 40, and the night tint |
| BUG2 | Backlog sweep 2 (owner, 2026-12-20): fix T91, T78, PX10, R6-12, T75, T73, T35 and T92 from `handoff/BACKLOG.md`; feature gaps stay logged; TIME1 and T81 leave the backlog |  |  | done e8ce8f3 36eafa8 94f91eb 0a5efe9 2372bc9 6153d2a 147a24f 9690531. Also keeps runway reservations across airfield edits; T35 and T92 narrowed, not closed (see `handoff/BACKLOG.md`) |

Exit: T38 passes.

### Phase 6. Blue Hangar UI (UI revision 6)

Goal: every UI surface follows `docs/DESIGN_REVISION_6_UI.md`. Decisions in `handoff/QUESTIONS.md` under 2026-11-25.

| Id | Task | Replaces | Depends | Status |
| --- | --- | --- | --- | --- |
| R6-01 | Tokens: light default, every UI color from a token, dark mapping (system fonts, owner 2026-11-25) |  |  | done 2a15a1e |
| R6-02 | Kit primitives in `src/ui/kit/` with a `?kit` test page |  | R6-01 | done 2f60ca8 |
| R6-03 | Layout zones and the layout test |  | R6-02 | done 633293b |
| R6-04 | Top bar and its popovers |  | R6-03 | done 633293b |
| R6-05 | Rail regroup |  | R6-03 | done 633293b |
| R6-06 | Build flyout with variant tiles and tray |  | R6-05 | done 633293b |
| R6-07 | Right panel modes: area bulldoze (the select, build and edit modes moved to R6-07b) |  | R6-06 | done 8eeb4cd |
| R6-07b | Right panel select, build and edit modes: build options leave the context bar for the right panel, plus the UI scale setting |  | R6-07 | done ce7d8b4 d0d922b 6fd22cb 6ac96eb f3d34e4 b93258e 3d8829c 1f73ec9 |
| R6-08 | Task bar and minimap states |  | R6-03 | done 633293b |
| DEM1 | Demolish confirm modal for every demolish act |  | R6-02 | done 8eeb4cd |
| DEM2 | Line demolish: a Demolish button per laid object that cuts the stroked section (runway trims ends only), pro rata refund, alerts for items that lose access |  | DEM1 | done 8eeb4cd |
| DEM3 | Bulldoze tool with Selection and Area modes, type checklist with counts |  | DEM1, R6-07 | done 8eeb4cd |
| R6-09 | Main menu |  | R6-02 | done 85f8441 18738de d5d269e 64cafb9 |
| R6-10 | New career wizard |  | R6-09 | done 2a085e7 ea9d4a6 a25abcb |
| R6-11 | Pause menu |  | R6-02 | done a02a353 3d8c41f acd0bce |
| R6-12 | Map placeholder palette: selection, ghost and area bulldoze feedback in theme colors, runway and taxiway edge lights, stand ids on every stand (the rest moved to R6-12b) |  |  | done eda78ea 5fe5928 3d181da 9a84f4d 202b3ea ccb3594 10b11b1 |
| R6-12b | Map placeholder details left from section 6: terminal roof band with skylights below a zoom threshold (people stay true scale, owner 2026-12-02; trees and cars dropped, the curb canopy waits for curbside in MVP 2, owner 2026-12-07) |  | R6-12 | done dadc614 |
| R6-13 | Screenshot scenarios per render |  | all R6 | done 20d7f9d |
| PL1 | Stand lead in on a taxiway bend: the fork arcs and centerline follow the real taxiway instead of a straight tangent at the hit point (owner 2026-11-26) |  |  | done dc7951e ae6911d e66902a 0f13a77 |
| PL2 | Stand snap on an apron: apron edge, construction grid and the next stand (owner 2026-11-26) |  | T42 | done ddf514b 7920ce0 |
| PL3 | Edge grids: taxiways, runways, aprons and terminals show a snap grid strip on each side once the cursor is within 60 m; the apron rectangle snaps to them (owner 2026-11-26) |  | T42 | done 5e9c13c bddc9e1 |

## 5. MVP 2 phases

Planned on 2026-12-19 after MVP 1 closed (owner: "sweep the backlog and MVP 2"). MVP 2 ends with the acceptance task T120. The order runs from the work the docs already design to the work that still waits for the owner's design. A task marked **needs design** gets its rules from a `grill-me` batch with the owner before any code; nothing in it is invented. Small leftovers from `handoff/BACKLOG.md` are swept outside this plan.

| Phase | Theme | Tasks | Status |
| --- | --- | --- | --- |
| 7 | Fleet and stand access | T105, T121, T106, T107, T108 | doing |
| 8 | Multi floor terminals | T51, T109, T110, T46 | todo |
| 9 | Landside | T111, T112, T113, T114, T115 | todo |
| 10 | Hangars and cargo | T52, T53, T116 | todo |
| 11 | Operations depth | T83, T117, T118, T119, T44 | todo |
| 12 | MVP 2 acceptance | T120 | todo |

Phases 7, 9 and 10 depend only on MVP 1 and may run beside each other. Phase 8 waits for T106, phase 11 for nothing but its owner decisions, and phase 12 for all of them.

### Phase 7. Fleet and stand access

Goal: all 42 Phase 1 aircraft fly, and contact stands board through jet bridges.

| Id | Task | Replaces | Depends | Status |
| --- | --- | --- | --- | --- |
| T105 | The remaining 32 Phase 1 aircraft (`docs/AIRCRAFT_DATABASE.md` sections 1, 5 and 6): data check against the definition of ready with sources, sprite variants on the shared bases, calibration and the apron collision check for every type, stand fit, the release filter lifted, airline fleets and families using them, the save recording active phases. Freighters stay out of passenger fleets until T53 |  | MVP 1 | done (e321806, 3ac9906) |
| T121 | Taxi faults found by the full fleet (T105): arrivals stacking on a runway exit whose connector holds a departure, and the in trail gap of an aircraft merging onto an edge behind a leader that joined it from another branch |  | T105 slice 1 | done (9cbad3d, b49a228, 3ac9906) |
| T106 | Stand access types and the jet bridge upgrade (`docs/DESIGN_REVISION_3.md` section 4): the five access types and three boarding modes as stand upgrades through works, bridge art and markings regenerated, ground floor only. Needs the open values of section 4.4 |  | T89 | todo |
| T107 | MARS stands (`docs/DESIGN_REVISION_3.md` section 3): one widebody or two narrowbodies on lines 21, 21L and 21R, matching the sheet, with booking and the collision check |  | T106 | todo |
| T108 | Stand upgrades left: preconditioned air and docking guidance through works, with their turnaround effect. **Needs design** for the effects and prices |  | T106 | todo |

Exit: every Phase 1 type passes calibration and lands, turns and departs at a fitting stand; a contact stand boards through a bridge after its works; a MARS stand takes one widebody or two narrowbodies.

### Phase 8. Multi floor terminals

Goal: terminals rise above the ground floor, and baggage runs on its own levels.

| Id | Task | Replaces | Depends | Status |
| --- | --- | --- | --- | --- |
| T51 | Multi floor terminal designer on the T49 floor index: floor count, a floor selector, how other floors are drawn, stairs, escalators and elevators (already drawn, `docs/DESIGN_REVISION_5.md` item 8) as working vertical links with capacities, which rooms and fixtures go on which floor. **Needs design**, open questions in `handoff/tasks/mvp2/T51-multi-floor.md` |  | T106 | todo |
| T109 | Upper floor access: jet bridges reaching a departure or arrival floor, landside entrances on upper floors, split departure and arrival levels |  | T51 | todo |
| T110 | Baggage MVP 2 links (`docs/BAGGAGE.md` section 2): editable connection menus on every node, under floor lines drawn when a node is selected, belt cost and upkeep per meter, link capacity |  |  | todo |
| T46 | Baggage levels, transfers and bridges: a level layer, a floor selector for baggage, level transfer devices as the only link between levels, bridges over and under runs and service roads. Spec in `handoff/tasks/mvp2/T46-baggage-levels.md` |  | T51, T110 | todo |

Exit: a two floor terminal with departures upstairs boards through a bridge, people change floors on stairs, escalators and elevators, and bags cross levels only through a transfer.

### Phase 9. Landside

Goal: passengers reach the terminal by road, parking and public transport (`docs/GAME_DESIGN.md` section 11).

| Id | Task | Replaces | Depends | Status |
| --- | --- | --- | --- | --- |
| T111 | Landside roads: access road and ring road tools joined to the city edge, junctions, cars and taxis driving them. **Needs design** for widths, costs and traffic volume |  | MVP 1 | todo |
| T112 | Curbside as a service node: drop off and pick up bays, queues that spill onto the road when space runs short, the curb canopy deferred from R6-12b |  | T111 | todo |
| T113 | Parking: short stay, long stay, valet and premium lots with price, capacity and walk time, and the mode share by city traits and what is built |  | T112 | todo |
| T114 | Public transport and rental: bus and rail stations with a corridor and operator contracts, a car rental tenant |  | T113 | todo |
| T115 | Multiple terminals and progression stages. **Needs design** for the stages and how terminals share airside |  | T112 | todo |

Exit: a passenger arrives by car, parks or is dropped at the curb, and walks in; a full curb backs up the road; bus and rail carry their share.

### Phase 10. Hangars and cargo

Goal: the airfield hosts hangars and cargo flights.

| Id | Task | Replaces | Depends | Status |
| --- | --- | --- | --- | --- |
| T52 | Hangars: role, sizes and fitting codes, taxi network link, cost and income, look. **Needs design**, open questions in `handoff/tasks/mvp2/T52-hangars.md` |  | MVP 1 | todo |
| T53 | Cargo: cargo stands as variants of the four sizes, a cargo building, cargo airlines and demand, the handling chain, fees, and the four freighters of T105 in their fleets. **Needs design**, open questions in `handoff/tasks/mvp2/T53-cargo.md` |  | T105 | todo |
| T116 | De-icing pad on the airfield with its seasonal demand. **Needs design** |  | MVP 1 | todo |

Exit: an aircraft rolls into a hangar and out again, a freighter turns around at a cargo stand and its freight earns, and a de-icing pad serves departures in cold weather.

### Phase 11. Operations depth

Goal: the deeper systems parked from MVP 1. Each task **needs design** for its numbers.

| Id | Task | Replaces | Depends | Status |
| --- | --- | --- | --- | --- |
| T83 | Staff follow up: staff screening queues on staff routes, morale, fatigue beyond the break, sick leave, training, the yearly wage index, office workplaces and pantry effects (owner, 2026-11-23) |  | MVP 1 | todo |
| T117 | Finance depth: loans beyond one term loan, a credit rating, fuel forward contracts and full reports |  | MVP 1 | todo |
| T118 | ATC options with controllers on shift (`docs/GAME_DESIGN.md` section 10) and the full event deck |  | MVP 1 | todo |
| T119 | International scope airlines and duty free as a tenant category |  | MVP 1 | todo |
| T44 | Architecture variants of the terminal |  | T51 | todo |

Exit: staff morale and training change service, a second loan and a fuel contract show in the reports, controllers on shift set the tower capacity, and an international scope airline flies with duty free open.

### Phase 12. MVP 2 acceptance

| Id | Task | Replaces | Depends | Status |
| --- | --- | --- | --- | --- |
| T120 | MVP 2 acceptance: every exit criterion above holds, and a 3 hour session at 4x on a large airport runs without errors or budget breaches |  | all | todo |

### Later than MVP 2

Dropped until asked for again:

* Grading tool with cut and fill (T03), photo calibration overlays (T07), the runway marking remainder (T02). Design revision 3 replaces their look and proportion targets.
* Seasonal slot requests and the rotation model (old T31 and T41), replaced by flight series.
* Milestone review tasks (T04, T10, T19, T29, T34), replaced by the phase exit criteria.

Release 1.0 and content updates, unchanged in intent: full tutorial, third terrain preset, accessibility, offline play with a service worker, visual regression suite, large scenario under budget, then aircraft phases 2 to 5, night lighting, seasons and scenarios on fixed seeds.

## 6. Finished tasks

Kept as a short record. Details are in the commit history and in `docs/ARCHITECTURE.md` section 12.

| Ids | Content |
| --- | --- |
| M0, M1 | Scaffold, site, land and camera |
| T01, T39 | Turn pad tool, pads beyond the threshold |
| T42 | Construction grid and snapping |
| T05, T06 | Aircraft sprite port, liveries and tiers |
| T08, T09 | Network conflict sets, junction priority |
| T40 | ATC tower with levels and movement budget |
| T41 | Flight offers and the stand timeline (the timeline is reused by T61) |
| T49, T11 | Floor index, kiosk, bag drop, passport booth and gate desk |
| T12, T13, T14 | Walking graph, service nodes and queues, cohorts and the departure journey |
| T15, T16 | People atlas rendering, terminal overlays |
| T55 | General aviation traffic |
| T58 | Design revision 4 |
| T57 | Visual repair: stand clearance, apron tools, vehicle docking paths and shadows |
| T69 | Repository cleanup after the revamp |
