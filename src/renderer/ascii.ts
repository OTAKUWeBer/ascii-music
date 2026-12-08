/** Dark to bright. */
const RAMP = Array.from(
  " .'`^\",:;Il!i><~+_-?][}{1)(|\\/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$",
);
const LINE_HEIGHT = 1.05;
const BANDS = 24;
/** Cells darker than this are left empty, which gives the art its ragged edges. */
const THRESHOLD = 0.07;
const REVEAL_SECONDS = 0.9;

export const FONT_MIN = 6;
export const FONT_MAX = 18;

/** How the art reacts to the music. */
export const VISUALS = [
  'radial',
  'spectrum',
  'scan',
  'wave',
  'rain',
  'shock',
  'glitch',
  'ripple',
  'static',
] as const;
export type Visual = (typeof VISUALS)[number];

/** How strongly the art reacts: a gain on the measured levels. */
export const INTENSITIES = { low: 0.55, normal: 1, high: 1.6 } as const;
export type Intensity = keyof typeof INTENSITIES;

/** `cover` uses the image's own colours; the others tint every glyph one colour. */
export const THEMES = {
  cover: null,
  green: [70, 255, 120],
  amber: [255, 176, 60],
  ice: [110, 205, 255],
  white: [235, 235, 240],
} as const satisfies Record<string, readonly [number, number, number] | null>;
export type Theme = keyof typeof THEMES;

const MAX_RINGS = 4;
const MAX_SPARKS = 160;
const SPARK_SECONDS = 0.28;
const GLOW_SIZE = 48;

const fontOf = (px: number) => `${px}px "Cascadia Mono", "Cascadia Code", Consolas, "Courier New", monospace`;

interface Bucket {
  color: string;
  cells: Int32Array;
}

export class AsciiView {
  /** Glyphs drawn in the last frame. */
  letters = 0;
  /** Smoothed levels from the last frame (0..1), for UI that wants to move with the music. */
  bass = 0;
  level = 0;
  /** Jumps to 1 on each detected beat, then decays. */
  kick = 0;

  private readonly ctx: CanvasRenderingContext2D;
  private source: CanvasImageSource | null = null;
  private sourceW = 0;
  private sourceH = 0;
  private contain = false;

  private visual: Visual = 'radial';
  private theme: Theme = 'cover';
  private fontPx = 9;
  private gain = 1;
  private glow = 0;
  private clear = false;

  private dpr = 1;
  private cols = 0;
  private rows = 0;
  private cellW = 0;
  private cellH = 0;

  private lum = new Float32Array(0);
  /** Distance from the centre, 0..1. */
  private dist = new Float32Array(0);
  private phase = new Float32Array(0);
  private jitter = new Int8Array(0);
  private buckets: Bucket[] = [];
  /** A blurred, tiny copy of the image, stretched behind the glyphs as a colour wash. */
  private glowImage: OffscreenCanvas | null = null;

  private readonly energy = new Float32Array(BANDS);
  private reveal = 1;
  private time = 0;
  private dirty = true;

  // Beat tracking.
  private bassAverage = 0;
  private beatCooldown = 0;

