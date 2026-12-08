import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import type { AirportIdentity, GameMode } from '@shared/protocol';
import { PRESETS, SEASONS, WIND_BINS, type Preset, type SitePayload } from '@shared/site';
import { BRAND_COLORS, brandReadable, codesFor, onBrandColor } from './airportIdentity';
import { SitePreview } from './SitePreview';
import { t, tDynamic, tFormat } from './strings';
import { formatMoneyShort } from './format';
import { Button, Chevron, Segmented, Stat, Switch } from './kit';
import { Icon, type IconName } from './icons';
import './wizard.css';

const FOCUSABLE = 'button:not(:disabled), input, select, [href], [tabindex]:not([tabindex="-1"])';
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const DEFAULT_SEED = 'GOLDEN-0001';
const BRAND_SWATCHES = BRAND_COLORS.slice(0, 7);

function randomSeed(): string {
  // UI only, so Math.random is fine here. The sim never sees it.
  let s = '';
  for (let i = 0; i < 4; i++) s += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  return `${s}-${Math.floor(1000 + Math.random() * 9000)}`;
}

/** A default airport name from the seed: its letters before the dash, then the suffix. */
function defaultName(seed: string): string {
  const head = (seed.split('-')[0] ?? seed).replace(/[^A-Za-z]/g, '');
  const word = head.length > 0 ? head[0]!.toUpperCase() + head.slice(1).toLowerCase() : 'Field';
  return `${word} ${t('menu.airportSuffix')}`;
}

interface SiteFacts {
  ownedHa: number;
  forSale: number;
  windDeg: number;
  windKt: number;
  elevationM: number;
}

/** The four numbers of the site report, read from the previewed site. */
function siteFacts(site: SitePayload): SiteFacts {
  let ownedHa = 0;
  for (const id of site.startParcels) ownedHa += site.parcelAreaHa[id] ?? 0;
  let best = 0;
  let bestFreq = -1;
  for (let b = 0; b < WIND_BINS; b++) {
    let f = 0;
    for (let s = 0; s < SEASONS; s++) f += site.windFreq[s * WIND_BINS + b] ?? 0;
    if (f > bestFreq) {
      bestFreq = f;
      best = b;
    }
  }
  let kt = 0;
  for (let s = 0; s < SEASONS; s++) kt += site.windMeanKt[s * WIND_BINS + best] ?? 0;
  let sum = 0;
  let n = 0;
  for (let i = 0; i < site.heights.length; i += 8) {
    sum += site.heights[i] ?? 0;
    n++;
  }
  return {
    ownedHa: Math.round(ownedHa),
    forSale: Math.max(0, site.parcelCount - site.startParcels.length),
    windDeg: Math.round((best * 360) / WIND_BINS),
    windKt: Math.round(kt / SEASONS),
    elevationM: n > 0 ? Math.round(sum / n) : 0,
  };
}

/** A card of the wizard: a framed block with a heading. */
function Card(props: { title: ComponentChildren; children: ComponentChildren; class?: string; aside?: ComponentChildren }) {
  return (
    <section class={`wz-card${props.class ? ` ${props.class}` : ''}`}>
      <header class="wz-card-h">
        <h3>{props.title}</h3>
        {props.aside}
      </header>
      {props.children}
    </section>
  );
}

function LaterChip() {
  return <span class="wz-later">{t('wiz.later')}</span>;
}

function Stepper({ step, go }: { step: 1 | 2 | 3; go(s: 1 | 2 | 3): void }) {
  const stops: { n: 1 | 2 | 3; label: string }[] = [
    { n: 1, label: t('wiz.stepSite') },
    { n: 2, label: t('wiz.stepRules') },
    { n: 3, label: t('wiz.stepAirport') },
  ];
  const progress = ((step - 1) / 2) * 100;
  return (
    <nav class="wz-stepper" aria-label={tFormat('wiz.stepOf', { n: step })}>
      <div class="wz-track">
        <span class="wz-line" />
        <span class="wz-line fill" style={`width:${progress}%`} />
        {step < 3 && (
          <span class="wz-plane" style={`left:${progress}%`} aria-hidden="true">
            <Icon name="plane" size={20} />
          </span>
        )}
        {stops.map((s) => (
          <button key={s.n} class={`wz-stop${s.n < step ? ' done' : ''}${s.n === step ? ' cur' : ''}`} style={`left:${((s.n - 1) / 2) * 100}%`} aria-current={s.n === step ? 'step' : undefined} data-testid={`wizard-stop-${s.n}`} onClick={() => go(s.n)}>
            <span class="wz-dot">{s.n < step ? <Icon name="check" size={14} /> : s.n}</span>
            <span class="wz-stop-l">{s.label}</span>
          </button>
        ))}
      </div>
    </nav>
  );
}

