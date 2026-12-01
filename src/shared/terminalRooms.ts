import { FIXTURE_KEYS, WALL, ZONE, type TerminalGrid } from './business';
import { DOOR_WALL } from './openings';
import { seatCells } from './props';
import { AUD, effectiveZones, stepAud, zoneAccess, zoneIssues } from './terminalZones';
import { eachLanePartner, hasTravelator, travelatorLanes } from './travelator';

const CHECK_IN = FIXTURE_KEYS.indexOf('checkIn') + 1;
const KIOSK = FIXTURE_KEYS.indexOf('kiosk') + 1;
const SECURITY = FIXTURE_KEYS.indexOf('security') + 1;
const SECURITY_EXIT = FIXTURE_KEYS.indexOf('securityExit') + 1;
const SEATING = FIXTURE_KEYS.indexOf('seating') + 1;
const GATE_DESK = FIXTURE_KEYS.indexOf('gateDesk') + 1;
/** fixtureRot of the tail cell of a two cell fixture is 5 to 8. Only anchors (0 to 4) decide reach. */
const TAIL_ROT = 5;

/** Walls and glass block people, doors and open edges let them through. */
const passable = (type: number): boolean => type === WALL.None || DOOR_WALL[type] === 1;

/**
 * True when a person can step from array cell (x, y) to its neighbour in direction d (0 left, 1 right,
 * 2 up, 3 down). Works in array coordinates of the building's grid.
 */
export function canStep(g: TerminalGrid, x: number, y: number, d: number): boolean {
  const W = g.w;
  if (d === 0) return x > 0 && passable(g.vWall[y * (W + 1) + x]) && g.floor[y * W + x - 1] > 0;
  if (d === 1) return x < W - 1 && passable(g.vWall[y * (W + 1) + x + 1]) && g.floor[y * W + x + 1] > 0;
  if (d === 2) return y > 0 && passable(g.hWall[y * W + x]) && g.floor[(y - 1) * W + x] > 0;
  return y < g.h - 1 && passable(g.hWall[(y + 1) * W + x]) && g.floor[(y + 1) * W + x] > 0;
}

const DX = [-1, 1, 0, 0];
const DY = [0, 0, -1, 1];

/**
 * True when a room can step from array cell (x, y) to its neighbour in direction d, the same directions
 * as canStep. Both cells need floor and the edge between them must be open, so a door splits rooms.
 */
function roomStep(g: TerminalGrid, x: number, y: number, d: number): boolean {
  const W = g.w;
  if (d === 0) return x > 0 && g.vWall[y * (W + 1) + x] === WALL.None && g.floor[y * W + x - 1] > 0;
  if (d === 1) return x < W - 1 && g.vWall[y * (W + 1) + x + 1] === WALL.None && g.floor[y * W + x + 1] > 0;
  if (d === 2) return y > 0 && g.hWall[y * W + x] === WALL.None && g.floor[(y - 1) * W + x] > 0;
  return y < g.h - 1 && g.hWall[(y + 1) * W + x] === WALL.None && g.floor[(y + 1) * W + x] > 0;
}

/**
 * Labels each array cell with the id of its room, or -1 for a cell without floor. Rooms are found by a
 * flood fill that passes only through open edges, so walls, glass and doors all separate rooms. Ids count
 * up from 0 in the order each room's first cell appears in index order.
 */
export function labelRooms(g: TerminalGrid): Int32Array {
  const W = g.w;
  const n = g.w * g.h;
  const label = new Int32Array(n).fill(-1);
  const queue = new Int32Array(n);
  let rooms = 0;
  for (let start = 0; start < n; start++) {
    if (g.floor[start] <= 0 || label[start] !== -1) continue;
    label[start] = rooms;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    while (head < tail) {
      const i = queue[head++];
      const x = i % W;
      const y = (i - x) / W;
      for (let d = 0; d < 4; d++) {
        if (!roomStep(g, x, y, d)) continue;
        const j = (y + DY[d]) * W + x + DX[d];
        if (label[j] !== -1) continue;
        label[j] = rooms;
        queue[tail++] = j;
      }
    }
    rooms++;
  }
  return label;
}

/**
 * Checks that passengers can really get through a building. They walk from the check in desks through
 * the public hall to a security lane, and only through a lane into a secure zone with seating. Staff
 * only floor is closed to passengers. Returns issue keys, empty when the building works. The walls,
 * doors and zones the player laid decide the result, so a layout is judged by how it is built.
 * Check in desks and kiosks are the landside sources. A gate desk must be reachable from a lane.
 */
