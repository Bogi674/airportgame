import { AIRFIELD, BAGGAGE, STAND_PLACEMENT, STAND_SIZES } from '@data/index';
import { FIXTURE_KEYS } from '@shared/business';
import { travelatorCost } from '@shared/travelator';
import { armedItem, Coin, type ArmedItem } from './BuildMenu';
import { formatMoney } from './format';
import { Icon } from './icons';
import { Button, Panel, Segmented, Stat, TitleBar, type Group } from './kit';
import { PropThumb } from './PropThumb';
import { BLOCK_TURN_DEG, GRID_TOOLS, useToolStore, type MovingItem, type TerminalSub, type Tool } from './stores/toolStore';
import { noticeText, t, tDynamic } from './strings';
import { ToolOptions, GridControls } from './ToolOptions';
import { Thumb } from './thumbs';
import { bagCost } from './tools/baggageTool';
import { hasRotation } from './tools/fixtureRot';
import { toolActions } from './tools/actions';
import './panel.css';

/** The tool state the panel decides on. */
interface PanelState {
  tool: Tool;
  tSub: TerminalSub;
  moving: MovingItem | null;
}

/**
 * Whether the right panel is in Build mode: a placement tool is armed. Select, bulldoze and a fixture being moved
 * keep the other modes, so only one panel shows at a time (UI revision 6 section 5.6).
 */
export function buildPanelOpen(s: PanelState): boolean {
  if (s.tool === 'select' || s.tool === 'demolish') return false;
  return !(s.tool === 'terminal' && s.tSub === 'move' && s.moving !== null);
}

type Quarter = 0 | 1 | 2 | 3;

interface Rotation {
  value: Quarter;
  set(q: Quarter): void;
  testid: string;
}

/** The tools that turn in quarter turns today: towers, depots and buildings, props, baggage nodes and fixtures. */
export function rotationOf(s: ReturnType<typeof useToolStore.getState>): Rotation | null {
  if (s.tool === 'depot' || s.tool === 'building' || s.tool === 'tower') return { value: (Math.floor(s.depotHeading / 90) % 4) as Quarter, set: (q) => s.set({ depotHeading: q * 90 }), testid: 'rotate' };
  if (s.tool !== 'terminal') return null;
  if (s.tSub === 'prop') return { value: s.propRot, set: (q) => s.set({ propRot: q }), testid: 'prop-rotate' };
  if (s.tSub === 'bagNode') return { value: s.bagRot, set: (q) => s.set({ bagRot: q }), testid: 'rotate' };
  if (s.tSub === 'fixture' && hasRotation(s.fixtureId)) return { value: s.fixtureRot, set: (q) => s.set({ fixtureRot: q }), testid: 'rotate' };
  return null;
}

/** A heading the panel turns in degrees: its value, whether it follows the nearest line on its own, and the turns. */
export interface Heading {
  deg: number;
  auto: boolean;
  /** The fine turn in degrees, shown on its button. */
  fine: number;
  turn(fine: boolean): void;
  reset: (() => void) | null;
}

/** The degree heading of the armed stand, GA block or terminal block, or null for the quarter turn tools. */
export function headingOf(s: ReturnType<typeof useToolStore.getState>): Heading | null {
  if (s.tool === 'stands') {
    const fine = STAND_PLACEMENT.fineStepDeg;
    return {
      deg: Math.round(s.standHeading ?? s.standFacing),
      auto: s.standHeading === null,
      fine,
      turn: (isFine) => s.set({ standHeading: (Math.round(s.standHeading ?? s.standFacing) + (isFine ? fine : STAND_PLACEMENT.rotateStepDeg)) % 360 }),
      reset: () => s.set({ standHeading: null }),
    };
  }
  if (s.tool === 'gaBlock' || (s.tool === 'terminal' && s.tSub === 'foundation')) {
    return {
      deg: s.rowHeading,
      auto: false,
      fine: BLOCK_TURN_DEG.fine,
      turn: (isFine) => s.set({ rowHeading: (s.rowHeading + (isFine ? BLOCK_TURN_DEG.fine : BLOCK_TURN_DEG.step)) % 360 }),
      reset: null,
    };
  }
  return null;
}

/** Up to three facts the data already holds about what is armed. */
function keyStats(s: ReturnType<typeof useToolStore.getState>): { label: string; value: string; unit?: string }[] {
  if (s.tool === 'runway') return [{ label: t('panel.stat.width'), value: String(AIRFIELD.codes[s.code].runwayWidthM), unit: 'm' }];
  if (s.tool === 'taxiway' || s.tool === 'taxilane') return [{ label: t('panel.stat.width'), value: String(AIRFIELD.codes[s.code].taxiwayWidthM), unit: 'm' }];
  if (s.tool === 'stands') return [{ label: t('panel.stat.span'), value: String(STAND_SIZES[s.standSize].maxSpanM), unit: 'm' }];
  return [];
}

/** The notice text of a placement problem, or null when the placement is fine. */
export function problemText(problem: ReturnType<typeof useToolStore.getState>['problem']): string | null {
  return problem ? noticeText(problem.code, Object.fromEntries(Object.entries(problem.args ?? {}).map(([k, v]) => [k, String(v)]))) : null;
}

/** Price of the armed item, or null when the data has none. Items priced by an option read it from the option. */
export function costOf(s: ReturnType<typeof useToolStore.getState>, armed: ArmedItem | null): number | null {
  let price = armed?.variant?.price ?? armed?.item.price ?? 0;
  if (s.tool === 'terminal' && s.tSub === 'bagNode') {
    if (s.bagKind === 'bay') price = bagCost('bay', s.bagWidth);
    else if (s.bagKind === 'carousel') price = BAGGAGE.carousel.sizes.find((z) => z.w === s.bagCarousel)?.cost ?? price;
    else price = bagCost('machine', 0);
  } else if (s.tool === 'terminal' && s.tSub === 'fixture' && FIXTURE_KEYS[s.fixtureId - 1] === 'travelator') price = travelatorCost(s.fixtureLevel);
  return price > 0 ? price : null;
}

