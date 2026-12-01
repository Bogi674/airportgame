import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { dayIndex } from '@shared/business';
import pkg from '../../package.json';
import { useGameStore } from './stores/gameStore';
import { Settings } from './Settings';
import { Button, Clock, Panel, TitleBar } from './kit';
import { daySeconds, formatDate, formatTime } from './format';
import type { IconName } from './icons';
import { t, tFormat } from './strings';

interface Props {
  onResume(): void;
  onSave(): void;
  onSaveAs(name: string): void;
  onLoad(): void;
  onExport(): void;
  onExit(): void;
  autosave: boolean;
  onAutosave(on: boolean): void;
  saved: boolean;
  /** Game tick of the latest autosave, or null when there was none yet. */
  lastAutoTick: number | null;
  /** The name Save as offers first. */
  defaultName: string;
}

const ROW_STYLE = 'width:100%;height:40px;justify-content:flex-start;gap:12px;padding:0 14px;font-size:var(--fs-md)';
const FOCUSABLE = 'button:not(:disabled), input, select, [href], [tabindex]:not([tabindex="-1"])';

/** One 40 px menu row: icon, label and, when the key really works, its shortcut on the right. */
function Row(props: { icon: IconName; kind?: 'primary' | 'secondary'; testid: string; onClick: () => void; danger?: boolean; children: ComponentChildren; keys?: string }) {
  return (
    <Button kind={props.kind ?? 'secondary'} icon={props.icon} testid={props.testid} onClick={props.onClick} style={props.danger ? `${ROW_STYLE};color:var(--bad-text)` : ROW_STYLE}>
      <span class="clip" style="flex:1;text-align:left">{props.children}</span>
      {props.keys && <span style="font-size:var(--fs-xs);opacity:.8">{props.keys}</span>}
    </Button>
  );
}

/**
 * Pause menu (UI revision 6 section 5.9): clock well, resume, save into the current slot, save as a new named slot,
 * load, settings, export and exit. Help and Controls are left out until those screens exist.
 */
