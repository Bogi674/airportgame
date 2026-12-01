# UI_DESIGN.md

Menus, HUD, panels and interaction. Goal: modern, calm and uncluttered, but every function within two clicks. The map is the main screen. The interface appears when needed and gets out of the way.

## 1. Principles

1. **Map first.** At most three persistent UI zones: top bar, left rail, minimap. Everything else is contextual.
2. **Progressive disclosure.** Summary first, detail on demand. Panels open with key numbers and expand into charts and settings.
3. **One place for each thing.** Build tools live in the left rail, object details in the right inspector, management in side sheets, messages in the alert center.
4. **Explain, do not just block.** Every validation message says what is wrong, why and how to fix it, next to the cursor.
5. **Keyboard friendly.** Every action has a shortcut. Escape always closes or cancels the top layer.
6. **Quiet by default.** Few colors, generous spacing, no permanent pop ups, no blinking. Color is reserved for meaning.

## 2. Technology

* DOM UI over the canvas, built with Preact and plain CSS modules with CSS variables. No CSS framework.
* UI state in Zustand. UI reads sim data only through snapshot selectors, refreshed at 4 Hz, never per frame.
* Icons: one inline SVG sprite in `src/ui/icons.svg`, 20 px grid, 1.5 px stroke, rounded caps. Draw them in house or copy from an ISC or MIT licensed set and keep the license file.
* Font: Inter, self hosted WOFF2, with tabular numbers for money, time and counts.
* Desktop only. Minimum 1280 by 720. UI scale from 80 to 150 percent for 4K screens.

## 3. Design tokens

Defined once in `src/ui/theme.css`. Dark theme is the default. A light theme uses the same names.

| Token | Dark | Light | Use |
| --- | --- | --- | --- |
| `--bg-app` | #12161c | #eef1f5 | Behind panels |
| `--surface-1` | #1b2129 | #ffffff | Panels, bars |
| `--surface-2` | #232b35 | #f4f6f9 | Cards, inputs |
| `--surface-3` | #2c3642 | #e9edf2 | Hover, selected |
| `--border` | #2f3a47 | #d7dde5 | Hairlines |
| `--text-1` | #e9eef4 | #16202b | Main text |
| `--text-2` | #a9b4c1 | #4a5868 | Secondary text |
| `--text-3` | #7a8796 | #7a8796 | Hints, disabled |
| `--accent` | #3d8bfd | #1f6fe0 | Primary actions, selection |
| `--success` | #3fbf7f | #1f9a5c | Good states |
| `--warning` | #f2b233 | #c98600 | Warnings |
| `--danger` | #ef5a5a | #d23b3b | Errors, losses |
| `--info` | #4fc3d9 | #1690a8 | Neutral info |

* Panels use `--surface-1` at 92 percent opacity with a 12 px backdrop blur, so the map stays visible behind them.
* Typography: 12, 13, 14, 16, 20, 28 px. Weights 400, 500, 600. Line height 1.4.
* Spacing on a 4 px grid: 4, 8, 12, 16, 24, 32.
* Radii: 6 px for controls, 10 px for panels, 999 px for pills.
* Shadow: one soft shadow for floating panels only.
* Motion: 120 ms for hovers, 180 ms for panel slides, ease out. Reduced motion setting turns slides into fades.
* A color blind safe mode swaps success, warning and danger for blue, orange and magenta and adds icons to every state.

## 4. Screens outside the game

### Boot and loading

A centered logo, a thin progress bar and one line of status ("Loading aircraft data", "Generating site"). The generated site fades in behind it when ready.

### Main menu

A slowly moving camera over a demo airport in the background, dimmed. On the left a narrow column:

* Continue (latest save, with its thumbnail and date)
* New career
* Sandbox
* Load
* Settings
* Credits

Version number and a small "What's new" link at the bottom. Nothing else on screen.

### New game, three steps in one panel

MVP 1 (owner, 2026-11-23) builds the Site and Airport steps; the Rules step waits for MVP 2. New career and Sandbox both open this panel. Load cards always show Load, Rename, Duplicate and Delete, so they work without hover. Settings in MVP 1: Display (quality, theme), Gameplay (autosave), Accessibility (reduced motion).

1. **Site**: seed field with a shuffle button, terrain preset cards, and a live mini map showing terrain, owned land, the wind rose and the ideal runway heading. Share code such as `TIDE-4471`.
2. **Rules**: difficulty cards (Relaxed, Standard, Demanding) and optional rules as toggles (night curfew, strict wind, realistic construction time).
3. **Airport**: airport name, generated IATA and ICAO style codes (editable), brand color.

A Back and a Start button at the bottom. Start is always enabled with sensible defaults.

### Load game

