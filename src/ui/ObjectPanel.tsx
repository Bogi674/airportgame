import { AIRFIELD, BUSINESS, FIXTURE_CATALOG, GROUND, GSE_INDEX, STAND_ACCESS, SURFACE_SPEC } from '@data/index';
import { bagNodeNumber, bayOptions, deskOptions, standBagState, standWarnings } from './standInspector';
import { standsReached } from '@shared/roadGraph';
import { stationCategory } from '@shared/fireCover';
import { polylineLength } from '@shared/geom';
import { BAGGAGE_FIXTURE_KEYS, FIXTURE_KEYS, TICKS_PER_DAY, fixtureKey, type FixtureKey } from '@shared/business';
import { cellIndex } from '@shared/terminalOps';
import { OPENING_IDS, openingAt } from '@shared/openings';
import { propAt, propSpec } from '@shared/props';
import { transitionOf } from '@shared/transitionPads';
import { movementsPerHour, runwayCapOf } from '@shared/towerBudget';
import { runwayEditCost, runwayWorksDays, SURFACE_ORDER, surfaceAllowsCode, surfaceChange } from '@shared/surfaceRules';
import { formatMoney, formatNumber } from './format';
import { apronArea } from '@shared/apronGeom';
import { ACCEPT_COMMERCIAL, APPROACHES, CODES, STAND_UPGRADE, SURFACES, type StandUpgrade, type Approach, type CodeLetter, type PadSide, type PushbackDir, type Runway, type Stand, type Surface, type Taxiway } from '@shared/airfield';
import { AIRCRAFT } from '@data/aircraft';
import { standRefusal } from '@shared/standSizes';
import { standFork, standLeadOut, taxiLanes } from '@shared/standFork';
import { ClassHelp } from './ClassHelp';
import { AcceptToggles } from './AcceptToggles';
import { fixtureLabelAt } from './fixtureLabel';
import { FixtureLevel } from './FixtureLevel';
import { ItemButtons } from './ItemMenu';
import { itemTarget } from './itemActions';
import { flipEdit, isWindowKind, swingToward } from './tools/openingTool';
import type { Command } from '@sim/commands';
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { Coin } from './BuildMenu';
import { Icon } from './icons';
import { Button, Panel, TitleBar } from './kit';
import { AlertRow, closeSelection, Hero, SelectShell, StatGrid } from './SelectParts';
import { useGameStore } from './stores/gameStore';
import { useToolStore } from './stores/toolStore';
import { buildPanelOpen } from './BuildPanel';
import { t, tDynamic, tFormat } from './strings';
import { askDemolish } from './stores/demolishStore';
import { objectDemolish, terminalDemolish } from './demolishTargets';

interface Props {
  send(cmd: Command): void;
}

/** Zone problems of a building that the terminal panel lists, the zone keys of the sim readiness list. */
const ZONE_ISSUES = ['zoneBreach', 'transitionOrientation', 'paxCannotLeave', 'staffBypass'] as const;
/** Fixtures whose mode the player switches in the terminal panel: departure or arrival, or passenger or staff use. */
const MODE_FIXTURE_NAMES: readonly FixtureKey[] = ['passport', 'eGate', 'security'];

/** One labelled control of the Edit mode: a small caption above the control, as in the Build mode column. */
function Field({ label, children }: { label: string; children: ComponentChildren }) {
  return (
    <label class="opt-field">
      <span class="cap clip">{label}</span>
      {children}
    </label>
  );
}

/** Window of the right panel in Edit mode (UI revision 6 section 5.6): the body and footer of the edited object go inside. */
function EditShell({ title, onClose, children }: { title: string; onClose(): void; children: ComponentChildren }) {
  return (
    <Panel class="z-right bp" testid="edit-panel" role="region" label={title}>
      <TitleBar group="air" icon="select" tag={t('panel.edit')} title={title} onClose={onClose} closeLabel={t('inspector.closeEdit')} />
      {children}
    </Panel>
  );
}

/** Confirm well of the Edit mode: whether there is a change to apply, and the money it moves when the sim prices it. */
function EditWell({ changed, cashDelta }: { changed: boolean; cashDelta: number | null }) {
  return (
    <div class="well bp-confirm" data-testid="edit-confirm">
      <span class="bp-state clip">
        <Icon name="check" size={15} />
        {changed ? t('panel.readyApply') : t('panel.noChanges')}
      </span>
      {cashDelta !== null && cashDelta !== 0 && (
        <span class={`bp-cost${cashDelta > 0 ? ' gain' : ''}`} data-testid="edit-cost">
          <Coin size={16} />
          {cashDelta > 0 ? '+' : '-'}
          {formatMoney(Math.abs(cashDelta))}
        </span>
      )}
    </div>
  );
}

/**
 * Class, surface and strength of a taxiway in the Edit mode. The surface change shows its price or refund and works time
 * before Apply (docs/DESIGN_REVISION_2.md section 2.5), and Revert puts the current values back.
 */
