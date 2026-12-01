import type { Renderer } from '@render/renderer';
import type { MapChip } from '@render/feedbackPaint';
import { useEffect, useMemo } from 'preact/hooks';
import { armedItem } from './BuildMenu';
import { buildPanelOpen, costOf, problemText, rotationOf } from './BuildPanel';
import { formatInt, formatMoney } from './format';
import { useGameStore } from './stores/gameStore';
import { useToolStore } from './stores/toolStore';
import { t, tFormat } from './strings';
import { planArea } from './tools/demolishPlans';

/**
 * Feeds the map chips to the renderer (UI revision 6 section 6). A placement tool gets the fit chip with the size and
 * price the build panel shows; the area bulldoze gets the item count and refund the area panel shows. Renders nothing.
 */
export function MapFeedback({ renderer }: { renderer: Renderer | null }) {
  const s = useToolStore();
  const af = useGameStore((g) => g.airfield);
  const grids = useGameStore((g) => g.terminalGrids);
  const area = s.tool === 'demolish' && s.bulldozeMode === 'area' ? s.areaBox : null;
  const plan = useMemo(() => (area ? planArea(af, grids, area, s.areaFilter) : null), [af, grids, area, s.areaFilter]);
  const placing = buildPanelOpen(s);
  const problem = placing ? problemText(s.problem) : null;
  const armed = placing ? armedItem(s) : null;
  const cost = placing ? costOf(s, armed) : null;
  const size = armed?.variant?.name;
  const rotates = placing && rotationOf(s) !== null;
  const chip = useMemo((): MapChip | null => {
    if (plan) return { kind: 'area', items: tFormat('area.items', { n: formatInt(plan.total) }), refund: plan.refund > 0 ? `+${formatMoney(plan.refund)}` : t('demolish.noRefund') };
    if (!placing) return null;
    const facts = [size, cost !== null ? formatMoney(cost) : undefined].filter((x): x is string => x !== undefined);
    return { kind: 'fit', ok: problem === null, text: problem ?? (facts.length > 0 ? facts.join(', ') : t('panel.ready')), rotate: rotates };
  }, [plan, placing, problem, size, cost, rotates]);
  useEffect(() => {
    renderer?.setChip(chip);
  }, [renderer, chip]);
  return null;
}