  // Per-effect state.
  private scan = 0;
  private rainHead = new Float32Array(0);
  private rowOffset = new Float32Array(0);
  private rowShift = new Int8Array(0);
  private glitchLeft = 0;
  private readonly rings: number[] = [];
  private readonly sparkCell = new Int32Array(MAX_SPARKS);
  private readonly sparkLife = new Float32Array(MAX_SPARKS);
  private sparks = 0;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    this.resize();
  }

  private get font(): string {
    return fontOf(this.fontPx);
  }

  /** @param contain letterbox the whole image instead of cropping it to fill the view */
  setImage(source: CanvasImageSource | null, width = 0, height = 0, contain = false): void {
    this.source = source;
    this.contain = contain;
    this.sourceW = width;
    this.sourceH = height;
    this.reveal = 0;
    this.rebuild();
  }

  setVisual(visual: Visual): void {
    if (visual === this.visual) return;
    this.visual = visual;
    this.jitter.fill(0);
    this.rowShift.fill(0);
    this.rings.length = 0;
    this.glitchLeft = 0;
    this.dirty = true;
  }

  setTheme(theme: Theme): void {
    if (theme === this.theme) return;
    this.theme = theme;
    this.rebuild();
  }

  setFontSize(px: number): void {
    const next = Math.max(FONT_MIN, Math.min(FONT_MAX, px));
    if (next === this.fontPx) return;
    this.fontPx = next;
    this.resize();
  }

  setIntensity(intensity: Intensity): void {
    this.gain = INTENSITIES[intensity];
  }

  /** Leaves the background see-through, for looks that put something behind the art. */
  setTransparent(on: boolean): void {
    if (on === this.clear) return;
    this.clear = on;
    this.dirty = true;
  }

  /** Whether the background is see-through. */
  get transparent(): boolean {
    return this.clear;
  }

  /** Draws the next frame even if nothing moved (a recording needs every frame). */
  redraw(): void {
    this.dirty = true;
  }

  /** Strength of the colour wash behind the glyphs, 0 (off) to 1. */
  setGlow(strength: number): void {
    this.glow = Math.max(0, Math.min(1, strength));
    this.dirty = true;
  }

  resize(): void {
    this.dpr = window.devicePixelRatio || 1;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    this.canvas.width = Math.max(1, Math.round(w * this.dpr));
    this.canvas.height = Math.max(1, Math.round(h * this.dpr));
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.ctx.font = this.font;
    this.cellW = this.ctx.measureText('M').width;
    this.cellH = this.fontPx * LINE_HEIGHT;
    this.cols = Math.max(1, Math.ceil(w / this.cellW));
    this.rows = Math.max(1, Math.ceil(h / this.cellH));
    this.rebuild();
  }

  /** Samples the image into the cell grid: one luminance and one colour per cell. */
  private rebuild(): void {
    const { cols, rows } = this;
    const count = cols * rows;
    this.dirty = true;
    this.buckets = [];
    this.glowImage = null;
    this.sparks = 0;
    this.lum = new Float32Array(count);
    this.dist = new Float32Array(count);
    this.phase = new Float32Array(count);
    this.jitter = new Int8Array(count);
    this.rowOffset = new Float32Array(rows);
    this.rowShift = new Int8Array(rows);
    this.rainHead = Float32Array.from({ length: cols }, () => Math.random());
    if (!this.source || !this.sourceW || !this.sourceH) return;

    // Fit the image to the grid's on-screen aspect ratio: centre-crop to fill,
    // or shrink to fit inside when `contain` is set.
    const targetAspect = (cols * this.cellW) / (rows * this.cellH);
    const sourceAspect = this.sourceW / this.sourceH;
    let sw = this.sourceW;
    let sh = this.sourceH;
    let dw = cols;
    let dh = rows;
    if (this.contain) {
      if (sourceAspect > targetAspect) dh = (rows * targetAspect) / sourceAspect;
      else dw = (cols * sourceAspect) / targetAspect;
    } else if (sourceAspect > targetAspect) {
      sw = sh * targetAspect;
    } else {
      sh = sw / targetAspect;
    }
    const sx = (this.sourceW - sw) / 2;
    const sy = (this.sourceH - sh) / 2;

    const samplerCanvas = new OffscreenCanvas(cols, rows);
    const sampler = samplerCanvas.getContext('2d', { willReadFrequently: true })!;
    sampler.imageSmoothingQuality = 'high';
    sampler.fillStyle = '#000';
    sampler.fillRect(0, 0, cols, rows);
    sampler.drawImage(this.source, sx, sy, sw, sh, (cols - dw) / 2, (rows - dh) / 2, dw, dh);
    const px = sampler.getImageData(0, 0, cols, rows).data;

    let lo = 1;
    let hi = 0;
    for (let i = 0; i < count; i++) {
      const l = (0.2126 * px[i * 4] + 0.7152 * px[i * 4 + 1] + 0.0722 * px[i * 4 + 2]) / 255;
      this.lum[i] = l;
      if (l < lo) lo = l;
      if (l > hi) hi = l;
    }
    // Stretch contrast so the darkest part of the cover falls away to black,
    // unless the cover is nearly flat (stretching would only amplify noise).
    const stretch = hi - lo > 0.15;
    const tint = THEMES[this.theme];

    const groups = new Map<number, number[]>();
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const i = y * cols + x;
        const l = stretch ? (this.lum[i] - lo) / (hi - lo) : this.lum[i];
        this.lum[i] = l;
        this.phase[i] = Math.random();
        const dx = (x + 0.5) / cols - 0.5;
        const dy = (y + 0.5) / rows - 0.5;
        this.dist[i] = Math.min(1, Math.hypot(dx, dy) / 0.7071);

        if (l < THRESHOLD * 0.5) continue; // never visible, even at full energy

        let r: number;
        let g: number;
        let b: number;
        if (tint) {
          [r, g, b] = tint;
        } else {
          // Boost saturation so tinted glyphs stay vivid on black.
          r = px[i * 4];
          g = px[i * 4 + 1];
          b = px[i * 4 + 2];
          const gray = (r + g + b) / 3;
          r = Math.max(0, gray + (r - gray) * 1.35);
          g = Math.max(0, gray + (g - gray) * 1.35);
          b = Math.max(0, gray + (b - gray) * 1.35);
        }
        // Lift brightness: even dim cells must be legible.
        const scale = (120 + 135 * l) / Math.max(r, g, b, 1);
        const key =
          (Math.min(15, (r * scale) >> 4) << 8) |
          (Math.min(15, (g * scale) >> 4) << 4) |
          Math.min(15, (b * scale) >> 4);
        const group = groups.get(key);
        if (group) group.push(i);
        else groups.set(key, [i]);
      }
    }

    // Cells are grouped by quantised colour so a frame needs few fillStyle changes.
    for (const [key, cells] of groups) {
      const r = ((key >> 8) & 15) * 17;
      const g = ((key >> 4) & 15) * 17;
      const b = (key & 15) * 17;
      this.buckets.push({ color: `rgb(${r},${g},${b})`, cells: Int32Array.from(cells) });
    }

    // The colour wash: the sampled image shrunk and blurred, in the theme's tint if it has one.
    const glowImage = new OffscreenCanvas(GLOW_SIZE, GLOW_SIZE);
    const glow = glowImage.getContext('2d')!;
    glow.filter = tint ? 'grayscale(1) blur(5px)' : 'saturate(1.7) blur(5px)';
    // Overdraw the edges so the blur has no dark border.
    glow.drawImage(samplerCanvas, -6, -6, GLOW_SIZE + 12, GLOW_SIZE + 12);
    if (tint) {
      glow.filter = 'none';
      glow.globalCompositeOperation = 'multiply';
      glow.fillStyle = `rgb(${tint.join(',')})`;
      glow.fillRect(0, 0, GLOW_SIZE, GLOW_SIZE);
    }
    this.glowImage = glowImage;
  }

  /** A beat: kick the zoom, launch a shock ring, shuffle the glitch rows. */
  private beat(): void {
    this.kick = 1;
    if (this.visual === 'shock') {
      if (this.rings.length >= MAX_RINGS) this.rings.shift();
      this.rings.push(0);
    }
    if (this.visual === 'glitch') {
      this.glitchLeft = 0.14;
      const reach = Math.max(2, Math.round(7 * this.gain));
      for (let y = 0; y < this.rowShift.length; y++) {
        this.rowShift[y] = Math.random() < 0.3 ? Math.round((Math.random() * 2 - 1) * reach) : 0;
      }
    }
  }

  /** Reads the spectrum into smoothed bands and advances every effect's clock. */
  private advance(freq: Uint8Array | null, dt: number): void {
    const { energy, visual, gain } = this;
    const reactive = visual !== 'static';
    let level = 0;
    for (let b = 0; b < BANDS; b++) {
      let target = 0;
      if (freq && reactive) {
        // Log-spaced bins, skipping DC and the near-empty top of the spectrum.
        const top = freq.length * 0.72;
        const from = Math.floor(2 * Math.pow(top / 2, b / BANDS));
        const to = Math.max(from + 1, Math.floor(2 * Math.pow(top / 2, (b + 1) / BANDS)));
        let sum = 0;
        for (let i = from; i < to; i++) sum += freq[i];
        // Highs carry less energy than bass: tilt them up so they still register.
        target = Math.min(1, (sum / (to - from) / 255) * (1 + (1.2 * b) / BANDS) * gain);
      }
      const rate = target > energy[b] ? 30 : 7;
      energy[b] += (target - energy[b]) * (1 - Math.exp(-dt * rate));
      level += energy[b];
    }
    this.level = level / BANDS;
    this.bass = (energy[0] + energy[1] + energy[2]) / 3;
    this.time += dt;

    // A beat is bass jumping clear of its own recent average.
    this.bassAverage += (this.bass - this.bassAverage) * (1 - Math.exp(-dt * 2.5));
    this.beatCooldown -= dt;
    this.kick *= Math.exp(-dt * 6);
    if (reactive && this.beatCooldown <= 0 && this.bass > 0.2 && this.bass > this.bassAverage * 1.25 + 0.04) {
      this.beatCooldown = 0.2;
      this.beat();
    }

    // The scanline and the rain fall faster when the music is louder.
    this.scan = (this.scan + dt * (0.12 + this.level * 1.1)) % 1;
    if (visual === 'rain') {
      const head = this.rainHead;
      for (let x = 0; x < head.length; x++) {
        const e = energy[Math.min(BANDS - 1, ((x / head.length) * BANDS) | 0)];
        head[x] = (head[x] + dt * (0.1 + e * 1.4)) % 1;
      }
    }
    for (let n = this.rings.length - 1; n >= 0; n--) {
      this.rings[n] += dt * 0.9;
      if (this.rings[n] > 1.25) this.rings.splice(n, 1);
    }
    if (this.glitchLeft > 0) {
      this.glitchLeft -= dt;
      if (this.glitchLeft <= 0) this.rowShift.fill(0);
    }

    // Row offsets: a travelling sine for `wave`, the shuffled rows for `glitch`.
    const offset = this.rowOffset;
    if (visual === 'wave') {
      const reach = (this.bass * 3.2 + this.level * 2) * this.cellW;
      for (let y = 0; y < offset.length; y++) offset[y] = Math.sin(y * 0.28 + this.time * 2.6) * reach;
    } else {
      for (let y = 0; y < offset.length; y++) offset[y] = this.rowShift[y] * this.cellW;
    }

    // Sparks: bright treble throws white glyphs across the art for a moment.
    let alive = 0;
    for (let n = 0; n < this.sparks; n++) {
      const life = this.sparkLife[n] - dt;
      if (life <= 0) continue;
      this.sparkCell[alive] = this.sparkCell[n];
      this.sparkLife[alive++] = life;
    }
    this.sparks = alive;
    if (reactive && this.buckets.length) {
      const treble = (energy[BANDS - 1] + energy[BANDS - 3] + energy[BANDS - 5]) / 3;
      const spawn = Math.min(MAX_SPARKS - this.sparks, Math.floor(treble * treble * 7 * gain + Math.random()));
      for (let n = 0; n < spawn && treble > 0.18; n++) {
        const cells = this.buckets[(Math.random() * this.buckets.length) | 0].cells;
        this.sparkCell[this.sparks] = cells[(Math.random() * cells.length) | 0];
        this.sparkLife[this.sparks++] = SPARK_SECONDS;
      }
    }

    // Flicker: re-roll the character offset of a few random cells, more when it's loud.
    const count = this.lum.length;
    const rolls = Math.floor(this.level * count * 0.04);
    for (let n = 0; n < rolls; n++) {
      this.jitter[(Math.random() * count) | 0] = ((Math.random() * 9) | 0) - 4;
    }
  }

  /**
   * @param freq analyser byte frequency data, or null when nothing is playing
   * @param dt seconds since the previous frame
   */
  render(freq: Uint8Array | null, dt: number): void {
    this.advance(freq, dt);

    const revealing = this.reveal < 1;
    if (revealing) this.reveal = Math.min(1, this.reveal + dt / REVEAL_SECONDS);
    const still = this.level < 0.002 && this.kick < 0.01 && !this.sparks && !this.rings.length;
    if (still && !revealing && !this.dirty) return; // nothing would change
    this.dirty = false;

    const { ctx, energy, visual, bass, level, kick } = this;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.globalAlpha = 1;
    if (this.clear) {
      ctx.clearRect(0, 0, w, h);
    } else {
      ctx.fillStyle = '#07070c';
      ctx.fillRect(0, 0, w, h);
    }

    if (this.glow > 0 && this.glowImage) {
      ctx.globalAlpha = Math.min(0.9, this.glow * (0.3 + 0.4 * bass + 0.18 * kick));
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(this.glowImage, 0, 0, w, h);
    }

    // Each beat pushes the whole picture outward a touch.
    if (kick > 0.01) {
      const zoom = 1 + 0.028 * kick * this.gain;
      ctx.translate(w / 2, h / 2);
      ctx.scale(zoom, zoom);
      ctx.translate(-w / 2, -h / 2);
    }

    ctx.font = this.font;
    ctx.textBaseline = 'top';

    const { lum, dist, phase, jitter, cols, rows, cellW, cellH, reveal, scan, rowOffset, rainHead, rings } = this;
    const last = RAMP.length - 1;
    const lift = 0.12 * kick;
    let letters = 0;
    for (const bucket of this.buckets) {
      ctx.fillStyle = bucket.color;
      const cells = bucket.cells;
      for (let n = 0; n < cells.length; n++) {
        const i = cells[n];
        if (phase[i] > reveal) continue;
        const x = i % cols;
        const y = (i / cols) | 0;

        let v = lum[i];
        let alpha = 0.85;
        switch (visual) {
          case 'radial': {
            // Rings: each cell follows the band for its distance from the centre.
            const e = energy[Math.min(BANDS - 1, (dist[i] * BANDS) | 0)];
            v *= 0.85 + 0.45 * e + 0.15 * bass;
            alpha = 0.62 + 0.7 * e + 0.3 * bass;
            break;
          }
          case 'spectrum': {
            // Bars: a column is lit from the bottom up to its band's level.
            const e = energy[Math.min(BANDS - 1, ((x / cols) * BANDS) | 0)];
            const lit = 1 - y / rows < e * 1.15;
            v *= lit ? 1.2 : 0.7;
            alpha = lit ? 1 : 0.34;
            break;
          }
          case 'scan': {
            // A bright line sweeping down the art.
            let d = Math.abs(y / rows - scan);
            if (d > 0.5) d = 1 - d;
            const glow = Math.max(0, 1 - d * 7);
            v *= 0.8 + 0.7 * glow + 0.15 * bass;
            alpha = 0.45 + 0.55 * glow + 0.2 * bass;
            break;
          }
          case 'wave': {
            // Rows sway sideways (see rowOffset); brightness follows the bass.
            v *= 0.85 + 0.4 * bass;
            alpha = 0.6 + 0.5 * bass + 0.4 * level;
            break;
          }
          case 'rain': {
            // Each column has a falling head with a fading trail behind it.
            let behind = rainHead[x] - y / rows;
            if (behind < 0) behind += 1;
            const trail = Math.max(0, 1 - behind * 3.5);
            v *= 0.5 + 0.85 * trail;
            alpha = 0.24 + 0.76 * trail;
            break;
          }
          case 'shock': {
            // Each beat sends a ring out from the centre.
            let ring = 0;
            for (let r = 0; r < rings.length; r++) {
              const near = 1 - Math.abs(dist[i] - rings[r]) * 9;
              if (near > 0) ring = Math.max(ring, near * (1 - rings[r] * 0.6));
            }
            v *= 0.78 + 0.75 * ring + 0.12 * bass;
            alpha = 0.5 + 0.6 * ring + 0.2 * bass;
            break;
          }
          case 'glitch': {
            // Rows jump sideways on the beat (see rowOffset) and the picture flickers.
            const e = energy[Math.min(BANDS - 1, (dist[i] * BANDS) | 0)];
            v *= 0.85 + 0.35 * e;
            alpha = this.glitchLeft > 0 && rowOffset[y] !== 0 ? 1 : 0.6 + 0.5 * e;
            break;
          }
          case 'ripple': {
            // Standing rings that travel outward, deeper when it's louder.
            const swell = 0.5 + 0.5 * Math.sin(dist[i] * 20 - this.time * 5);
            const depth = Math.min(1, 0.25 + level * 2.2);
            v *= 0.72 + 0.6 * swell * depth;
            alpha = 0.45 + 0.55 * swell * depth + 0.15 * bass;
            break;
          }
        }
        if (v < THRESHOLD) continue;

        let index = Math.floor(Math.min(1, v) * last) + jitter[i];
        index = index < 1 ? 1 : index > last ? last : index;
        alpha += lift;
        ctx.globalAlpha = alpha > 1 ? 1 : alpha;
        ctx.fillText(RAMP[index], x * cellW + rowOffset[y], y * cellH);
        letters++;
      }
    }

    if (this.sparks) {
      ctx.fillStyle = '#fff';
      for (let n = 0; n < this.sparks; n++) {
        const i = this.sparkCell[n];
        if (phase[i] > reveal) continue;
        const y = (i / cols) | 0;
        ctx.globalAlpha = this.sparkLife[n] / SPARK_SECONDS;
        ctx.fillText(n % 2 ? '*' : '+', (i % cols) * cellW + rowOffset[y], y * cellH);
      }
    }
    this.letters = letters;
  }

  /** The art as plain text, without the audio reaction. */
  toText(): string {
    const { lum, cols, rows } = this;
    const last = RAMP.length - 1;
    const lines: string[] = [];
    for (let y = 0; y < rows; y++) {
      let line = '';
      for (let x = 0; x < cols; x++) {
        const l = lum[y * cols + x];
        line += l < THRESHOLD ? ' ' : RAMP[Math.max(1, Math.floor(Math.min(1, l) * last))];
      }
      lines.push(line.trimEnd());
    }
    return lines.join('\n');
  }
}