function TaxiwayUpgrade({ x, send }: { x: Taxiway; send(cmd: Command): void }) {
  const [code, setCode] = useState<CodeLetter>(x.code);
  const [surface, setSurface] = useState<Surface>(x.surface);
  const tick = useGameStore((st) => st.tick);
  const tiers = SURFACE_SPEC[surface].pcrTiers;
  const startTier = Math.max(0, SURFACE_SPEC[x.surface].pcrTiers.indexOf(x.pcr));
  const [tier, setTier] = useState(startTier);
  const tierNow = Math.min(tier, tiers.length - 1);
  const pickCode = (c: CodeLetter): void => {
    setCode(c);
    // Codes above C force a paved surface in the same action.
    if (!surfaceAllowsCode(surface, c)) {
      setSurface('asphalt');
      setTier(0);
    }
  };
  const revert = (): void => {
    setCode(x.code);
    setSurface(x.surface);
    setTier(startTier);
  };
  const changed = surface !== x.surface || SURFACE_SPEC[surface].pcrTiers[tierNow] !== x.pcr;
  const change = changed ? surfaceChange({ ...x, code, widthM: AIRFIELD.codes[code].taxiwayWidthM }, surface, tierNow) : null;
  const daysLeft = x.works ? Math.max(0, Math.ceil((x.works.doneTick - tick) / TICKS_PER_DAY)) : 0;
  return (
    <>
      <div class="pn-body bp-body" data-testid="taxiway-upgrade">
        <Field label={t('opt.code')}>
          <select data-testid="tw-class" value={code} onChange={(e) => pickCode((e.target as HTMLSelectElement).value as CodeLetter)}>
            {CODES.map((c) => (
              <option key={c} value={c}>
                {c}, {AIRFIELD.codes[c].taxiwayWidthM} m
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('inspector.surfaceLabel')}>
          <div class="opt-subs" data-testid="tw-surface">
            {SURFACE_ORDER.map((sf) => (
              <button
                key={sf}
                data-testid={`tw-surface-${sf}`}
                aria-pressed={surface === sf}
                disabled={!surfaceAllowsCode(sf, code) || x.works !== undefined}
                onClick={() => {
                  setSurface(sf);
                  setTier(0);
                }}
              >
                {tDynamic(`surface.${sf}`)}
              </button>
            ))}
          </div>
        </Field>
        <div class="opt-note">{tFormat('inspector.surfaceCurrent', { surface: tDynamic(`surface.${x.surface}`) })}</div>
        {change && <div class="opt-note" style="color:var(--accent)">{tFormat('inspector.surfaceSelected', { surface: tDynamic(`surface.${surface}`), change: t(change.upgrade ? 'inspector.surfaceUpgrade' : 'inspector.surfaceDowngrade') })}</div>}
        {!surfaceAllowsCode('grass', code) && <div class="opt-note">{t('inspector.surfaceNeedsPaved')}</div>}
        {tiers.length > 1 && (
          <Field label={t('inspector.runwayStrength')}>
            <select data-testid="tw-tier" value={tierNow} onChange={(e) => setTier(Number((e.target as HTMLSelectElement).value))}>
              {tiers.map((pcr, i) => (
                <option key={i} value={i}>
                  PCR {pcr}
                </option>
              ))}
            </select>
          </Field>
        )}
        {x.works && (
          <div class="opt-note" data-testid="tw-works">
            {tFormat('inspector.worksUnderWay', { surface: tDynamic(`surface.${x.works.surface}`), days: daysLeft })}
          </div>
        )}
        {change && !x.works && (
          <div class="opt-note" data-testid="tw-cost">
            {tFormat(change.upgrade ? 'inspector.surfaceCost' : 'inspector.surfaceRefund', { cost: formatMoney(Math.abs(change.cashDelta)), days: change.days })}
          </div>
        )}
        <ClassHelp />
      </div>
      <div class="bp-foot">
        <EditWell changed={changed} cashDelta={change && !x.works ? (change.upgrade ? -Math.abs(change.cashDelta) : Math.abs(change.cashDelta)) : null} />
        <div class="bp-btns">
          <Button kind="primary" style="flex:1" testid="tw-apply" disabled={x.works !== undefined || !changed} onClick={() => send({ type: 'reclassTaxiway', id: x.id, code, surface, tier: tierNow })}>
            {t('inspector.apply')}
          </Button>
          <Button kind="secondary" testid="tw-revert" onClick={revert}>
            {t('panel.revert')}
          </Button>
        </div>
      </div>
    </>
  );
}

/** Extend, reverse and demolish a section of a taxiway: the actions of its Select mode. */
function TaxiwayActions({ x, send }: { x: Taxiway; send(cmd: Command): void }) {
  const extend = (): void => {
    useToolStore.getState().set({ tool: x.kind === 'taxilane' ? 'taxilane' : 'taxiway', taxiMode: 'extend', category: 'taxiway', menuTab: 'build', menuOpen: true, selection: null, hint: null, problem: null });
  };
  return (
    <>
      <Button kind="secondary" size="sm" testid="tw-reverse" onClick={() => send({ type: 'reverseTaxiway', id: x.id })}>
        {t('inspector.reverse')}
      </Button>
      <Button kind="secondary" size="sm" testid="tw-extend" onClick={extend}>
        {t('inspector.extendEnd')}
      </Button>
      <Button
        kind="secondary"
        size="sm"
        testid="tw-demolish-section"
        onClick={() => useToolStore.getState().set({ tool: 'lineDemolish', lineKind: 'taxiway', category: 'taxiway', menuTab: 'build', menuOpen: true, selection: null, hint: null, problem: null })}
      >
        {t('inspector.demolishSection')}
      </Button>
    </>
  );
}

/** "09 left", "27 right", or "none" for the turn pads line in the runway inspector (task T01 spec). */
function padText(des: string, side: PadSide | undefined): string {
  if (!side) return t('inspector.padNone');
  return `${des} ${t(side === 'left' ? 'inspector.padLeft' : 'inspector.padRight')}`;
}

/** Class, approach, surface and strength of a runway in the Edit mode. Changes are applied together and priced by the sim. */
function RunwayUpgrade({ r, send }: { r: Runway; send(cmd: Command): void }) {
  const [code, setCode] = useState<CodeLetter>(r.code);
  const [approach, setApproach] = useState<Approach>(r.approach);
  const tiers = SURFACE_SPEC[r.surface].pcrTiers;
  const startTier = Math.max(0, tiers.indexOf(r.pcr));
  const [tier, setTier] = useState(startTier);
  const [surface, setSurface] = useState<Surface>(r.surface);
  const surfTiers = SURFACE_SPEC[surface].pcrTiers;
  const paved = surface === 'asphalt' || surface === 'concrete';
  const tick = useGameStore((st) => st.tick);
  const t3 = Math.min(tier, surfTiers.length - 1);
  const resurfacing = surface !== r.surface || surfTiers[t3] !== r.pcr;
  const changed = code !== r.code || approach !== r.approach || resurfacing;
  // How long the edit closes the runway, shown before Apply.
  const days = runwayWorksDays(r, { code, approach, surface: resurfacing ? surface : undefined });
  const daysLeft = r.works ? Math.max(0, Math.ceil((r.works.doneTick - tick) / TICKS_PER_DAY)) : 0;
  const apply = (): void => {
    if (code !== r.code || approach !== r.approach) send({ type: 'reclassRunway', id: r.id, code, approach });
    const t2 = Math.min(tier, surfTiers.length - 1);
    if (surface !== r.surface || surfTiers[t2] !== r.pcr) send({ type: 'resurface', kind: 'runway', id: r.id, surface, tier: t2 });
  };
  const revert = (): void => {
    setCode(r.code);
    setApproach(r.approach);
    setSurface(r.surface);
    setTier(startTier);
  };
  return (
    <>
      <div class="pn-body bp-body" data-testid="runway-upgrade">
        <div class="bp-desc">{t('inspector.runwayUpgradeHint')}</div>
        <Field label={t('inspector.runwayClass')}>
          <select data-testid="rw-class" value={code} onChange={(e) => setCode((e.target as HTMLSelectElement).value as CodeLetter)}>
            {CODES.map((c) => (
              <option key={c} value={c}>
                {c}, {AIRFIELD.codes[c].runwayWidthM} m
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('inspector.runwayApproach')}>
          <select data-testid="rw-approach" value={approach} onChange={(e) => setApproach((e.target as HTMLSelectElement).value as Approach)}>
            {APPROACHES.filter((a) => a === 'visual' || paved).map((a) => (
              <option key={a} value={a}>
                {tDynamic(`approach.${a}`)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('inspector.surfaceLabel')}>
          <select data-testid="rw-surface" value={surface} onChange={(e) => { setSurface((e.target as HTMLSelectElement).value as Surface); setTier(0); }}>
            {SURFACES.map((x) => (
              <option key={x} value={x}>
                {tDynamic(`surface.${x}`)}
              </option>
            ))}
          </select>
        </Field>
        {surfTiers.length > 1 && (
          <Field label={t('inspector.runwayStrength')}>
            <select data-testid="rw-tier" value={Math.min(tier, surfTiers.length - 1)} onChange={(e) => setTier(Number((e.target as HTMLSelectElement).value))}>
              {surfTiers.map((pcr, i) => (
                <option key={i} value={i}>
                  PCR {pcr}
                </option>
              ))}
            </select>
          </Field>
        )}
        {r.works && (
          <div class="opt-note opt-warn" data-testid="rw-works">
            {tFormat('inspector.runwayWorks', { days: daysLeft })}
          </div>
        )}
        {days > 0 && (
          <div class="opt-note" data-testid="rw-works-preview">
            {tFormat('inspector.runwayWorksPreview', { days })}
          </div>
        )}
        <ClassHelp />
      </div>
      <div class="bp-foot">
        <EditWell changed={changed} cashDelta={changed && !r.works ? -runwayEditCost(r, code, approach, surface, t3) : null} />
        <div class="bp-btns">
          <Button kind="primary" style="flex:1" testid="rw-apply" disabled={!changed} onClick={apply}>
            {t('inspector.apply')}
          </Button>
          <Button kind="secondary" testid="rw-revert" onClick={revert}>
            {t('panel.revert')}
          </Button>
        </div>
      </div>
    </>
  );
}

/** The taxiway connection line of a stand: the lead in taxiway by name, or a warning that flights cannot use it. */
function StandLink({ stand, linked }: { stand: Stand; linked: boolean }) {
  const af = useGameStore((s) => s.airfield);
  const lines = taxiLanes(af.taxiways, af.stands);
  const fork = linked ? standFork(stand, lines) : null;
  const out = fork ? standLeadOut(stand, lines) : null;
  if (!linked) {
    return (
      <div style="color: var(--warn-text)" data-testid="stand-link">
        {t('inspector.stand.noTaxiway')}
      </div>
    );
  }
  const road = standsReached(af)[af.stands.indexOf(stand)] === true;
  return (
    <div style="color:var(--ink-2)" data-testid="stand-link">
      {fork ? tFormat('inspector.stand.leadIn', { name: af.taxiways[fork.lane].name }) : t('inspector.stand.linked')}
      <div data-testid="stand-road" style={road ? undefined : 'color: var(--warn-text)'}>
        {road ? t('inspector.stand.road') : t('inspector.stand.noRoad')}
      </div>
      {stand.type === 'through' && <div data-testid="stand-lead-out">{out ? tFormat('inspector.stand.leadOut', { name: af.taxiways[out.lane].name }) : t('inspector.stand.noLeadOut')}</div>}
    </div>
  );
}

/** Stand upgrades with cost and state, the gate desk choice and the warnings that follow from them (T66). */
function StandAccess({ stand, index, send }: { stand: Stand; index: number; send(cmd: Command): void }) {
  const biz = useGameStore((s) => s.business);
  const cash = useGameStore((s) => s.cash);
  const grids = useGameStore((s) => s.terminalGrids);
  const desks = deskOptions(biz?.gateDesks ?? []);
  const nowIndex = biz?.standGate[index] ?? -1;
  // Gate desks go by their fixture names (T94), the same names their hover tags show.
  const deskName = (d: { building: number; x: number; y: number; number: number }): string => {
    const g = grids.find((q) => q.id === d.building);
    return (g && fixtureLabelAt(g, cellIndex(g, d.x, d.y), biz?.fixtureNames)) || tFormat('inspector.stand.deskNumber', { n: d.number });
  };
  const now = desks.find((d) => d.index === nowIndex);
  const built = stand.upgrades ?? 0;
  const warnings = standWarnings({
    commercial: (stand.accepts & ACCEPT_COMMERCIAL) !== 0,
    gateDeskCount: desks.length,
    far: biz?.standFar[index] === 1,
    busBay: (built & STAND_UPGRADE.busBay) !== 0,
    busOwned: (biz?.fleet[GSE_INDEX.bus] ?? 0) > 0,
  });
  const assigned = stand.gate ? desks.find((d) => d.building === stand.gate?.building && d.x === stand.gate.x && d.y === stand.gate.y) : undefined;
  const pick = (value: string): void => {
    const d = desks.find((o) => `${o.building}:${o.x}:${o.y}` === value);
    send({ type: 'setStandGate', id: stand.id, building: d ? d.building : -1, x: d ? d.x : 0, y: d ? d.y : 0 });
  };
  return (
    <div style="margin-top:6px;padding-top:6px;border-top:1px solid var(--line-soft);display:grid;gap:4px" data-testid="stand-access">
      <div class="section" style="margin:0 0 2px">{t('inspector.stand.upgrades')}</div>
      {(Object.keys(STAND_UPGRADE) as StandUpgrade[]).map((u) => {
        const spec = STAND_ACCESS.upgrades[u];
        const isBuilt = (built & STAND_UPGRADE[u]) !== 0;
        const running = stand.upgradeWorks;
        const inWorks = running?.upgrade === u;
        const reason = running ? t('inspector.stand.upgradeBusy') : cash < spec.cost ? t('inspector.stand.upgradeNoCash') : undefined;
        return (
          <div key={u} data-testid={`stand-upgrade-${u}`} style="display:flex;justify-content:space-between;gap:6px;align-items:center">
            <span>
              {t(`inspector.stand.upgrade.${u}`)}
              <span style="color:var(--ink-2);font-size:11px;display:block">{tFormat('inspector.stand.upgradeCost', { cost: formatMoney(spec.cost), days: spec.days })}</span>
            </span>
            {isBuilt ? (
              <span>{t('inspector.stand.upgradeBuilt')}</span>
            ) : inWorks && running ? (
              <span>{tFormat('inspector.stand.upgradeWorks', { day: Math.floor(running.doneTick / TICKS_PER_DAY) })}</span>
            ) : (
              <button data-testid={`stand-build-${u}`} disabled={reason !== undefined} title={reason} onClick={() => send({ type: 'startStandUpgrade', id: stand.id, upgrade: u })}>
                {t('inspector.stand.upgradeBuild')}
              </button>
            )}
          </div>
        );
      })}
      <label style="display:flex;justify-content:space-between;gap:6px;margin-top:4px">
        {t('inspector.stand.gate')}
        <select data-testid="stand-gate" value={assigned ? `${assigned.building}:${assigned.x}:${assigned.y}` : ''} onChange={(e) => pick((e.target as HTMLSelectElement).value)}>
          <option value="">{t('inspector.stand.gateAuto')}</option>
          {desks.map((d) => (
            <option key={`${d.building}:${d.x}:${d.y}`} value={`${d.building}:${d.x}:${d.y}`}>
              {tFormat('inspector.stand.gateDesk', { building: d.building, name: deskName(d) })}
            </option>
          ))}
        </select>
      </label>
      {now && (
        <div style="color:var(--ink-2);font-size:11px" data-testid="stand-gate-now">
          {tFormat('inspector.stand.gateNow', { building: now.building, name: deskName(now) })}
        </div>
      )}
      {warnings.map((w) => (
        <div key={w} style="color: var(--warn-text)" data-testid={`stand-warn-${w}`}>
          {t(`inspector.stand.warn.${w}`)}
        </div>
      ))}
      <StandBaggage stand={stand} index={index} send={send} />
    </div>
  );
}

/** Baggage bay choice of a commercial stand, its arrival carousel and the warnings that follow (T43). */
function StandBaggage({ stand, index, send }: { stand: Stand; index: number; send(cmd: Command): void }) {
  const info = useGameStore((s) => s.business?.baggage);
  const bays = info?.bays ?? [];
  const bayId = info?.standBay[index] ?? -1;
  const state = standBagState({ commercial: (stand.accepts & ACCEPT_COMMERCIAL) !== 0, bayId, bays });
  if (!state.visible) return null;
  const options = bayOptions(bays);
  const now = options.find((o) => o.id === bayId);
  const nodes = info?.nodes ?? [];
  const select = (id: number): void => useToolStore.getState().set({ tool: 'select', selection: { kind: 'bagNode', id } });
  return (
    <div style="display:grid;gap:4px" data-testid="stand-baggage">
      <label style="display:flex;justify-content:space-between;gap:6px">
        {t('inspector.stand.bay')}
        <select data-testid="stand-bay" value={String(bayId)} onChange={(e) => send({ type: 'setStandBay', standId: stand.id, bayId: Number((e.target as HTMLSelectElement).value) })}>
          <option value="-1">{t('inspector.stand.bayNone')}</option>
          {options.map((o) => (
            <option key={o.id} value={String(o.id)}>
              {tFormat('inspector.stand.bayOption', { n: o.number, building: o.building, used: o.used, total: o.total })}
            </option>
          ))}
        </select>
      </label>
      {now && state.carousel !== null && (
        <div style="color:var(--ink-2);font-size:11px" data-testid="stand-carousel">
          {tFormat('inspector.stand.carousel', { n: bagNodeNumber(nodes, state.carousel) })}
        </div>
      )}
      {now && state.warning === 'bayNoRoad' && (
        <div style="color: var(--warn-text)" data-testid="stand-warn-bayNoRoad">
          {tFormat('inspector.stand.bayNoRoad', { n: now.number })}
        </div>
      )}
      {now && state.warning === 'bayNoCarousel' && (
        <div style="color: var(--warn-text)" data-testid="stand-warn-bayNoCarousel">
          {tFormat('inspector.stand.bayNoCarousel', { n: now.number })}
        </div>
      )}
      {now && (
        <button data-testid="stand-bay-select" onClick={() => select(now.id)}>
          {t('inspector.stand.selectBay')}
        </button>
      )}
      {state.warning === 'noBay' && (
        <div style="color: var(--warn-text)" data-testid="stand-warn-noBay">
          {t('inspector.stand.warn.noBay')}
        </div>
      )}
    </div>
  );
}

/** Panel of a selected baggage node: buffer, read only connections, warnings, Fix automatically and Remove. */
function BagNodePanel({ id, send }: { id: number; send(cmd: Command): void }) {
  const info = useGameStore((s) => s.business?.baggage);
  const nodes = info?.nodes ?? [];
  const node = nodes.find((n) => n.id === id);
  if (!node) return null;
  const label = (other: number): { kind: string; n: number } => {
    const o = nodes.find((x) => x.id === other);
    return { kind: o ? t(`inspector.bag.kind.${o.kind}`) : '', n: bagNodeNumber(nodes, other) };
  };
  return (
    <SelectShell testid="bag-panel" title={t(`inspector.bag.kind.${node.kind}`)} icon="fixture" group="trm">
      <div style="color:var(--ink-2);font-size:11px" data-testid="bag-id">
        {tFormat('inspector.bag.id', { id: node.id })}
      </div>
      <div data-testid="bag-buffer">{tFormat('inspector.bag.buffer', { held: node.held, capacity: node.capacity })}</div>
      <div class="section" style="margin:4px 0 2px">{t('inspector.bag.connections')}</div>
      {node.links.length === 0 && <div style="color:var(--ink-2)">{t('inspector.bag.none')}</div>}
      {node.links.map((l) => {
        const outgoing = l.from === node.id;
        const other = label(outgoing ? l.to : l.from);
        return (
          <div key={`${l.from}:${l.to}`} data-testid="bag-link" style="display:flex;justify-content:space-between">
            <span>{tFormat(outgoing ? 'inspector.bag.to' : 'inspector.bag.from', other)}</span>
            <span style="color:var(--ink-2)">{t(l.mode === 'auto' ? 'inspector.bag.auto' : 'inspector.bag.manual')}</span>
          </div>
        );
      })}
      {node.warnings.map((w) => (
        <div key={w} style="color: var(--warn-text)" data-testid={`bag-warn-${w}`}>
          {t(`inspector.bag.warn.${w}`)}
        </div>
      ))}
      <div style="display:flex;gap:6px;margin-top:6px">
        <button data-testid="bag-fix" onClick={() => send({ type: 'fixBaggageNode', id })}>
          {t('inspector.bag.fix')}
        </button>
        {node.kind !== 'drop' && (
          <button
            data-testid="bag-remove"
            onClick={() => {
              askDemolish({
                what: t(`inspector.bag.kind.${node.kind}`),
                refund: 0,
                commands: [{ type: 'removeBaggageNode', id }],
                after: () => useToolStore.getState().set({ selection: null }),
              });
            }}
          >
            {t('inspector.bag.remove')}
          </button>
        )}
      </div>
    </SelectShell>
  );
}

/** Inspector for the selected airfield object, with segment properties, resurfacing and demolition. */
/** Renames a picked fixture (T94): Enter or leaving the field sends the name, an empty field restores the default. */
function FixtureRename({ building, x, y, name, send }: { building: number; x: number; y: number; name: string; send: (c: Command) => void }) {
  const [value, setValue] = useState(name);
  const commit = (): void => {
    if (value.trim() !== name) send({ type: 'renameFixture', building, x, y, name: value });
  };
  return (
    <label style="display:flex;flex-direction:column;gap:2px;font-size:12px;margin:2px 0 6px">
      {t('inspector.fixtureName')}
      <input
        data-testid="fixture-rename"
        type="text"
        maxLength={BUSINESS.terminal.fixtureNameMax}
        value={value}
        onInput={(e) => setValue((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
        onBlur={commit}
      />
    </label>
  );
}

export function ObjectPanel({ send }: Props) {
  const selection = useToolStore((s) => s.selection);
  const af = useGameStore((s) => s.airfield);
  const biz = useGameStore((st) => st.business);
  const grids = useGameStore((st) => st.terminalGrids);
  const fixturePick = useToolStore((s) => s.fixturePick);
  const propPick = useToolStore((s) => s.propPick);
  const queueLinePick = useToolStore((s) => s.queueLinePick);
  const openingPick = useToolStore((s) => s.openingPick);
  const building = useToolStore(buildPanelOpen);
  const editSel = useToolStore((s) => s.editSel);
  if (!selection || building) return null;
  const { kind, id } = selection;
  if (editSel?.kind === kind && editSel.id === id) {
    const closeEdit = (): void => useToolStore.getState().set({ editSel: null });
    const run = kind === 'runway' ? af.runways.find((x) => x.id === id) : undefined;
    if (run) {
      return (
        <EditShell title={tFormat('inspector.title', { kind: t('inspector.runway'), name: `${run.nameA}/${run.nameB}` })} onClose={closeEdit}>
          <RunwayUpgrade key={`${run.id}-${run.code}-${run.approach}-${run.pcr}`} r={run} send={send} />
        </EditShell>
      );
    }
    const way = kind === 'taxiway' ? af.taxiways.find((x) => x.id === id) : undefined;
    if (way) {
      return (
        <EditShell title={tFormat('inspector.title', { kind: tDynamic('inspector.taxiway'), name: way.name })} onClose={closeEdit}>
          <TaxiwayUpgrade key={`${way.id}-${way.code}-${way.surface}-${way.pcr}-${way.points.length}`} x={way} send={send} />
        </EditShell>
      );
    }
  }
  if (kind === 'bagNode') return <BagNodePanel id={id} send={send} />;
  if (kind === 'terminal') {
    const term = biz?.terminals.find((x) => x.id === id);
    if (!biz || !term) return null;
    const rows: { id: number; key: (typeof FIXTURE_KEYS)[number] }[] = FIXTURE_KEYS.map((k, i) => ({ id: i + 1, key: k })).filter((r) => !BAGGAGE_FIXTURE_KEYS.includes(r.key));
    // The fixture block shows only the fixture picked in this terminal, read from the grid so it follows edits.
    const pick = fixturePick?.building === id ? fixturePick : null;
    const grid = pick ? grids.find((x) => x.id === id) : undefined;
    const cell = pick && grid ? cellIndex(grid, pick.x, pick.y) : -1;
    const fixtureId = grid && cell >= 0 ? grid.fixture[cell] : 0;
    const fixtureName = fixtureId > 0 ? fixtureKey(fixtureId) : null;
    const zoneIssueKeys = ZONE_ISSUES.filter((k) => biz.readiness.includes(k));
    // A picked prop (T85): its name and the move, turn and remove buttons, read from the grid so it follows edits.
    const pp = propPick?.building === id ? propPick : null;
    const pGrid = pp ? grids.find((x) => x.id === id) : undefined;
    const pIndex = pp && pGrid ? propAt(pGrid.props, pp.x, pp.y) : -1;
    const picked = pGrid && pIndex >= 0 ? pGrid.props[pIndex]! : null;
    // A picked queue line (PX5) is the selection on its own, like a prop, read from the grid so it follows edits.
    const qPick = queueLinePick?.building === id ? queueLinePick : null;
    const target = itemTarget(grids, pick, pp, qPick, send);
    const itemBlock = target && <ItemButtons key={target.key} target={target} prefix="item" />;
    // A picked door or window (T99): size, clear width and swing side, read from the grid so it follows edits.
    const op = openingPick?.building === id ? openingPick : null;
    const oGrid = op ? grids.find((x) => x.id === id) : undefined;
    const oIndex = op && oGrid ? openingAt(oGrid, op.h, op.x, op.y) : -1;
    const placed = oGrid && oIndex >= 0 ? oGrid.openings[oIndex]! : null;
    if (placed && oGrid) {
      const spec = FIXTURE_CATALOG.assets.find((a) => a.id === OPENING_IDS[placed.kind]);
      return (
        <SelectShell testid="opening-panel" title={spec?.name ?? ''} icon="door" group="trm">
          <div style="color:var(--ink-2);font-size:12px">{tFormat('inspector.inTerminal', { id: term.id })}</div>
          <div data-testid="opening-width">{tFormat('inspector.openingWidth', { m: spec?.nominalOpeningM ?? 0 })}</div>
          {!isWindowKind(placed.kind) && <div data-testid="opening-clear">{tFormat('inspector.openingClear', { m: spec?.clearM ?? 0 })}</div>}
          {!isWindowKind(placed.kind) && <div data-testid="opening-swing">{tFormat('inspector.openingSwing', { dir: tDynamic(`inspector.dir.${swingToward(oGrid, placed)}`) })}</div>}
          <button
            data-testid="opening-flip-button"
            style="margin-top:8px"
            onClick={() => send({ type: 'terminalBuild', building: oGrid.id, ox: oGrid.ox, oy: oGrid.oy, headingDeg: oGrid.headingDeg, edit: flipEdit(placed) })}
          >
            {t('inspector.openingFlip')}
          </button>
          <button data-testid="show-terminal" style="margin-top:8px;margin-left:6px" onClick={() => useToolStore.getState().set({ openingPick: null })}>
            {t('inspector.showTerminal')}
          </button>
        </SelectShell>
      );
    }
    // A picked fixture or prop is the selection on its own (T88): the panel is titled with the item and names the
    // terminal under it, and Show terminal returns to the building.
    const showTerminal = (): void => useToolStore.getState().set({ fixturePick: null, propPick: null, queueLinePick: null, openingPick: null, pickAt: null });
    if (qPick && !pick && !pp && target) {
      return (
        <SelectShell testid="item-panel" title={target.name} icon="fixture" group="trm">
          <div style="color:var(--ink-2);font-size:12px">{tFormat('inspector.inTerminal', { id: term.id })}</div>
          <div data-testid="queue-line-block">{itemBlock}</div>
          <button data-testid="show-terminal" style="margin-top:8px" onClick={showTerminal}>
            {t('inspector.showTerminal')}
          </button>
        </SelectShell>
      );
    }
    const transition = pick && grid && cell >= 0 && fixtureName !== null ? transitionOf(fixtureName, grid.fixtureMode[cell] ?? 0) : null;
    if ((pick && grid && cell >= 0 && fixtureName !== null) || (pp && pGrid && picked)) {
      const title = picked ? (propSpec(picked.asset)?.name ?? picked.asset) : (fixtureLabelAt(grid!, cell, biz.fixtureNames) ?? tDynamic(`fixture.${fixtureId}`));
      return (
        <SelectShell testid="item-panel" title={title} icon="fixture" group="trm">
          <div style="color:var(--ink-2);font-size:12px">{tFormat('inspector.inTerminal', { id: term.id })}</div>
          {picked ? (
            <div data-testid="prop-block">{itemBlock}</div>
          ) : (
            pick &&
            grid &&
            fixtureName !== null && (
              <div data-testid="fixture-block">
                <FixtureRename key={`${grid.id}:${pick.x}:${pick.y}:${title}`} building={grid.id} x={pick.x} y={pick.y} name={title} send={send} />
                {transition && <div data-testid="fixture-transition">{tFormat('inspector.transition', { from: tDynamic(`zone.${transition.from}`), to: tDynamic(`zone.${transition.to}`) })}</div>}
                {fixtureName === 'securityExit' && <div data-testid="fixture-level">{tFormat('inspector.level', { n: grid.fixtureLevel[cell] })}</div>}
                <FixtureLevel grid={grid} cell={cell} name={fixtureName} send={send} />
                {itemBlock}
                {MODE_FIXTURE_NAMES.includes(fixtureName) && (
                  <div style="display:flex;gap:4px;margin-top:4px">
                    {[0, 1].map((m) => (
                      <button
                        key={m}
                        data-testid={`fixture-mode-${m}`}
                        aria-pressed={grid.fixtureMode[cell] === m}
                        onClick={() => send({ type: 'terminalBuild', building: grid.id, ox: grid.ox, oy: grid.oy, headingDeg: grid.headingDeg, edit: { op: 'mode', x0: pick.x, y0: pick.y, x1: pick.x + 1, y1: pick.y + 1, variant: m } })}
                      >
                        {tDynamic(fixtureName === 'security' ? `opt.use.${m}` : `opt.mode.${m}`)}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )
          )}
          <button data-testid="show-terminal" style="margin-top:8px" onClick={showTerminal}>
            {t('inspector.showTerminal')}
          </button>
        </SelectShell>
      );
    }
    return (
      <SelectShell testid="terminal-panel" title={`${t('inspector.terminal')} ${term.id}`} icon="terminal" group="trm">
        <div>{tFormat('terminal.summary', { cells: term.cells, area: term.cells * 4 })}</div>
        <div>{tFormat('terminal.arrivals', { n: biz.arrDay[0] ?? 0 })}</div>
        <div>{tFormat('terminal.leased', { n: term.leased })}</div>
        {term.janitor.rooms > 0 && <div data-testid="terminal-janitor">{tFormat('terminal.janitor', { n: term.janitor.rooms, cleaners: term.janitor.cleaners })}</div>}
        {term.janitor.misplaced > 0 && (
          <div data-testid="terminal-janitor-misplaced" style="color:var(--warn, var(--bad));font-size:12px">
            {tFormat('terminal.janitorMisplaced', { n: term.janitor.misplaced })}
          </div>
        )}
        {rows
          .filter((r) => term.counts[r.key] > 0)
          .map((r) => (
            <div key={r.key} style="display:flex;justify-content:space-between">
              <span>{tDynamic(`fixture.${r.id}`)}</span>
              <span data-testid={`count-${r.key}`}>{term.counts[r.key]}</span>
            </div>
          ))}
        {zoneIssueKeys.map((k) => (
          <div key={k} data-testid={`zone-issue-${k}`} style="color:var(--warn, var(--bad));font-size:12px">
            {tDynamic(`ready.${k}`)}
          </div>
        ))}
        <div style="margin-top:4px;color:var(--ink-2);font-size:12px">{t('inspector.terminalHint')}</div>
        <button
          data-testid="demolish" class="btn br sm"
          style="margin-top:8px"
          onClick={() => {
            const g = grids.find((x) => x.id === id);
            if (g) askDemolish(terminalDemolish(g, () => useToolStore.getState().set({ selection: null })));
          }}
        >
          {t('inspector.demolishTerminal')}
        </button>
      </SelectShell>
    );
  }
  if (kind === 'building') {
    const b = af.buildings?.find((x) => x.id === id);
    if (!b) return null;
    const m3 = (l: number): string => formatNumber(Math.round(l / 1000));
    return (
      <SelectShell testid="object-panel" title={tDynamic(`building.${b.kind}`)} icon="stand" group="ops">
        <div data-testid="building-upkeep">{tFormat('inspector.upkeep', { cost: formatMoney(Math.round(b.cost * GROUND.buildingUpkeepShare)) })}</div>
        {b.kind === 'fire' && (
          <>
            <div data-testid="fire-vehicles">{tFormat('inspector.fireVehicles', { n: b.fireVehicles ?? 0, max: GROUND.fire.maxVehicles, cat: stationCategory(b) })}</div>
            <div data-testid="fire-airport">{tFormat('inspector.fireAirport', { cat: biz?.fireCategory ?? 0 })}</div>
            {(biz?.fireGraceDays ?? 0) > 0 && <div style="color: var(--warn-text)">{tFormat('inspector.fireGrace', { days: biz?.fireGraceDays ?? 0 })}</div>}
            <button data-testid="fire-buy" disabled={(b.fireVehicles ?? 0) >= GROUND.fire.maxVehicles} onClick={() => send({ type: 'buyFireVehicle', id })}>
              {tFormat('inspector.fireBuy', { cost: formatMoney(GROUND.fire.vehicleCost) })}
            </button>
          </>
        )}
        {b.kind === 'fuelFarm' && <div data-testid="fuel-stock">{tFormat('inspector.fuelStock', { stock: m3(biz?.fuelStockL ?? 0), cap: m3(biz?.fuelCapacityL ?? 0), inbound: m3(biz?.fuelInboundL ?? 0) })}</div>}
        {b.kind === 'catering' && <div>{tFormat('inspector.cateringTrucks', { n: GROUND.catering.trucks })}</div>}
        {(b.kind === 'staff' || b.kind === 'cleaning' || b.kind === 'workshop') && <div style="color:var(--ink-2);font-size:11px">{t('inspector.buildingLater')}</div>}
        <button
          data-testid="demolish" class="btn br sm"
          style="margin-top:6px"
          onClick={() => {
            const r = objectDemolish(af, 'building', id, () => useToolStore.getState().set({ selection: null }));
            if (r) askDemolish(r);
          }}
        >
          {t('inspector.demolish')}
        </button>
      </SelectShell>
    );
  }
  if (kind === 'road' || kind === 'depot') {
    const road = kind === 'road' ? af.roads?.find((x) => x.id === id) : undefined;
    const depot = kind === 'depot' ? af.depots?.find((x) => x.id === id) : undefined;
    if (!road && !depot) return null;
    const owned = (biz?.fleet ?? []).reduce((a, b) => a + b, 0);
    const reached = standsReached(af).filter((r) => r).length;
    return (
      <SelectShell testid="object-panel" title={t(road ? 'inspector.road' : 'inspector.depot')} icon="taxiway" group="ops">
        {road && <div data-testid="road-length">{tFormat('inspector.roadLength', { len: Math.round(polylineLength(road.points)) })}</div>}
        {depot && <div data-testid="depot-fleet">{tFormat('inspector.depotFleet', { owned, capacity: (af.depots?.length ?? 0) * GROUND.depot.capacity })}</div>}
        <div data-testid="road-stands">{tFormat('inspector.depotStands', { n: reached, total: af.stands.length })}</div>
        <button
          data-testid="demolish" class="btn br sm"
          style="margin-top:6px"
          onClick={() => {
            const r = objectDemolish(af, kind, id, () => useToolStore.getState().set({ selection: null }));
            if (r) askDemolish(r);
          }}
        >
          {t('inspector.demolish')}
        </button>
      </SelectShell>
    );
  }
  if (kind === 'tower') {
    const tw = af.towers?.find((x) => x.id === id);
    if (!tw) return null;
    const max = BUSINESS.tower.levels.length;
    const queue = biz?.atcQueue ?? 0;
    const outrankedBy = biz?.towerLevel ?? 0;
    const cap = runwayCapOf(tw.level);
    return (
      <SelectShell testid="object-panel" title={tFormat('inspector.title', { kind: t('inspector.tower'), name: '' }).trim()} icon="tower" group="ops">
        <div data-testid="tower-level">
          {t('inspector.towerLevel')}: {tFormat('inspector.towerLevelValue', { level: tw.level, max })}
        </div>
        {outrankedBy > tw.level && <div style="color:var(--ink-2);font-size:11px">{tFormat('inspector.towerOutranked', { level: outrankedBy })}</div>}
        <div data-testid="tower-budget">
          {t('inspector.towerBudget')}: {movementsPerHour(tw.level)}
        </div>
        <div data-testid="tower-runways">
          {t('inspector.towerRunways')}: {cap === -1 ? t('inspector.unlimited') : cap}
        </div>
        <div data-testid="tower-queue" style={queue > 0 ? 'color: var(--warn-text)' : undefined}>
          {t('inspector.towerQueue')}: {queue}
        </div>
        <div style="display:flex;gap:6px;margin-top:6px">
          <button data-testid="tower-upgrade" disabled={tw.level >= max} onClick={() => send({ type: 'upgradeTower', id })}>
            {tFormat('inspector.towerUpgrade', { cost: formatMoney(BUSINESS.tower.upgradeCost) })}
          </button>
          <button
            data-testid="demolish" class="btn br sm"
            onClick={() => {
              const r = objectDemolish(af, 'tower', id, () => useToolStore.getState().set({ selection: null }));
              if (r) askDemolish(r);
            }}
          >
            {t('inspector.demolish')}
          </button>
        </div>
      </SelectShell>
    );
  }
  let hero: ComponentChildren;
  let stats: ComponentChildren;
  let body: ComponentChildren;
  let alerts: ComponentChildren;
  let upgrades: ComponentChildren = null;
  let name: string;
  const wear = (condition: number): ComponentChildren => (
    <AlertRow title={t('panel.alert.wear')} tone="info" value={`${Math.round(condition)}%`} progress={condition} testid="select-wear" />
  );
  if (kind === 'runway') {
    const r = af.runways.find((x) => x.id === id);
    if (!r) return null;
    name = `${r.nameA}/${r.nameB}`;
    const entries = af.entries.filter((e) => e.runwayId === r.id);
    const obs = af.obstacles?.find((o) => o.runwayId === r.id);
    // Usable approach per landing direction after the obstacle surfaces (docs/GAME_DESIGN.md section 6).
    const dirLine = (des: string, ap: typeof r.approach): string =>
      tFormat(ap === r.approach ? 'inspector.approachDir' : 'inspector.approachDirLimited', { des, approach: tDynamic(`approach.${ap}`) });
    hero = <Hero chip={name} status={r.works ? { label: t('panel.status.works'), tone: 'warn' } : { label: t('panel.status.open'), tone: 'good' }} subtitle={`${r.code}, ${tDynamic(`approach.${r.approach}`)}, ${String(r.headingDeg).padStart(3, '0')}°`} />;
    stats = (
      <StatGrid
        items={[
          { label: t('panel.stat.length'), value: formatNumber(r.lengthM), unit: 'm' },
          { label: t('panel.stat.width'), value: String(r.widthM), unit: 'm' },
          { label: t('panel.stat.strength'), value: tFormat('opt.pcr', { n: r.pcr }) },
          { label: t('panel.stat.surface'), value: tDynamic(`surface.${r.surface}`) },
          { label: t('panel.stat.holding'), value: String(af.holding.filter((h) => h.runwayId === r.id).length) },
        ]}
      />
    );
    body = (
      <>
        <div data-testid="runway-pads">
          {tFormat('inspector.turnPads', { a: padText(r.nameA, r.pads?.a), b: padText(r.nameB, r.pads?.b) })}
        </div>
        {(r.pads?.a || r.pads?.b) && (
          <div class="sp-actions" data-testid="runway-pad-remove">
            {(['a', 'b'] as const).map((end) => {
              if (!r.pads?.[end]) return null;
              return (
                <Button key={end} kind="secondary" size="sm" testid={`pad-remove-${end}`} onClick={() => send({ type: 'turnPad', runwayId: r.id, end, side: null })}>
                  {tFormat('inspector.removePad', { des: end === 'a' ? r.nameA : r.nameB })}
                </Button>
              );
            })}
          </div>
        )}
        <div class="opt-note">
          {entries.map((e, i) => {
            const tw = af.taxiways.find((x) => x.id === e.taxiwayId);
            return (
              <div key={i}>
                {tw?.name ?? ''}: {e.todaTowardB} m / {e.todaTowardA} m
              </div>
            );
          })}
        </div>
      </>
    );
    alerts = (
      <>
        {wear(r.condition)}
        {obs && (
          <div data-testid="runway-obstacles" style={obs.penetrations.length > 0 ? 'color: var(--warn-text)' : undefined}>
            <div>{dirLine(r.nameA, obs.approachA)}</div>
            <div>{dirLine(r.nameB, obs.approachB)}</div>
            {obs.penetrations.length > 0 && <div class="opt-note">{tFormat('inspector.obstacles', { n: obs.penetrations.length, m: obs.penetrations[0].byM })}</div>}
          </div>
        )}
      </>
    );
  } else if (kind === 'taxiway') {
    const x = af.taxiways.find((o) => o.id === id);
    if (!x) return null;
    name = x.name;
    hero = <Hero status={x.closed ? { label: t('inspector.closed'), tone: 'bad' } : x.works ? { label: t('panel.status.works'), tone: 'warn' } : { label: t('panel.status.open'), tone: 'good' }} subtitle={`${tDynamic(`tool.${x.kind}`)}, ${x.code}, ${x.widthM} m`} />;
    stats = (
      <StatGrid
        items={[
          { label: t('panel.stat.width'), value: String(x.widthM), unit: 'm' },
          { label: t('panel.stat.strength'), value: tFormat('opt.pcr', { n: x.pcr }) },
          { label: t('panel.stat.surface'), value: tDynamic(`surface.${x.surface}`) },
        ]}
      />
    );
    body = (
      <div class="sp-props">
        <div>{tFormat('inspector.maxCode', { n: x.maxCode })}</div>
        <label>
          <span class="clip">{t('inspector.oneWay')}</span>
          <input data-testid="prop-oneway" type="checkbox" checked={x.oneWay} onChange={(e) => send({ type: 'setTaxiwayProps', id, oneWay: (e.target as HTMLInputElement).checked })} />
        </label>
        <label>
          <span class="clip">{t('inspector.preferred')}</span>
          <select data-testid="prop-preferred" value={x.preferred ?? 0} onChange={(e) => send({ type: 'setTaxiwayProps', id, preferred: Number((e.target as HTMLSelectElement).value) })}>
            <option value={0}>{t('inspector.preferred.none')}</option>
            <option value={1}>{t('inspector.preferred.forward')}</option>
            <option value={-1}>{t('inspector.preferred.reverse')}</option>
          </select>
        </label>
        <label>
          <span class="clip">{t('inspector.closed')}</span>
          <input data-testid="prop-closed" type="checkbox" checked={x.closed} onChange={(e) => send({ type: 'setTaxiwayProps', id, closed: (e.target as HTMLInputElement).checked })} />
        </label>
        <label>
          <span class="clip">{t('opt.code')}</span>
          <select value={x.userMaxCode} onChange={(e) => send({ type: 'setTaxiwayProps', id, userMaxCode: (e.target as HTMLSelectElement).value as CodeLetter })}>
            {CODES.filter((c) => CODES.indexOf(c) <= CODES.indexOf(x.code)).map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span class="clip">{tFormat('inspector.speed', { n: x.speedKmh })}</span>
          <input type="range" min="5" max="80" step="5" value={x.speedKmh} onChange={(e) => send({ type: 'setTaxiwayProps', id, speedKmh: Number((e.target as HTMLInputElement).value) })} />
        </label>
      </div>
    );
    alerts = wear(x.condition);
  } else if (kind === 'apron') {
    const x = af.aprons.find((o) => o.id === id);
    if (!x) return null;
    name = x.name ?? String(x.id);
    hero = <Hero status={{ label: t('panel.status.open'), tone: 'good' }} subtitle={tDynamic('inspector.apron')} />;
    stats = (
      <StatGrid
        items={[
          { label: t('panel.stat.area'), value: formatNumber(Math.round(apronArea(x))), unit: 'm²', testid: 'apron-area' },
          { label: t('panel.stat.strength'), value: tFormat('opt.pcr', { n: x.pcr }) },
          { label: t('panel.stat.surface'), value: tDynamic(`surface.${x.surface}`) },
        ]}
      />
    );
    body = null;
    alerts = wear(x.condition);
  } else {
    const x = af.stands.find((o) => o.id === id);
    if (!x) return null;
    name = x.number;
    const lines = taxiLanes(af.taxiways, af.stands);
    // A pass through stand with a lead out is left forward, so it has no push back side (T72).
    const leavesForward = standFork(x, lines) !== null && standLeadOut(x, lines) !== null;
    const linked = biz?.standLinked[af.stands.indexOf(x)] === 1;
    hero = (
      <Hero
        chip={x.number}
        status={linked ? { label: t('panel.status.open'), tone: 'good' } : { label: t('panel.status.unlinked'), tone: 'warn' }}
        subtitle={tFormat('inspector.standInfo', { type: tDynamic(`standType.${x.type}`), size: tDynamic(`standSize.${x.size}`), surface: tDynamic(`surface.${x.surface}`) })}
      />
    );
    stats = (
      <StatGrid
        items={[
          { label: t('opt.standType'), value: tDynamic(`standType.${x.type}`) },
          { label: t('opt.standSize'), value: tDynamic(`menu.variant.${x.size}`) },
          { label: t('panel.stat.surface'), value: tDynamic(`surface.${x.surface}`) },
        ]}
      />
    );
    body = (
      <>
        {/* Types this stand cannot take, with the reason (docs/DESIGN_REVISION_2.md section 3.1). */}
        {AIRCRAFT.filter((a) => standRefusal(x, a) === 'surface').length > 0 && (
          <div class="opt-note" data-testid="stand-refused">
            {tFormat('inspector.standSurfaceRefused', { types: AIRCRAFT.filter((a) => standRefusal(x, a) === 'surface').map((a) => a.icaoType).join(', ') })}
          </div>
        )}
        <div>
          <div>{t('inspector.accepts')}</div>
          <AcceptToggles stand={x} send={send} />
        </div>
        {!leavesForward && (
          <label class="sp-props-row">
            <span class="clip">{t('inspector.pushback')}</span>
            <select data-testid="stand-pushback" value={x.pushback} onChange={(e) => send({ type: 'setStandProps', id: x.id, pushback: (e.target as HTMLSelectElement).value as PushbackDir })}>
              {(['auto', 'left', 'right'] as const).map((d) => (
                <option key={d} value={d}>
                  {tDynamic(`pushback.${d}`)}
                </option>
              ))}
            </select>
          </label>
        )}
      </>
    );
    // Connection states (docs/DESIGN_REVISION_4.md section 2.3): the taxiway lead in decides whether the stand can be booked.
    alerts = (
      <>
        <StandLink stand={x} linked={linked} />
        {af.clearanceBreaches?.includes(x.id) && (
          <div style="color: var(--warn-text)" data-testid="stand-clearance-breach">
            {t('inspector.stand.clearanceBreach')}
          </div>
        )}
        {x.type === 'contact' && biz?.standContact[af.stands.indexOf(x)] !== 1 && <div style="color: var(--warn-text)">{t('inspector.contactWarn')}</div>}
      </>
    );
    upgrades = <StandAccess stand={x} index={af.stands.indexOf(x)} send={send} />;
  }
  const canResurface = kind !== 'stand';
  const surfaceOf = (): { surface: Surface; pcr: number } | null => {
    if (kind === 'runway') return af.runways.find((x) => x.id === id) ?? null;
    if (kind === 'taxiway') return af.taxiways.find((x) => x.id === id) ?? null;
    if (kind === 'apron') return af.aprons.find((x) => x.id === id) ?? null;
    return null;
  };
  const cur = surfaceOf();
  const taxi = kind === 'taxiway' ? af.taxiways.find((o) => o.id === id) : undefined;
  const tiers = cur ? SURFACE_SPEC[cur.surface].pcrTiers : [];
  const tierIdx = cur ? Math.max(0, tiers.indexOf(cur.pcr)) : 0;
  return (
    <SelectShell testid="object-panel" title={tFormat('inspector.title', { kind: tDynamic(`inspector.${kind}`), name })} icon={kind === 'stand' ? 'stand' : kind === 'apron' ? 'apron' : kind === 'taxiway' ? 'taxiway' : 'runway'}>
      {hero}
      {stats}
      {body}
      <div class="sp-actions">
        {(kind === 'runway' || kind === 'taxiway') && (
          <Button kind="secondary" size="sm" testid="select-edit" onClick={() => useToolStore.getState().set({ editSel: selection })}>
            {t('inspector.edit')}
          </Button>
        )}
        {kind === 'runway' && (
          <Button
            kind="secondary"
            size="sm"
            testid="rw-extend"
            onClick={() => useToolStore.getState().set({ tool: 'runway', runwayMode: 'extend', category: 'runway', menuTab: 'build', menuOpen: true, selection: null, hint: null, problem: null })}
          >
            {t('inspector.extendEnd')}
          </Button>
        )}
        {taxi && <TaxiwayActions x={taxi} send={send} />}
        {canResurface && cur && (
          <Button
            kind="secondary"
            size="sm"
            testid="resurface"
            onClick={() => send({ type: 'resurface', kind: kind as 'runway' | 'taxiway' | 'apron', id, surface: cur.surface, tier: Math.min(tierIdx + (cur.pcr === tiers[tiers.length - 1] ? 0 : 1), tiers.length - 1) })}
          >
            {t('inspector.resurface')}
          </Button>
        )}
        <Button kind="secondary" size="sm" testid="select-close" onClick={closeSelection}>
          {t('sheet.close')}
        </Button>
        <Button
          kind="danger"
          size="sm"
          testid="demolish"
          onClick={() => {
            const r = objectDemolish(af, kind as 'runway' | 'taxiway' | 'apron' | 'stand', id, () => useToolStore.getState().set({ selection: null }));
            if (r) askDemolish(r);
          }}
        >
          {t('inspector.demolish')}
        </Button>
      </div>
      {alerts}
      {upgrades}
    </SelectShell>
  );
}