export function PauseMenu({ onResume, onSave, onSaveAs, onLoad, onExport, onExit, autosave, onAutosave, saved, lastAutoTick, defaultName }: Props) {
  const open = useGameStore((s) => s.pauseOpen);
  const tick = useGameStore((s) => s.tick);
  const airportName = useGameStore((s) => s.game.airport.name);
  const [view, setView] = useState<'main' | 'saveAs' | 'settings'>('main');
  const [name, setName] = useState('');
  const dialog = useRef<HTMLDivElement>(null);

  // Focus moves into the modal when it opens or switches view: the first control, which is Resume on the main view.
  useEffect(() => {
    if (open) dialog.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
  }, [open, view]);

  // Focus returns to whatever held it before the menu opened.
  useEffect(() => {
    if (!open) return;
    const before = document.activeElement as HTMLElement | null;
    return () => before?.focus?.();
  }, [open]);

  if (!open) return null;

  /** Keeps Tab inside the modal, and lets Escape step back out of the save name form. */
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && view === 'saveAs') {
      e.stopPropagation();
      setView('main');
      return;
    }
    if (e.key !== 'Tab' || !dialog.current) return;
    const items = Array.from(dialog.current.querySelectorAll<HTMLElement>(FOCUSABLE));
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || !dialog.current.contains(active))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || !dialog.current.contains(active))) {
      e.preventDefault();
      first.focus();
    }
  };

  const autoText =
    lastAutoTick === null
      ? t('pause.noAutosave')
      : dayIndex(lastAutoTick) === dayIndex(tick)
        ? tFormat('pause.lastAutoToday', { time: formatTime(lastAutoTick) })
        : tFormat('pause.lastAutoDay', { time: formatTime(lastAutoTick), n: dayIndex(lastAutoTick) });

  return (
    <div data-testid="pause-menu" style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:color-mix(in srgb,var(--ink) 40%,transparent);z-index:40;padding:16px;box-sizing:border-box">
      <div ref={dialog} onKeyDown={onKeyDown} style={`width:${view === 'settings' ? 'min(460px,100%)' : 'min(360px,100%)'};max-height:100%;display:flex`}>
        <Panel win modal role="dialog" label={t('pause.title')} style="width:100%;display:flex;flex-direction:column;max-height:100%;overflow:hidden">
          <TitleBar group="air" icon="menu" title={view === 'settings' ? t('pause.settings') : t('pause.title')} onClose={onResume} closeLabel={t('pause.resume')} />
          <div style="display:flex;flex-direction:column;gap:10px;padding:16px;min-height:0;overflow-y:auto">
            {view === 'main' && (
              <>
                <div class="well" data-testid="pause-clock" style="display:flex;align-items:center;gap:14px;padding:12px 14px">
                  <Clock seconds={daySeconds(tick)} size={52} still />
                  <div style="min-width:0;display:flex;flex-direction:column;gap:2px">
                    <b class="num" style="font:800 var(--fs-2xl) var(--font-ui)">{formatTime(tick)}</b>
                    <span class="clip" style="font-size:var(--fs-md);color:var(--ink-2)">
                      {formatDate(tick)}, {airportName}
                    </span>
                  </div>
                </div>
                <Row kind="primary" icon="play" testid="pause-resume" onClick={onResume} keys={t('pause.shortcutResume')}>
                  {t('pause.resume')}
                </Row>
                <Row icon="save" testid="pause-save" onClick={onSave} keys="Ctrl S">
                  {t('pause.save')}
                </Row>
                <div style="display:flex;gap:8px">
                  <Button
                    kind="secondary"
                    size="sm"
                    testid="pause-save-as"
                    style="flex:1"
                    onClick={() => {
                      setName(defaultName);
                      setView('saveAs');
                    }}
                  >
                    {t('pause.saveAs')}
                  </Button>
                  <Button kind="secondary" size="sm" testid="pause-export" style="flex:1" onClick={onExport}>
                    {t('pause.export')}
                  </Button>
                </div>
                <Row icon="folder" testid="pause-load" onClick={onLoad}>
                  {t('pause.load')}
                </Row>
                <Row icon="settings" testid="pause-settings" onClick={() => setView('settings')}>
                  {t('pause.settings')}
                </Row>
                <Row icon="exit" testid="pause-exit" onClick={onExit} danger>
                  {t('pause.exit')}
                </Row>
              </>
            )}
            {view === 'saveAs' && (
              <form
                style="display:flex;flex-direction:column;gap:10px"
                onSubmit={(e) => {
                  e.preventDefault();
                  const n = name.trim();
                  if (!n) return;
                  onSaveAs(n);
                  setView('main');
                }}
              >
                <label style="display:flex;flex-direction:column;gap:4px;font-size:var(--fs-md);color:var(--ink-2)">
                  {t('save.nameLabel')}
                  <input data-testid="save-as-name" value={name} maxLength={60} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
                </label>
                <div style="display:flex;gap:8px;justify-content:flex-end">
                  <Button kind="secondary" onClick={() => setView('main')}>
                    {t('menu.back')}
                  </Button>
                  <button type="submit" class="btn bb" data-testid="save-as-confirm">
                    {t('pause.saveAsConfirm')}
                  </button>
                </div>
              </form>
            )}
            {view === 'settings' && <Settings autosave={autosave} onAutosave={onAutosave} onBack={() => setView('main')} />}
            {saved && (
              <div role="status" style="color:var(--good-text);font-size:var(--fs-md)">
                {t('pause.saved')}
              </div>
            )}
            {view === 'main' && (
              <div style="display:flex;justify-content:space-between;gap:8px;padding-top:6px;font-size:var(--fs-md);color:var(--ink-2)">
                <span class="clip" data-testid="pause-autosave">{autoText}</span>
                <span class="num" style="flex:none">{tFormat('pause.version', { v: pkg.version })}</span>
              </div>
            )}
          </div>
        </Panel>
      </div>
    </div>
  );
}