function Preview({ s, armed }: { s: ReturnType<typeof useToolStore.getState>; armed: ArmedItem | null }) {
  const asset = armed?.variant?.asset ?? armed?.item.asset;
  const kind = armed?.variant?.thumb ?? armed?.item.thumb ?? s.tool;
  return <div class="bp-thumb">{asset ? <PropThumb asset={asset} w={96} h={64} /> : <Thumb kind={kind} icon={armed?.icon ?? 'build'} />}</div>;
}

/** Right panel in Build mode (UI revision 6 section 5.6): what is armed, its options, and the Place and Cancel buttons. */
export function BuildPanel() {
  const s = useToolStore();
  if (!buildPanelOpen(s)) return null;
  const armed = armedItem(s);
  const group: Group = armed?.item.danger ? 'bad' : (armed?.group ?? 'tool');
  const name = armed?.name ?? tDynamic(`tool.${s.tool}`);
  const variants = armed?.item.variants;
  const description = s.hint ? tDynamic(s.hint) : armed?.variant ? `${armed.variant.name}, ${armed.variant.fact}` : '';
  const rotation = rotationOf(s);
  const heading = headingOf(s);
  const stats = keyStats(s);
  const cost = costOf(s, armed);
  const problem = problemText(s.problem);
  // Cancel and the close button act as the Escape key: they drop the gesture first and leave the tool when there is none.
  const leave = (): void => toolActions.escape();
  return (
    <Panel class="z-right bp" testid="build-panel" role="region" label={name}>
      <TitleBar group={group} icon={armed?.icon ?? 'build'} tag={t('panel.build')} title={name} onClose={leave} closeLabel={t('confirm.cancel')} />
      <div class="pn-body bp-body">
        <div class="bp-hero">
          <Preview s={s} armed={armed} />
          <div class="bp-desc" data-testid="build-desc">
            {description}
          </div>
        </div>
        {rotation && (
          <div class="bp-field">
            <span class="cap">{t('panel.rotation')}</span>
            <div class="bp-row">
              <Segmented label={t('panel.rotation')} testid="rotation" value={rotation.value} options={([0, 1, 2, 3] as const).map((q) => ({ value: q, label: `${q * 90}°` }))} onChange={rotation.set} />
              <Button kind="secondary" size="sm" icon="redo" testid={rotation.testid} title={t('opt.propRotate')} onClick={() => rotation.set(((rotation.value + 1) % 4) as Quarter)} />
            </div>
          </div>
        )}
        {!rotation && heading && (
          <div class="bp-field">
            <span class="cap">{t('panel.heading')}</span>
            <div class="bp-row">
              <span data-testid="heading-value">{`${heading.deg}°`}{heading.auto && ` ${t('panel.headingAuto')}`}</span>
              <Button kind="secondary" size="sm" icon="redo" testid="heading-turn" title={t('panel.headingTurn')} onClick={() => heading.turn(false)} />
              <Button kind="secondary" size="sm" testid="heading-fine" title={t('panel.headingFine')} onClick={() => heading.turn(true)}>{`${heading.fine}°`}</Button>
              {heading.reset && <Button kind="secondary" size="sm" testid="heading-auto" onClick={heading.reset}>{t('panel.headingAuto')}</Button>}
            </div>
          </div>
        )}
        {variants && (
          <div class="bp-field">
            <span class="cap">{t('panel.size')}</span>
            <Segmented label={t('panel.size')} testid="build-size" value={armed?.variant?.id ?? ''} options={variants.map((v) => ({ value: v.id, label: v.name, title: v.fact }))} onChange={(id) => variants.find((v) => v.id === id)?.pick(useToolStore.getState())} />
          </div>
        )}
        <ToolOptions standSizes={s.tool === 'stands' && variants !== undefined} levels={s.tool === 'terminal' && s.tSub === 'fixture' && variants !== undefined} />
        {GRID_TOOLS.includes(s.tool) && (
          <div class="bp-field">
            <span class="cap">{t('panel.layout')}</span>
            <GridControls tool={s.tool} />
          </div>
        )}
        {stats.length > 0 && (
          <div class="bp-stats">
            {stats.map((x) => (
              <Stat key={x.label} label={x.label} value={x.value} unit={x.unit} />
            ))}
          </div>
        )}
      </div>
      <div class="bp-foot">
        <div class={`well bp-confirm${problem ? ' bad' : ''}`} data-testid="build-confirm">
          <span class="bp-state clip" data-testid="build-state">
            <Icon name={problem ? 'warning' : 'check'} size={15} />
            {problem ? t('panel.blocked') : t('panel.ready')}
          </span>
          {cost !== null && (
            <span class="bp-cost" data-testid="build-cost">
              <Coin size={16} />
              {formatMoney(cost)}
            </span>
          )}
        </div>
        <div class="bp-btns">
          <Button kind="primary" style="flex:1" testid="build-place" onClick={() => toolActions.confirm()}>
            {t('panel.place')}
            <span class="bp-kbd">Enter</span>
          </Button>
          <Button kind="secondary" testid="build-cancel" onClick={leave}>
            {t('confirm.cancel')}
            <span class="bp-kbd">Esc</span>
          </Button>
        </div>
      </div>
    </Panel>
  );
}
