import { hints, keyOf, makeBox, node, type Panel } from './panel';
import { EQ_BANDS, EQ_MAX_DB } from './player';
import { EQ_PRESETS, EQ_PRESET_NAMES, type EqPreset, type Settings } from './settings';

const LABELS = EQ_BANDS.map((hz) => (hz >= 1000 ? `${hz / 1000}k` : String(hz)));
/** One text row per 2 dB; a half block shows the odd decibel in between. */
const ROW_DB = 2;
const COLUMN = 6;

const signed = (db: number) => (db > 0 ? `+${db}` : String(db));
const centred = (text: string) => text.padStart(Math.ceil((COLUMN + text.length) / 2)).padEnd(COLUMN);

/** The preset whose gains match, or "custom". */
export function presetFor(gains: readonly number[]): EqPreset {
  for (const [name, preset] of Object.entries(EQ_PRESETS)) {
    if (preset.every((db, n) => db === gains[n])) return name as EqPreset;
  }
  return 'custom';
}

/** Moves to the next preset, skipping "custom" (which is only ever reached by hand). */
export function stepPreset(settings: Settings, dir: 1 | -1): void {
  const names = EQ_PRESET_NAMES.filter((name) => name !== 'custom') as (keyof typeof EQ_PRESETS)[];
  const at = names.indexOf(settings.eqPreset as keyof typeof EQ_PRESETS);
  const next = names[at < 0 ? 0 : (at + dir + names.length) % names.length];
  settings.eqPreset = next;
  settings.eqGains = [...EQ_PRESETS[next]];
}

/** Eight bands drawn as columns of block characters around a zero line. */
export class Equalizer implements Panel {
  private band = 0;
  private readonly preset: HTMLElement;
  private readonly graph: HTMLElement;

  constructor(
    private readonly root: HTMLElement,
    private readonly settings: Settings,
    /** Called after any change, to apply and save it. */
    private readonly onChange: () => void,
  ) {
    const box = makeBox(root, 'equalizer', 'eq-box');
    const body = node('div', 'box-body eq-body');
    this.preset = node('div', 'eq-preset');
    this.graph = node('pre', 'eq-graph');
    body.append(this.preset, this.graph);
    box.append(
      body,
      hints([
        ['←→', 'band'],
        ['↑↓', 'gain'],
        ['p', 'preset'],
        ['0', 'flat'],
        ['esc', 'close'],
      ]),
    );
    root.addEventListener('click', (event) => {
      if (event.target === root) return this.close();
      const cell = (event.target as HTMLElement).closest<HTMLElement>('[data-band]');
      if (!cell) return;
      this.band = Number(cell.dataset.band);
      if (cell.dataset.db !== undefined) this.set(Number(cell.dataset.db));
      else this.render();
    });
  }

  get isOpen(): boolean {
    return !this.root.hidden;
  }

  open(): void {
    this.root.hidden = false;
    this.render();
  }

  close(): void {
    this.root.hidden = true;
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  private set(db: number): void {
    this.settings.eqGains[this.band] = Math.max(-EQ_MAX_DB, Math.min(EQ_MAX_DB, Math.round(db)));
    this.settings.eqPreset = presetFor(this.settings.eqGains);
    this.onChange();
    this.render();
  }

  render(): void {
    if (!this.isOpen) return;
    const gains = this.settings.eqGains;
    this.preset.replaceChildren('preset  ', node('span', 'value', this.settings.eqPreset));

    const cell = (text: string, band: number, className: string, db?: number): HTMLElement => {
      const span = node('span', `${className}${band === this.band ? ' sel' : ''}`, text);
      span.dataset.band = String(band);
      if (db !== undefined) span.dataset.db = String(db);
      return span;
    };
    const rows: (HTMLElement | string)[] = [];
    for (let db = EQ_MAX_DB; db >= -EQ_MAX_DB; db -= ROW_DB) {
      rows.push(node('span', 'dim', `${signed(db).padStart(3)} ${db === 0 ? '┼' : '│'}`));
      gains.forEach((gain, band) => {
        let bar = db === 0 ? '──' : '  ';
        if (db > 0 && gain >= db) bar = '██';
        else if (db > 0 && gain === db - 1) bar = '▄▄';
        else if (db < 0 && gain <= db) bar = '██';
        else if (db < 0 && gain === db + 1) bar = '▀▀';
        const lit = bar !== '  ' && bar !== '──';
        const pad = db === 0 ? '──' : '  ';
        rows.push(cell(`${pad}${bar}${pad}`, band, lit ? 'bar' : db === 0 ? 'zero' : 'gap', db));
      });
      rows.push('\n');
    }
    rows.push('     ');
    LABELS.forEach((label, band) => rows.push(cell(centred(label), band, 'label')));
    rows.push('\n     ');
    gains.forEach((gain, band) => rows.push(cell(centred(signed(gain)), band, 'gain')));
    this.graph.replaceChildren(...rows);
  }

  handleKey(event: KeyboardEvent): void {
    const gain = this.settings.eqGains[this.band];
    switch (keyOf(event)) {
      case 'ArrowLeft':
        this.band = (this.band + EQ_BANDS.length - 1) % EQ_BANDS.length;
        this.render();
        break;
      case 'ArrowRight':
        this.band = (this.band + 1) % EQ_BANDS.length;
        this.render();
        break;
      case 'ArrowUp':
        this.set(gain + 1);
        break;
      case 'ArrowDown':
        this.set(gain - 1);
        break;
      case 'p':
        stepPreset(this.settings, event.shiftKey ? -1 : 1);
        this.onChange();
        this.render();
        break;
      case '0':
        this.settings.eqPreset = 'flat';
        this.settings.eqGains = [...EQ_PRESETS.flat];
        this.onChange();
        this.render();
        break;
      case 'Escape':
      case 'q':
        this.close();
        break;
      default:
        return;
    }
    event.preventDefault();
  }
}
