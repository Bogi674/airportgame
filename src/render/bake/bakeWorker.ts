import type { FromBakeMessage, ToBakeMessage } from '@shared/protocol';
import { chunkPixelSize, OVERHEAD_KEY_BASE } from '../chunks';
import { TerrainBaker } from '../terrain';
import { paintAirfield, paintOverhead, TERMINAL_KIT_PACKS } from '../markings/airfieldPaint';
import { EMPTY_AIRFIELD, type AirfieldPayload } from '@shared/airfield';
import type { TerminalGrid } from '@shared/business';
import { ensurePacks } from '../sprites/fixtureKit';

interface BakeScope {
  postMessage(message: FromBakeMessage, transfer: Transferable[]): void;
  onmessage: ((event: MessageEvent<ToBakeMessage>) => void) | null;
}

const scope = self as unknown as BakeScope;
let terrain: TerrainBaker | null = null;
let airfield: AirfieldPayload = EMPTY_AIRFIELD;
let terminals: TerminalGrid[] = [];

scope.onmessage = async (event) => {
  const msg = event.data;
  if (msg.type === 'site') {
    terrain = new TerrainBaker(msg.site);
    return;
  }
  if (msg.type === 'airfield') {
    airfield = msg.airfield;
    return;
  }
  if (msg.type === 'terminals') {
    terminals = msg.terminals;
    return;
  }
  if (msg.type === 'owner') {
    terrain?.setOwner(msg.owner);
    return;
  }
  try {
    if (!terrain) throw new Error('bake requested before the site arrived');
    if (terminals.length > 0) await ensurePacks(TERMINAL_KIT_PACKS).catch(() => undefined);
    const px = chunkPixelSize(msg.band);
    const canvas = new OffscreenCanvas(px, px);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2d context unavailable');
    if (msg.key >= OVERHEAD_KEY_BASE) {
      paintOverhead(ctx, terminals, airfield.aprons, msg.band, msg.cx, msg.cy);
    } else {
      ctx.putImageData(terrain.bake(msg.band, msg.cx, msg.cy), 0, 0);
      paintAirfield(ctx, airfield, terminals, msg.band, msg.cx, msg.cy);
    }
    const bitmap = canvas.transferToImageBitmap();
    scope.postMessage({ type: 'baked', key: msg.key, bitmap }, [bitmap]);
  } catch (err) {
    scope.postMessage({ type: 'error', key: msg.key, message: String(err) }, []);
  }
};