A grid of save cards: thumbnail, airport name, game date, passengers per year, real date saved. Hover shows Load, Duplicate, Delete. Autosaves are grouped under each career.

### Settings

Tabs: Display (quality preset, UI scale, theme, frame limit), Gameplay (autosave interval, edge scrolling, units metric or imperial), Controls (rebindable shortcuts), Accessibility (color blind mode, reduced motion, text size), Language. Changes apply immediately with a Reset to defaults link.

### Pause menu

Esc in game opens a centered small panel: Resume, Save, Load, Settings, Exit to menu. The sim pauses behind it.

## 5. In game layout

```
+--------------------------------------------------------------------------------+
| [Airport name  ****]        [pause 1x 2x 4x 8x]  12 Mar Y3  14:20   [$ 12.4M ^] [bell] [menu] |
+--+-----------------------------------------------------------------+-----------+
|  |                                                                 |           |
|R |                                                                 | Inspector |
|a |                         MAP                                     | (when an  |
|i |                                                                 |  object   |
|l |                                                                 |  is       |
|  |                                                                 |  selected)|
|  |                                                                 |           |
|  |                   [overlay legend chip]           [minimap]     |           |
+--+-----------[ context bar, only while a tool is active ]---------+-----------+
```

### Top bar (44 px)

* Left: airport name, star rating (0.5 steps) with a tooltip showing the rating breakdown.
* Center: speed controls (pause, 1x, 2x, 4x, 8x), game date and time.
* Right: cash with a small trend arrow (click opens Finance), alert bell with a count, menu button.

### Left rail (56 px)

Icon buttons with labels on hover:

1. Airfield (runway, taxiway, rapid exit, holding point, apron, stand, stand row, prefabs)
2. Terminal (shell, walls, doors, rooms, fixtures, shop units)
3. Landside (roads, curbside, parking, stations)
4. Buildings (tower, fire station, fuel farm, hangar, GSE depot). Until this category exists, the ATC tower card sits in Flight operations under Air traffic control, and a selected tower shows level, budget, runway cap, queue, Upgrade and Demolish in the object panel
5. Overlays
6. Operations (flights board, ground handling, ATC options, taxi flows)
7. Airlines
8. Finance
9. Staff
10. Tenants

Build categories open a flyout palette next to the rail: a grid of tool cards with an icon, name and cost. Management categories open a side sheet. MVP 1 (T36): the flyout is 296 px wide with two card columns and wrapping tabs, it hides while a side sheet is open, and the context bar and overlay legend centre in the free band between it and the minimap.

### Context bar

Appears at the bottom center only while a build tool is active:

* Tool options as segmented controls and steppers, for example runway code letter, approach type, surface, strength tier, width.
* Live readouts: length, heading, wind band chip (Optimal, Acceptable, Poor), cost, build time.
* Validation summary: green check or a count of issues. Clicking it lists them.
* Confirm (Enter) and Cancel (Esc).

### Inspector drawer (right, 380 px)

Opens when an object is selected and slides closed with Esc.

* Header: name, type icon, status chip, close button.
* Tabs, at most four: Overview, Settings, Stats, History, depending on object.
* Overview shows three to five key numbers with sparklines and the main action buttons.
* Examples: a stand shows assigned types, current aircraft, turnaround progress and surface condition. A shop shows tenant, sales per m2, health and lease. An aircraft shows flight, airline, state, route on the map and delay reason.

### Side sheets

Airlines, Finance, Staff, Tenants and the Flights board open as sheets from the left covering about half the screen, so the map stays visible. They have their own tabs and tables. Tables are virtualized, sortable and filterable, and rows can be pinned to the map.

The Staff sheet, opened from the admin tab of the staff category, has one row per role (check in and gate agents, security officers, border officers) with hired, on duty, away, needed on duty, the cap and the wage per day, and a total line with the hired count and the daily wages. The cap is Auto (no cap, the stations decide) or a number set with minus and plus; the first press from Auto starts the number at the hired count. Rows are fixed, there is no manual roster.

The flight offers sheet lists each signed airline's rotations for the day, read only, with a stand choice per row and a movements per hour bar against the tower budget. In the stand timeline a flight block is dragged onto a stand row, and that row shows green when the block fits and red when it does not, so the preview matches what the sim accepts. The unassigned lane above the stand rows takes a block dropped on it and returns that flight to automatic.

### Minimap

Bottom right, 200 by 200 px, collapsible. Shows owned land, pavement, buildings and the camera frame. Click to move. Buttons beside it: compass (click to face north), align view to runway, zoom to fit.

### Overlays

