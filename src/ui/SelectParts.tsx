import type { ComponentChildren } from 'preact';
import { Icon, type IconName } from './icons';
import { LedBoard, Panel, Stat, TitleBar, type Group } from './kit';
import { useToolStore } from './stores/toolStore';
import { t } from './strings';
import './panel.css';

/** Leaves the Select mode: the object is deselected together with any item picked inside a terminal. */
export function closeSelection(): void {
  useToolStore.getState().set({ selection: null, editSel: null, fixturePick: null, propPick: null, openingPick: null, queueLinePick: null, pickAt: null });
}

/** Window of the right panel in Select mode (UI revision 6 section 5.6): a group colored title bar, a scrolling body. */
export function SelectShell(props: { testid: string; title: string; icon: IconName; group?: Group; children: ComponentChildren }) {
  return (
    <Panel class="z-right rp sp" testid={props.testid} role="region" label={props.title}>
      <TitleBar group={props.group ?? 'air'} icon={props.icon} title={props.title} onClose={closeSelection} closeLabel={t('sheet.close')} />
      <div class="pn-body sp-body">{props.children}</div>
    </Panel>
  );
}

/** Hero row: an LED chip with the designator when the object has one, a status pill and a one line subtitle. */
export function Hero(props: { chip?: string; status: { label: string; tone: 'good' | 'warn' | 'bad' }; subtitle: string }) {
  return (
    <div class="sp-hero">
      {props.chip && <LedBoard chip size={15} lines={[[{ text: props.chip, lit: true }]]} />}
      <div class="sp-hero-text">
        <span class={`sp-pill ${props.status.tone}`} data-testid="select-status">
          {props.status.label}
        </span>
        <span class="sp-sub clip" data-testid="select-subtitle" title={props.subtitle}>
          {props.subtitle}
        </span>
      </div>
    </div>
  );
}

/** Properties as a three column stat grid. */
export function StatGrid({ items }: { items: { label: string; value: string; unit?: string; testid?: string }[] }) {
  return (
    <div class="sp-stats">
      {items.map((x) => (
        <Stat key={x.label} label={x.label} value={x.value} unit={x.unit} testid={x.testid} />
      ))}
    </div>
  );
}

/** Alert row: an icon and a title, an optional value with a progress bar under them, and a note. */
export function AlertRow(props: { title: string; tone: 'warn' | 'bad' | 'info'; value?: string; progress?: number; note?: string; testid?: string }) {
  return (
    <div class={`sp-alert ${props.tone}`} data-testid={props.testid}>
      <div class="sp-alert-head">
        <Icon name={props.tone === 'info' ? 'check' : 'warning'} size={14} />
        <span class="clip">{props.title}</span>
        {props.value && <b class="num">{props.value}</b>}
      </div>
      {props.progress !== undefined && (
        <div class="sp-bar" role="progressbar" aria-valuenow={Math.round(props.progress)} aria-valuemin={0} aria-valuemax={100}>
          <span style={`width:${Math.max(0, Math.min(100, props.progress))}%`} />
        </div>
      )}
      {props.note && <div class="sp-alert-note">{props.note}</div>}
    </div>
  );
}