interface Props {
  initialMode: GameMode;
  preview: SitePayload | null;
  onPreview(seed: string, preset: Preset): void;
  onStart(seed: string, preset: Preset, mode: GameMode, airport: AirportIdentity): void;
  onClose(): void;
}

/** The three step new career window (R6-10): site, rules, airport. Start is always enabled and uses the defaults of untouched steps. */
export function Wizard({ initialMode, preview, onPreview, onStart, onClose }: Props) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [mode, setMode] = useState<GameMode>(initialMode);
  const [seed, setSeed] = useState(DEFAULT_SEED);
  const [preset, setPreset] = useState<Preset>('flatCoastal');
  const [name, setName] = useState(defaultName(DEFAULT_SEED));
  const [nameEdited, setNameEdited] = useState(false);
  const [codes, setCodes] = useState(codesFor(defaultName(DEFAULT_SEED)));
  const [codesEdited, setCodesEdited] = useState(false);
  const [color, setColor] = useState<string>(BRAND_COLORS[0]);
  const [copied, setCopied] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const first = useRef(true);

  const effSeed = seed.trim() || DEFAULT_SEED;
  useEffect(() => {
    onPreview(effSeed, preset);
  }, [effSeed, preset]);
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  // The first control takes focus when the window opens. A step change moves it to the step body, because the button that had it is gone.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      dialog.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    } else bodyRef.current?.focus();
  }, [step]);
  // Tab stays inside the window, as in the pause menu.
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key !== 'Tab' || !dialog.current) return;
    const items = Array.from(dialog.current.querySelectorAll<HTMLElement>(FOCUSABLE));
    const firstItem = items[0];
    const lastItem = items[items.length - 1];
    if (!firstItem || !lastItem) return;
    const active = document.activeElement;
    const outside = !dialog.current.contains(active) || active === bodyRef.current;
    if (e.shiftKey && (active === firstItem || outside)) {
      e.preventDefault();
      lastItem.focus();
    } else if (!e.shiftKey && (active === lastItem || outside)) {
      e.preventDefault();
      firstItem.focus();
    }
  };

  const changeSeed = (v: string): void => {
    setSeed(v);
    setCopied(false);
    if (!nameEdited) {
      const n = defaultName(v);
      setName(n);
      if (!codesEdited) setCodes(codesFor(n));
    }
  };
  const copy = (): void => {
    void navigator.clipboard?.writeText(effSeed).then(() => setCopied(true));
  };
  const start = (): void => onStart(effSeed, preset, mode, { name: name.trim() || defaultName(effSeed), iata: codes.iata, icao: codes.icao, color });
  const site = preview && preview.seed === effSeed && preview.preset === preset ? preview : null;
  const facts = site ? siteFacts(site) : null;
  const dash = '-';
  const sandbox = mode === 'sandbox';
  const iata = codes.iata || dash;

  const difficulties = [
    { key: 'Relaxed', level: 1, def: false },
    { key: 'Standard', level: 2, def: true },
    { key: 'Demanding', level: 3, def: false },
  ] as const;
  const rules = [
    { key: 'Curfew', on: false },
    { key: 'Wind', on: false },
    { key: 'Build', on: false },
    { key: 'Events', on: false },
    { key: 'Tutorial', on: false },
  ] as const;
  const logos: { icon: IconName; label: string }[] = [
    { icon: 'plane', label: t('wiz.logoPlane') },
    { icon: 'tower', label: t('wiz.logoTower') },
    { icon: 'runway', label: t('wiz.logoRunway') },
    { icon: 'map', label: t('wiz.logoGlobe') },
  ];
  const seasons = [
    { key: 'Spring', icon: 'sun' },
    { key: 'Summer', icon: 'sun' },
    { key: 'Autumn', icon: 'cloud' },
    { key: 'Winter', icon: 'rain' },
  ] as const;

  const title = t(sandbox ? 'menu.newSandboxTitle' : 'menu.newCareerTitle');
  return (
    <div class="pn win wz" ref={dialog} data-testid="wizard" role="dialog" aria-modal="true" aria-label={title} onKeyDown={onKeyDown}>
      <div class="tbar g-air">
        <span class="tbar-ic">
          <Icon name="terminal" size={15} />
        </span>
        <span class="tbar-t">
          <b>{title}</b>
          <span class="wz-stepof">{tFormat('wiz.stepOf', { n: step })}</span>
        </span>
        <button class="xb" aria-label={t('wiz.close')} title={t('wiz.close')} data-testid="wizard-close" onClick={onClose}>
          <Icon name="close" size={14} />
        </button>
      </div>
      <Stepper step={step} go={setStep} />
      <div class={`wz-body s${step}`} ref={bodyRef} tabIndex={-1}>
        {step === 1 && (
          <>
            <div class="wz-col">
              <Card title={t('wiz.seedTitle')}>
                <div class="wz-row">
                  <input class="wz-input mono" aria-label={t('site.seed')} data-testid="seed" value={seed} onInput={(e) => changeSeed((e.target as HTMLInputElement).value)} />
                  <Button kind="secondary" testid="seed-shuffle" onClick={() => changeSeed(randomSeed())}>
                    {t('site.shuffle')}
                  </Button>
                </div>
                <div class="wz-share">
                  <span class="clip">{tFormat('wiz.shareCode', { code: effSeed })}</span>
                  <button class="wz-link" data-testid="seed-copy" onClick={copy}>
                    {t(copied ? 'wiz.copied' : 'wiz.copy')}
                  </button>
                </div>
              </Card>
              <Card title={t('wiz.terrain')}>
                <div class="wz-presets">
                  {PRESETS.map((p) => (
                    <button key={p} class="wz-preset" data-testid={`preset-${p}`} aria-pressed={preset === p} onClick={() => setPreset(p)}>
                      <span class={`wz-strip ${p}`} aria-hidden="true" />
                      <span class="wz-preset-t">
                        <b>{tDynamic(`site.preset.${p}`)}</b>
                        {preset === p && (
                          <span class="wz-check" aria-hidden="true">
                            <Icon name="check" size={12} />
                          </span>
                        )}
                      </span>
                      <span class="wz-preset-d">{tDynamic(`wiz.blurb.${p}`)}</span>
                    </button>
                  ))}
                </div>
              </Card>
              <Card title={t('wiz.report')}>
                <div class="wz-wells" data-testid="site-report">
                  <div class="well">
                    <Stat label={t('wiz.ownedLand')} value={facts ? tFormat('wiz.ownedValue', { ha: facts.ownedHa }) : dash} />
                  </div>
                  <div class="well">
                    <Stat label={t('wiz.parcelsSale')} value={facts ? facts.forSale : dash} />
                  </div>
                  <div class="well">
                    <Stat label={t('wiz.prevailingWind')} value={facts ? tFormat('wiz.windValue', { deg: String(facts.windDeg).padStart(3, '0'), kt: facts.windKt }) : dash} />
                  </div>
                  <div class="well">
                    <Stat label={t('wiz.elevation')} value={facts ? tFormat('wiz.elevationValue', { m: facts.elevationM }) : dash} />
                  </div>
                </div>
              </Card>
            </div>
            <div class="wz-col">
              <Card class="wz-fill" title={t('wiz.previewTitle')} aside={<span class="wz-sub">{t('wiz.previewSub')}</span>}>
                <div class="wz-stage">
                  <SitePreview site={site} />
                  {!site && <span class="wz-loading">{t('wiz.previewLoading')}</span>}
                </div>
                <div class="wz-legend">
                  {site && <span class="wz-pill">{tFormat('wiz.idealHeading', { deg: String(Math.round(site.idealHeadingDeg) % 360).padStart(3, '0') })}</span>}
                  <span class="wz-pill">
                    <i class="wz-key owned" />
                    {t('wiz.legendOwned')}
                  </span>
                  <span class="wz-pill">
                    <i class="wz-key wind" />
                    {t('wiz.legendWind')}
                  </span>
                  <span class="wz-pill">
                    <i class="wz-key runway" />
                    {t('wiz.legendRunway')}
                  </span>
                </div>
              </Card>
            </div>
          </>
        )}
        {step === 2 && (
          <>
            <div class="wz-col">
              <Card title={t('wiz.difficulty')} aside={<Segmented label={t('wiz.mode')} testid="mode" value={mode} onChange={setMode} options={[{ value: 'career', label: t('wiz.modeCareer') }, { value: 'sandbox', label: t('wiz.modeSandbox') }]} />}>
                <div class="wz-diffs">
                  {difficulties.map((d) => (
                    <button key={d.key} class="wz-diff" aria-pressed={d.def} disabled title={t('wiz.later')} data-testid={`difficulty-${d.key.toLowerCase()}`}>
                      <span class="wz-diff-t">
                        <b>{tDynamic(`wiz.diff${d.key}`)}</b>
                        {d.def && <span class="wz-default">{t('wiz.default')}</span>}
                      </span>
                      <span class="wz-diff-d">{tDynamic(`wiz.diff${d.key}Sub`)}</span>
                      <span class="wz-meter" aria-hidden="true">
                        {[1, 2, 3].map((i) => (
                          <i key={i} class={i <= d.level ? 'on' : ''} />
                        ))}
                      </span>
                      <LaterChip />
                    </button>
                  ))}
                </div>
              </Card>
              <Card title={t('wiz.rules')}>
                <ul class="wz-rules">
                  {rules.map((r) => (
                    <li key={r.key}>
                      <span class="wz-rule-t">
                        <b>{tDynamic(`wiz.rule${r.key}`)}</b>
                        <span>{tDynamic(`wiz.rule${r.key}Sub`)}</span>
                      </span>
                      <LaterChip />
                      <Switch on={r.on} disabled label={tDynamic(`wiz.rule${r.key}`)} testid={`rule-${r.key.toLowerCase()}`} />
                    </li>
                  ))}
                </ul>
              </Card>
            </div>
            <div class="wz-col">
              <section class="pn win wz-pass" data-testid="career-pass" aria-label={t(sandbox ? 'wiz.passSandbox' : 'wiz.passCareer')}>
                <div class="tbar g-air">
                  <span class="tbar-ic">
                    <Icon name="reports" size={15} />
                  </span>
                  <span class="tbar-t">{t(sandbox ? 'wiz.passSandbox' : 'wiz.passCareer')}</span>
                </div>
                <div class="wz-pass-body">
                  <div class="wz-pass-route">
                    <div>
                      <span class="cap">{t('wiz.passFrom')}</span>
                      <b>FLD</b>
                    </div>
                    <span class="wz-route-line" />
                    <Icon name="plane" size={18} />
                    <span class="wz-route-line" />
                    <div class="r">
                      <span class="cap clip" title={name}>
                        {name}
                      </span>
                      <b>{iata}</b>
                    </div>
                  </div>
                  <Stat label={t('wiz.passCash')} value={sandbox ? t('wiz.passUnlimited') : site ? formatMoneyShort(site.startCash) : dash} />
                  <div class="wz-pass-grid">
                    <Stat label={t('wiz.passSeed')} value={effSeed.replace('-', ' ')} />
                    <Stat label={t('wiz.passTerrain')} value={tDynamic(`site.preset.${preset}`)} />
                    <Stat label={t('wiz.passMode')} value={t(sandbox ? 'wiz.modeSandbox' : 'wiz.modeCareer')} />
                    <Stat label={t('wiz.passClass')} value={t('wiz.later')} />
                  </div>
                </div>
                <div class="mm-perf" aria-hidden="true" />
                <div class="mm-bars" aria-hidden="true" />
              </section>
            </div>
          </>
        )}
        {step === 3 && (
          <>
            <div class="wz-col">
              <Card title={t('wiz.identity')}>
                <input
                  class="wz-input"
                  aria-label={t('menu.airportName')}
                  data-testid="airport-name"
                  value={name}
                  maxLength={40}
                  onInput={(e) => {
                    const v = (e.target as HTMLInputElement).value;
                    setName(v);
                    setNameEdited(true);
                    if (!codesEdited) setCodes(codesFor(v));
                  }}
                />
                <div class="wz-codes">
                  <label>
                    <span>{t('menu.iata')}</span>
                    <input class="wz-input mono" data-testid="airport-iata" value={codes.iata} maxLength={3} onInput={(e) => { setCodes({ ...codes, iata: (e.target as HTMLInputElement).value.toUpperCase().replace(/[^A-Z]/g, '') }); setCodesEdited(true); }} />
                  </label>
                  <label>
                    <span>{t('menu.icao')}</span>
                    <input class="wz-input mono" data-testid="airport-icao" value={codes.icao} maxLength={4} onInput={(e) => { setCodes({ ...codes, icao: (e.target as HTMLInputElement).value.toUpperCase().replace(/[^A-Z]/g, '') }); setCodesEdited(true); }} />
                  </label>
                  <Button
                    kind="secondary"
                    icon="redo"
                    testid="codes-regenerate"
                    title={t('wiz.codesRegen')}
                    onClick={() => {
                      setCodes(codesFor(name));
                      setCodesEdited(false);
                    }}
                  />
                </div>
              </Card>
              <Card title={t('wiz.brandLogo')}>
                <div class="wz-brand">
                  <div class="wz-swatches" role="group" aria-label={t('menu.brand')}>
                    {BRAND_SWATCHES.map((c) => (
                      <button key={c} class="wz-swatch" data-testid={`brand-${c.slice(1)}`} aria-label={c} aria-pressed={color === c} style={`--sw:${c}`} onClick={() => setColor(c)} />
                    ))}
                    <label class="wz-swatch custom" title={t('menu.brandPick')}>
                      <Icon name="close" size={14} />
                      <input type="color" data-testid="brand-custom" aria-label={t('menu.brandPick')} value={color} onInput={(e) => setColor((e.target as HTMLInputElement).value)} />
                    </label>
                  </div>
                  {!brandReadable(color) && (
                    <div data-testid="brand-contrast" role="status" style="font-size:12px;color:var(--warn-text)">
                      {t('menu.brandLowContrast')}
                    </div>
                  )}
                  <div class="wz-logos" role="group" aria-label={t('wiz.logoMark')} title={t('wiz.later')}>
                    {logos.map((l, i) => (
                      <button key={l.icon} class="wz-logo" aria-pressed={i === 0} aria-label={l.label} disabled>
                        <Icon name={l.icon} size={18} />
                      </button>
                    ))}
                    <LaterChip />
                  </div>
                </div>
              </Card>
              <Card title={t('wiz.season')} aside={<LaterChip />}>
                <div class="wz-seasons">
                  {seasons.map((s) => (
                    <button key={s.key} class="wz-season" aria-pressed={false} disabled title={t('wiz.later')} data-testid={`season-${s.key.toLowerCase()}`}>
                      <span class="wz-season-ic">
                        <Icon name={s.icon} size={16} />
                      </span>
                      <b>{tDynamic(`wiz.season${s.key}`)}</b>
                      <span>{tDynamic(`wiz.season${s.key}Sub`)}</span>
                    </button>
                  ))}
                </div>
              </Card>
            </div>
            <div class="wz-col">
              <div class="wz-tag" data-testid="bag-tag" style={`--brand:${color};--on-brand:${onBrandColor(color)}`}>
                <span class="wz-hole" aria-hidden="true" />
                <span class="wz-fold" aria-hidden="true" />
                <div class="wz-tag-body">
                  <span class="cap">{t('wiz.bagTag')}</span>
                  <b class="wz-tag-code">{iata}</b>
                  <span class="wz-tag-name clip" title={name}>
                    {name}
                  </span>
                  <span class="wz-tag-strip">
                    <span>{codes.icao || dash}</span>
                    <span>{tFormat('wiz.bagFlight', { code: iata })}</span>
                  </span>
                </div>
              </div>
              <div class="led wz-board" data-testid="led-board" role="img" aria-label={t('wiz.boardPreview')}>
                <div class="wz-board-h">
                  <span>{t('wiz.boardTime')}</span>
                  <span>{t('wiz.boardDest')}</span>
                  <span>{t('wiz.boardGate')}</span>
                  <span>{t('wiz.boardStatus')}</span>
                </div>
                {(
                  [
                    ['06:10', 'wiz.boardRow1', 'A1', 'wiz.boardStat1'],
                    ['07:45', 'wiz.boardRow2', 'A2', 'wiz.boardStat2'],
                    ['09:30', 'wiz.boardRow3', 'A3', 'wiz.boardStat3'],
                  ] as const
                ).map(([time, dest, gate, stat], i) => (
                  <div key={time} class={`wz-board-r${i === 0 ? ' lit' : ''}`}>
                    <span>{time}</span>
                    <span>{t(dest)}</span>
                    <span>{gate}</span>
                    <span>{t(stat)}</span>
                  </div>
                ))}
                <span class="wz-board-f">{t('wiz.boardPreview')}</span>
              </div>
            </div>
          </>
        )}
      </div>
      <footer class="wz-foot">
        <Button kind="secondary" icon="undo" testid="wizard-back" onClick={() => (step === 1 ? onClose() : setStep((step - 1) as 1 | 2))}>
          {t('menu.back')}
        </Button>
        <span class="wz-foot-gap" />
        {step < 3 ? (
          <>
            <Button kind="secondary" testid="menu-start" onClick={start}>
              {t('wiz.defaults')}
            </Button>
            <Button testid="wizard-next" onClick={() => setStep((step + 1) as 2 | 3)}>
              {t(step === 1 ? 'wiz.nextRules' : 'wiz.nextAirport')}
              <Chevron />
            </Button>
          </>
        ) : (
          <Button icon="plane" testid="menu-start" onClick={start}>
            {t(sandbox ? 'wiz.startSandbox' : 'wiz.startCareer')}
          </Button>
        )}
      </footer>
    </div>
  );
}