Key O, or the overlay button in the top bar, opens a compact list anchored under that button. Rows: Off, passenger density, queues and wait, staffing coverage, walking distance to gates, zones. Staffing coverage tints each station cell by the percent short of the officers it needs, on a fixed 0 to 100 scale. The zones overlay tints every cell with its effective zone colour, draws a badge with a flow arrow on each transition fixture and marks each breach edge; it turns on by itself while the terminal tool is in its zone or door sub tool, and its legend shows the zone names instead of a ramp. Picking a row sets the one overlay shown and closes the list. Escape closes the list. The active overlay shows a legend chip at the bottom centre of the map, 16 px above the bottom edge, or 8 px above the build menu or context bar when either is open, with the overlay name, a 16 step ramp bar in the ok, warn and bad tokens, the scale from 0 to the current maximum with its unit (people per cell, s, m, % short) and a close button. The scale is the current maximum over all terminals, so it changes with the data. Overlay data refreshes once per game minute while an overlay is picked. Overlays not yet built: wind coverage, runway strip and obstacle surfaces, wingtip envelopes, taxi routes and flows, congestion, vehicle activity, pavement condition, land parcels and prices, rent per m2, tenant sales, baggage load, fire response time.

### Alerts and toasts

* Toasts at the top right for events, 4 seconds, at most 3 visible, stacked. Each has a jump to location button.
* The alert center (bell) groups alerts by severity: Critical, Warning, Info. Similar alerts merge with a count. Each alert has a jump button and a mute rule ("mute this type for 7 days"). MVP 1 (owner, 2026-11-24) builds the groups, counts, unread badge, time and jump; mute rules and the critical banner wait for MVP 2.
* Critical alerts (a closed runway, a fire category shortfall) also pin a slim banner under the top bar until resolved.

## 6. Building interactions

* **Construction grid** (all placement tools except select and demolish): when the ghost hovers near a runway or taxiway, a cyan grid appears over the pavement, 2 m lines with brighter 10 m lines, culled to the viewport, drawn under the ghost and carrying no text. The context bar shows the Grid and Free buttons and the name of the offered grid. The grid thins out when zoomed far out, so no line is closer than 2 px.
* **Runway**: click start, move, click end. The wind ring and runway numbers follow the cursor. Context bar shows length, heading, band and cost.
* **Taxiway** (`docs/DESIGN_REVISION_2.md` section 2.2): click to add nodes, double click or Enter to finish. While the tool is open every node shows as a small white circle, junctions with their label. The snap target shows in snapping cyan: a ring with a dot on a node, a square on an open end, a diamond on a segment, with a tooltip ("Snap to J1", "Continue taxiway", "Split segment") in a dark box with a cyan border. The new arm previews in cyan at 30 percent. The length readout moves clear of the snap ring.
* **Taxiway inspector**: a surface bar (Grass, Dirt, Gravel, Asphalt, Concrete) with the current and selected surface, the upgrade cost or downgrade refund and the works days, and Apply. Codes above C disable the unpaved surfaces. A taxiway under works shows the days left.
* **Rapid exit**: hover the runway, the tool shows the suggested position with a marker. Click to place, scroll to change the angle preset.
* **Turn pad**: hover within 150 m of a runway end, the preview shows the pad and its yellow turn curve on the side of the cursor, with the cost and the works days. The preview turns red when the land is not owned, the money is missing or that end already has a pad there. Click to place. The runway inspector lists the pad at each end and has a Remove button per pad.
* **Stand and stand row**: click to place a row. The context bar sets contact or remote, the size (small, medium, large, extra large) and the count; spacing is the size's width. The preview shows the real fork and markings. The stand inspector shows the size, the types the stand refuses with the reason, and the push back side (left, right or away from the route).
* **Holding point**: in the select tool the cursor turns into a grab hand over a holding point. Dragging slides it along its taxiway with a live distance readout; it stops at the runway's default distance and at 250 m beyond it. Undo puts it back.
* **Apron** (`docs/DESIGN_REVISION_2.md` section 4): two modes, free polygon and rectangle, switched with A or the two buttons in the context bar. Edge lengths and the area show live as small tags; Ctrl cuts instead of building. The apron inspector shows its name and area.
* **Terminal interior**: drag rectangles for walls and rooms on the grid. Fixtures follow the cursor. R rotates 90 degrees.
* **Zones and transitions** (`docs/TERMINAL_ZONING.md`): the zone sub tool paints Public, Secure, Commercial, Staff and International as a rectangle or with a brush that paints every cell along the drag. The door sub tool picks a plain door or a staff door. The Transitions tab holds the security exit, eGate, customs and the staff door. The context bar offers the exit level, the passport and eGate mode (departure or arrival) and the security lane use (passengers or staff). A transition ghost that would face the wrong way shows a warning by the cursor.
* **Furnishing** (T76, `docs/TERMINAL_FIXTURES.md` section 6): a Furnishing category in the tool rail with a tab per prop category (seating, lounge, washroom, decoration, vending, screens and signs, service, office, back of house). Each card shows the kit sprite and the price; the last card of every tab removes items. The prop ghost is the footprint on the 0.5 m grid with a diamond on the side people use and the name and price by the cursor; it turns red with the reason (needs a wall, needs a desk, overlap, across a wall, blocks a door). Click places, R turns it 90 degrees, and the context bar shows the item, its price and a Rotate button. Remove highlights the item under the cursor in amber and refunds its full price on click.
* **Queue line** (PX5): a Queue line card in the check in and security tab. The first click must land within 1 m of a desk, lane or booth front and puts the head on that front; each next click adds a corner on the 0.5 m grid in line with the last one, or at any angle while Alt is held. Enter or a double click builds the line, Backspace takes back a corner, Escape drops it. The ghost shows the lane between the belts, a diamond on the head, the length and the price; a red ghost names what blocks it (no desk front, floor, a fixture, a wall, or a row of desks that already has a line). One line serves the whole row of desks beside its head. The remove card, a bulldoze click and the bulldoze area (with the stations) remove lines with a full refund.
* **Tenant units** (T32): the Shops tab of the terminal menu has a card per category (convenience, quick food, cafe, bar, books and gifts, pharmacy) and a Tenants card. A category card picks the unit tool: drag a rectangle of floor, the ghost shows the category and the area and turns red with the reason (size limits of the category, floor, zone, a fixture or item in the way, another unit). The context bar shows the category picker and its size range. The Tenants sheet lists every unit with its tenant, yesterday's sales and the pending applications with Accept and Decline, a Remove button per unit, and one advertising campaign button per category that has a vacant unit.
* **Fixture inspector**: selecting a fixture in a terminal shows its name, the level of a security exit and a two way switch for the mode of passport control, eGates and security lanes. The readiness list names zone breaches, transitions facing the wrong way, secure floor with no way out and staff bypasses.
* **Validation**: errors show as a red outline on the offending object plus a short label by the cursor ("Too close to runway 09/27, max code C here"). Hovering the label shows the full rule.
* **Costs** show before confirming, with build time and monthly upkeep.
* **Undo and redo** for every build action.

