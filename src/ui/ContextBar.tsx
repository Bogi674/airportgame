import type { AirfieldPayload } from '@shared/airfield';
import { gridsFor, gridLabel, type ConstructionGrid } from '@shared/constructionGrid';
import type { Command } from '@sim/commands';
import { formatMoney } from './format';
import { useGameStore } from './stores/gameStore';
import { GRID_TOOLS, snapModeOf, useToolStore, type SnapMode, type Tool } from './stores/toolStore';
import { noticeText, t, tDynamic, tFormat } from './strings';
import { ABOVE_TASKBAR_PX, bottomCenter, scaled } from './layout';
import { useUiScaleFactor } from './uiScale';

interface Props {
  send(cmd: Command): void;
}

/** Name of one grid in the picker: the runway or taxiway it belongs to, and its segment when there are several. */
function gridText(g: ConstructionGrid, af: AirfieldPayload): string {
  const l = gridLabel(g, af);
  if (g.kind === 'terminal') return tFormat('grid.terminal', { name: l.name });
  if (g.kind === 'apron') return l.name.startsWith('#') ? tFormat('grid.apron', { name: l.name }) : l.name;
  return l.segment === null ? tFormat(g.kind === 'runway' ? 'grid.runway' : 'grid.taxiway', { name: l.name }) : tFormat('grid.taxiSegment', { name: l.name, n: l.segment });
}

/** The snap mode in words and the grid offered near the cursor, shown with the validation readout. */
function GridStatus({ tool }: { tool: Tool }) {
  const s = useToolStore();
  const af = useGameStore((g) => g.airfield);
  const terminals = useGameStore((g) => g.terminalGrids);
  const offered = s.gridId === null ? null : gridsFor(af, terminals).find((g) => g.id === s.gridId) ?? null;
  const live: SnapMode = s.altHeld ? 'free' : snapModeOf(s.snapMode, tool);
  return (
    <span data-testid="snap-mode-label" style="color:var(--ink-2);font-size:11px">
      {t('opt.snap')}: {tDynamic(`snap.${live}`)}, {offered === null ? t('grid.none').toLowerCase() : gridText(offered, af)}
    </span>
  );
}

/**
 * Bottom bar: the readouts that must sit next to the cursor, the snap state and the reason a preview is invalid.
 * Options of the armed tool live in the right panel (UI revision 6 section 5.6). The hint stays here only while no
 * panel opens, that is for the select and demolish tools.
 */
export function ContextBar({ send }: Props) {
  const s = useToolStore();
  // The build menu is a flyout beside the rail (T36): the bar keeps the bottom edge and moves right of the flyout.
  useUiScaleFactor();
  const bottom = scaled(ABOVE_TASKBAR_PX);
  const flyout = useGameStore((g) => g.sheet === null) && s.menuOpen && s.category !== null;
  const hint = s.tool === 'select' || s.tool === 'demolish' ? s.hint : null;
  if (s.tool === 'select' && !s.hint) return null;
  const problemText = s.problem ? noticeText(s.problem.code, Object.fromEntries(Object.entries(s.problem.args ?? {}).map(([k, v]) => [k, String(v)]))) : null;
  const problemBlock = problemText ? (
    <div data-testid="problem" role="status" style="color: var(--bad-text);font-size:12px;display:flex;gap:8px;align-items:center">
      <span>{problemText}</span>
      {s.problem?.code === 'notOwned' && s.buy && s.buy.ids.length > 0 && (
        <button data-testid="buy-land" onClick={() => send({ type: 'buyParcels', ids: s.buy?.ids ?? [] })}>
          {tFormat('buy.land', { n: s.buy.ids.length, cost: formatMoney(s.buy.cost) })}
        </button>
      )}
    </div>
  ) : null;
  if (!s.barOpen) {
    return problemBlock ? (
      <div class="panel" style={`position:absolute;${bottomCenter(flyout, 900)};bottom:${bottom}px;padding:6px 12px`}>
        {problemBlock}
      </div>
    ) : null;
  }
  if (!hint && !GRID_TOOLS.includes(s.tool) && !problemBlock) return null;
  return (
    <div
      data-testid="context-bar"
      style={`position:absolute;${bottomCenter(flyout, 900)};bottom:${bottom}px;box-sizing:border-box;padding:8px 12px;background:var(--surface);border:1px solid var(--line);border-radius:10px;display:flex;flex-direction:column;gap:6px`}
    >
      {(hint || GRID_TOOLS.includes(s.tool)) && (
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
          {GRID_TOOLS.includes(s.tool) && <GridStatus tool={s.tool} />}
          {hint && <div style="color:var(--ink-2);font-size:12px">{tDynamic(hint)}</div>}
        </div>
      )}
      {problemBlock}
    </div>
  );
}