/**
 * A small, still ASCII picture of an image, centre-cropped to a square: an album tile.
 * @param size the canvas's side on screen, in CSS pixels
 */
export function drawStill(canvas: HTMLCanvasElement, source: CanvasImageSource, width: number, height: number, theme: Theme, size: number, fontPx = 6): void {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = canvas.height = Math.round(size * dpr);
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.font = fontOf(fontPx);
  ctx.textBaseline = 'top';
  const cellW = ctx.measureText('M').width;
  const cellH = fontPx * LINE_HEIGHT;
  const cols = Math.max(1, Math.ceil(size / cellW));
  const rows = Math.max(1, Math.ceil(size / cellH));

  const side = Math.min(width, height);
  const sampler = new OffscreenCanvas(cols, rows).getContext('2d', { willReadFrequently: true })!;
  sampler.imageSmoothingQuality = 'high';
  sampler.drawImage(source, (width - side) / 2, (height - side) / 2, side, side, 0, 0, cols, rows);
  const px = sampler.getImageData(0, 0, cols, rows).data;

  const lum = new Float32Array(cols * rows);
  let lo = 1;
  let hi = 0;
  for (let i = 0; i < lum.length; i++) {
    const l = (0.2126 * px[i * 4] + 0.7152 * px[i * 4 + 1] + 0.0722 * px[i * 4 + 2]) / 255;
    lum[i] = l;
    if (l < lo) lo = l;
    if (l > hi) hi = l;
  }
  const stretch = hi - lo > 0.15;
  const tint = THEMES[theme];
  const last = RAMP.length - 1;
  ctx.fillStyle = '#07070c';
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < lum.length; i++) {
    const l = stretch ? (lum[i] - lo) / (hi - lo) : lum[i];
    if (l < THRESHOLD) continue;
    const [r, g, b] = tint ?? [px[i * 4], px[i * 4 + 1], px[i * 4 + 2]];
    // The same lift the main view gives its glyphs, so dim cells stay legible.
    const scale = (120 + 135 * l) / Math.max(r, g, b, 1);
    ctx.fillStyle = `rgb(${Math.min(255, r * scale) | 0},${Math.min(255, g * scale) | 0},${Math.min(255, b * scale) | 0})`;
    ctx.fillText(RAMP[Math.max(1, Math.floor(Math.min(1, l) * last))], (i % cols) * cellW, ((i / cols) | 0) * cellH);
  }
}

/** Stand-in artwork for tracks without a cover: the title in gradient block letters. */
export function titleImage(title: string): HTMLCanvasElement {
  const size = 600;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, size, size);

  const words = title.toUpperCase().split(/\s+/).filter(Boolean).slice(0, 6);
  if (!words.length) words.push('?');
  let fontPx = 150;
  const font = () => `900 ${fontPx}px "Segoe UI", Arial, sans-serif`;
  ctx.font = font();
  const widest = Math.max(...words.map((w) => ctx.measureText(w).width));
  fontPx = Math.min(fontPx, (fontPx * size * 0.86) / widest, (size * 0.8) / words.length);
  ctx.font = font();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const gradient = ctx.createLinearGradient(0, 0, size, size);
  gradient.addColorStop(0, '#5b8cff');
  gradient.addColorStop(1, '#ff5fb0');
  ctx.fillStyle = gradient;
  const top = size / 2 - ((words.length - 1) * fontPx) / 2;
  words.forEach((w, i) => ctx.fillText(w, size / 2, top + i * fontPx));
  return canvas;
}