## 7. Controls

| Input | Action |
| --- | --- |
| Left click | Select, place |
| Right click or Esc | Cancel tool, close top panel |
| Middle drag or right drag | Pan |
| Wheel | Zoom to cursor |
| WASD or arrows | Pan |
| Q and E | Rotate placement or view |
| R | Rotate 90 degrees |
| R (terminal fixture, two cell fixture chosen) | Turn the fixture 90 degrees, the ghost follows |
| R (furnishing item chosen) | Turn the item 90 degrees, the ghost follows |
| Shift (hold) | Snap to 15 degree steps |
| Alt (hold) | Free placement, no snapping, including the construction grid |
| A | Apron tool: switch free polygon and rectangle |
| Alt (hold, queue line tool) | Any angle for the next corner, still on the 0.5 m grid |
| Enter, Backspace (queue line tool) | Build the line, take back the last corner |
| Ctrl (hold) | Apron tool: cut a piece out |
| Space | Pause and resume |
| 1 to 4 | Game speed |
| O | Overlay list: one terminal overlay at a time, plus the traffic reservations, walking graph and land parcel layers that toggle on their own; Escape closes it |
| P | Land parcels (land mode) |
| Bell button | Alert center: alerts by severity with merged repeats, the time and a Show button that moves the camera to the stand |
| Rail button | Opens its build flyout beside the rail; the same button closes it |
| B | Last build category |
| F | Find object or flight |
| N | Align view to runway, press again for north up |
| Ctrl Z, Ctrl Y | Undo, redo |
| Ctrl S | Quick save |
| Delete | Demolish selected (with confirm) |

All shortcuts are rebindable.

## 8. Accessibility

* Text contrast at least 4.5 to 1. Focus rings on every control.
* Color blind mode and icons on all state chips.
* UI scale and text size settings.
* Reduced motion.
* Every panel reachable by keyboard. Tooltips appear on focus as well as hover.

## 9. Tutorial and hints

* First career offers a guided tutorial with coach marks on real UI elements, one tool at a time. Skippable at any step.
* Empty states teach: an empty Airlines sheet says what airlines need to sign and links to the tool that fixes it.
* Contextual hints appear once per topic and can be turned off.

## 10. UI performance rules

* UI never re-renders on every frame. Selectors read the latest snapshot at 4 Hz and compare by value.
* Lists over 50 rows are virtualized.
* Charts are drawn on small canvases, not SVG with thousands of nodes.
* The map canvas owns pointer events. DOM panels stop propagation only inside their bounds.
* DOM node budget: under 1 500 nodes with all panels closed, under 4 000 with a side sheet open.