export function terminalIssues(g: TerminalGrid): string[] {
  const issues: string[] = [];
  let hasSource = false;
  let hasSecurity = false;
  let hasGateDesk = false;
  for (let i = 0; i < g.fixture.length; i++) {
    if (g.fixture[i] === CHECK_IN || g.fixture[i] === KIOSK) hasSource = true;
    else if (g.fixture[i] === SECURITY) hasSecurity = true;
    else if (g.fixture[i] === GATE_DESK && g.fixtureRot[i] < TAIL_ROT) hasGateDesk = true;
  }
  if (!hasSource || !hasSecurity) return issues;

  const W = g.w;
  const acc = zoneAccess(g);
  // Travelator belts (T77) join their two ends, which always share one zone.
  const belts = hasTravelator(g) ? travelatorLanes(g, effectiveZones(g)) : [];
  const seen = new Uint8Array(g.w * g.h);
  const queue = new Int32Array(g.w * g.h);
  let head = 0;
  let tail = 0;
  const lanes: number[] = [];
  let touchesLane = false;
  let bypass = false;
  // Landside: from the check in desks and kiosks over public and unzoned floor, never over lanes or secure floor.
  for (let i = 0; i < g.fixture.length; i++) {
    if ((g.fixture[i] === CHECK_IN || g.fixture[i] === KIOSK) && seen[i] === 0) {
      seen[i] = 1;
      queue[tail++] = i;
    }
  }
  while (head < tail) {
    const i = queue[head++];
    const x = i % W;
    const y = (i - x) / W;
    for (let d = 0; d < 4; d++) {
      const j = (y + DY[d]) * W + x + DX[d];
      if ((stepAud(acc, g, x, y, d) & AUD.Pax) === 0) {
        // A physical opening into secure floor that the zone rules closed is still a way round the lanes.
        if (canStep(g, x, y, d) && g.fixture[j] !== SECURITY && g.fixture[j] !== SECURITY_EXIT && g.zone[j] === ZONE.Secure && g.zone[y * W + x] !== ZONE.Secure) bypass = true;
        continue;
      }
      if (g.fixture[j] === SECURITY) {
        touchesLane = true;
        if (!lanes.includes(j)) lanes.push(j);
        continue;
      }
      if (seen[j] === 1) continue;
      const z = g.zone[j];
      if (z === ZONE.Secure) {
        bypass = true;
        continue;
      }
      if (z === ZONE.Staff) continue;
      seen[j] = 1;
      queue[tail++] = j;
    }
    eachLanePartner(belts, i, (j) => {
      if (seen[j] === 1 || g.zone[j] === ZONE.Secure || g.zone[j] === ZONE.Staff) return;
      seen[j] = 1;
      queue[tail++] = j;
    });
  }
  if (!touchesLane) issues.push('noSecurityLink');
  if (bypass) issues.push('securityBypass');

  // Airside: from the lanes into secure floor, looking for seats.
  const air = new Uint8Array(g.w * g.h);
  head = 0;
  tail = 0;
  for (let i = 0; i < g.fixture.length; i++) {
    if (g.fixture[i] === SECURITY) {
      air[i] = 1;
      queue[tail++] = i;
    }
  }
  let seats = false;
  let gateReached = false;
  while (head < tail) {
    const i = queue[head++];
    const x = i % W;
    const y = (i - x) / W;
    for (let d = 0; d < 4; d++) {
      if ((stepAud(acc, g, x, y, d) & AUD.Pax) === 0) continue;
      const j = (y + DY[d]) * W + x + DX[d];
      if (air[j] === 1 || g.zone[j] !== ZONE.Secure) continue;
      air[j] = 1;
      queue[tail++] = j;
      if (g.fixture[j] === SEATING) seats = true;
      if (g.fixture[j] === GATE_DESK && g.fixtureRot[j] < TAIL_ROT) gateReached = true;
    }
    eachLanePartner(belts, i, (j) => {
      if (air[j] === 1 || g.zone[j] !== ZONE.Secure) return;
      air[j] = 1;
      queue[tail++] = j;
    });
  }
  // Seat props (T76) block their cells, so a seat counts when its cell or a cell beside it is reached.
  for (const c of seatCells(g)) {
    if (seats) break;
    const x = c % W;
    const y = (c - x) / W;
    if (g.zone[c] !== ZONE.Secure) continue;
    if (air[c] === 1) seats = true;
    for (let d = 0; d < 4 && !seats; d++) {
      const nx = x + DX[d];
      const ny = y + DY[d];
      if (nx >= 0 && ny >= 0 && nx < W && ny < g.h && air[ny * W + nx] === 1) seats = true;
    }
  }
  if (!seats) issues.push('noSeatingLink');
  if (hasGateDesk && !gateReached) issues.push('noGateDeskLink');
  issues.push(...zoneIssues(g, acc));
  return issues;
}
