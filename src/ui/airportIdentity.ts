import type { AirportIdentity } from '@shared/protocol';

/** Brand colors offered in the new game panel (T35). The player can also pick any color. */
export const BRAND_COLORS = ['#1f6fb2', '#c8102e', '#2a9d8f', '#e76f51', '#6a4c93', '#2d6a4f', '#d4a017', '#0b3c5d'] as const;

const LETTERS = /[A-Z]/g;

/** Three letter IATA style and four letter ICAO style codes from an airport name: word initials, then later letters. */
export function codesFor(name: string): { iata: string; icao: string } {
  const words = name.toUpperCase().split(/\s+/).filter((w) => w.length > 0);
  let code = words.map((w) => w.match(LETTERS)?.[0] ?? '').join('');
  const rest = (words.join('').match(LETTERS) ?? []).join('');
  for (let i = 1; code.length < 3 && i < rest.length; i++) code += rest[i];
  const iata = code.padEnd(3, 'X').slice(0, 3);
  // X leads the ICAO style code: no real region uses it, so a generated code never names a real airport.
  return { iata, icao: `X${iata}` };
}

/** Navy of the `--ink` token in the light theme. Fixed here because the dark theme inverts `--ink`, and a brand tag does not change with the theme. */
const BRAND_INK = '#0f2240';

function channel(v: number): number {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance of a #rrggbb color. */
function luminance(hex: string): number {
  const h = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => channel(parseInt(h.slice(i, i + 2), 16)));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/** Text color for a brand colored surface: white or the ink navy, whichever has the higher WCAG contrast. */
export function onBrandColor(brand: string): string {
  return contrastRatio(brand, '#ffffff') >= contrastRatio(brand, BRAND_INK) ? '#ffffff' : BRAND_INK;
}

/** WCAG AA minimum for normal text. */
const MIN_TEXT_CONTRAST = 4.5;

/** Whether the better of the two tag text colors still reaches the WCAG AA minimum on a brand color (BUG1). */
export function brandReadable(brand: string): boolean {
  return contrastRatio(brand, onBrandColor(brand)) >= MIN_TEXT_CONTRAST;
}

/** The identity of a game started before T35: named after its seed, with codes from that name and the first brand color. */
export function airportFromSeed(seed: string): AirportIdentity {
  const name = `${seed} Airfield`;
  return { name, ...codesFor(name), color: BRAND_COLORS[0] };
}
