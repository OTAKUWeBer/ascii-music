const VOLUME_KEY = 'ascii-music.volume';

/** Centre frequencies of the equalizer's bands, in Hz. */
export const EQ_BANDS = [60, 170, 400, 1000, 2500, 6000, 10000, 14000] as const;
export const EQ_MAX_DB = 12;

interface Deck {
  audio: HTMLAudioElement;
  gain: GainNode | null;
  url: string | null;
}

const newDeck = (): Deck => ({ audio: new Audio(), gain: null, url: null });

/**
 * Two decks so one track can fade out while the next fades in. Both feed the
 * equalizer, then the analyser (so the art reacts to what is heard), then the volume.
 */
export class Player {
  private readonly decks = [newDeck(), newDeck()];
  private active = this.decks[0];
  /** The deck playing the previous track while it fades out. */
  private outgoing: Deck | null = null;
  private outgoingTimer = 0;
  /** Seconds of fade to apply at the next play(). */
  private fade = 0;

  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private master: GainNode | null = null;
  private filters: BiquadFilterNode[] = [];
  private tap: MediaStreamAudioDestinationNode | null = null;
  private readonly freq = new Uint8Array(512);
  private eq: number[] = EQ_BANDS.map(() => 0);
  private _rate = 1;
  private _volume: number;
  private _muted = false;

  constructor() {
    const saved = Number(localStorage.getItem(VOLUME_KEY));
    this._volume = Number.isFinite(saved) && localStorage.getItem(VOLUME_KEY) !== null ? clamp01(saved) : 0.7;
  }

  /** The element playing the current track. */
  get audio(): HTMLAudioElement {
    return this.active.audio;
  }

  /** Listens on whichever deck holds the current track; a track that is fading out stays silent here. */
  on(type: 'ended' | 'pause' | 'play', listener: () => void): void {
    for (const deck of this.decks) {
      deck.audio.addEventListener(type, () => {
        if (deck === this.active) listener();
      });
    }
  }

  /** Built on first play: an AudioContext can't start before the user has interacted. */
  private graph(): AudioContext {
    if (!this.ctx) {
      const ctx = (this.ctx = new AudioContext());
      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = this.freq.length * 2;
      this.analyser.smoothingTimeConstant = 0.6;
      this.master = ctx.createGain();
      this.filters = EQ_BANDS.map((hz, n) => {
        const filter = ctx.createBiquadFilter();
        filter.type = n === 0 ? 'lowshelf' : n === EQ_BANDS.length - 1 ? 'highshelf' : 'peaking';
        filter.frequency.value = hz;
        filter.Q.value = 1.1;
        return filter;
      });
      let node: AudioNode = this.filters[0];
      for (const filter of this.filters.slice(1)) node = node.connect(filter);
      // Volume is applied after the analyser so the art reacts the same at any volume.
      node.connect(this.analyser).connect(this.master).connect(ctx.destination);
      for (const deck of this.decks) {
        deck.gain = ctx.createGain();
        ctx.createMediaElementSource(deck.audio).connect(deck.gain).connect(this.filters[0]);
      }
      this.applyGain();
      this.applyEq();
    }
    return this.ctx;
  }

  private applyGain(): void {
    if (!this.master || !this.ctx) return;
    this.master.gain.cancelScheduledValues(this.ctx.currentTime);
    this.master.gain.value = this._muted ? 0 : this._volume * this._volume;
  }

  private applyEq(): void {
    this.filters.forEach((filter, n) => (filter.gain.value = this.eq[n] ?? 0));
  }

  /** Gain per band in dB, in the order of EQ_BANDS. */
  setEq(gains: readonly number[]): void {
    this.eq = EQ_BANDS.map((_, n) => Math.max(-EQ_MAX_DB, Math.min(EQ_MAX_DB, Number(gains[n]) || 0)));
    this.applyEq();
  }

  private empty(deck: Deck): void {
    deck.audio.pause();
    deck.audio.removeAttribute('src');
    deck.audio.load();
    if (deck.url) URL.revokeObjectURL(deck.url);
    deck.url = null;
  }

  private dropOutgoing(): void {
    clearTimeout(this.outgoingTimer);
    this.outgoingTimer = 0;
    if (this.outgoing) this.empty(this.outgoing);
    this.outgoing = null;
  }

  /**
   * @param fade seconds to cross from the playing track into this one at the next play();
   *   0 replaces it at once
   */
  load(bytes: Uint8Array, mime: string, fade = 0): void {
    if (fade > 0 && (this.outgoing || !this.active.audio.paused)) {
      // The playing track moves aside and keeps going until play() starts the fade.
      if (!this.outgoing) {
        this.outgoing = this.active;
        this.active = this.decks[this.decks[0] === this.active ? 1 : 0];
      }
      this.fade = fade;
    } else {
      this.dropOutgoing();
      this.fade = 0;
    }
    const deck = this.active;
    if (deck.url) URL.revokeObjectURL(deck.url);
    deck.url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime }));
    deck.audio.src = deck.url;
    deck.audio.defaultPlaybackRate = this._rate;
    deck.audio.playbackRate = this._rate;
  }

  /** Stops playback and forgets the current track. */
  unload(): void {
    this.dropOutgoing();
    this.empty(this.active);
  }

  get loaded(): boolean {
    return this.active.url !== null;
  }

  async play(): Promise<void> {
    const ctx = this.graph();
    await ctx.resume();
    const now = ctx.currentTime;
    const incoming = this.active.gain!.gain;
    incoming.cancelScheduledValues(now);
    if (this.fade > 0) {
      incoming.setValueAtTime(0, now);
      incoming.linearRampToValueAtTime(1, now + this.fade);
      if (this.outgoing && !this.outgoingTimer) {
        const leaving = this.outgoing.gain!.gain;
        leaving.cancelScheduledValues(now);
        leaving.setValueAtTime(leaving.value, now);
        leaving.linearRampToValueAtTime(0, now + this.fade);
        this.outgoingTimer = window.setTimeout(() => this.dropOutgoing(), this.fade * 1000 + 50);
      }
      this.fade = 0;
    } else {
      incoming.setValueAtTime(1, now);
      // A fade that never started (the track was swapped again first) ends here.
      if (this.outgoing && !this.outgoingTimer) this.dropOutgoing();
    }
    await this.active.audio.play();
  }

  pause(): void {
    this.active.audio.pause();
  }

  toggle(): void {
    if (!this.loaded) return;
    if (this.audio.paused) void this.play();
    else this.pause();
  }

  /** True while a track is audible, including the one fading out during a crossfade. */
  get playing(): boolean {
    return (!this.audio.paused && !this.audio.ended) || this.outgoing !== null;
  }

  get duration(): number {
    return Number.isFinite(this.audio.duration) ? this.audio.duration : 0;
  }

  get time(): number {
    return this.audio.currentTime || 0;
  }

  seek(seconds: number): void {
    if (this.duration) this.audio.currentTime = Math.max(0, Math.min(this.duration - 0.05, seconds));
  }

  /** Playback speed. Reapplied on every load, since a new source resets it. */
  set rate(value: number) {
    this._rate = value;
    this.audio.defaultPlaybackRate = value;
    this.audio.playbackRate = value;
  }

  get volume(): number {
    return this._volume;
  }

  set volume(value: number) {
    this._volume = clamp01(value);
    this._muted = false;
    localStorage.setItem(VOLUME_KEY, String(this._volume));
    this.applyGain();
  }

  get muted(): boolean {
    return this._muted;
  }

  toggleMute(): void {
    this._muted = !this._muted;
    this.applyGain();
  }

  /** Fades the output to silence, pauses, then puts the volume back for the next play. */
  async fadeOutAndPause(seconds: number): Promise<void> {
    if (this.master && this.ctx && this.playing) {
      const now = this.ctx.currentTime;
      this.master.gain.setValueAtTime(this.master.gain.value, now);
      this.master.gain.linearRampToValueAtTime(0, now + seconds);
      await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
    }
    this.dropOutgoing();
    this.pause();
    this.applyGain();
  }

  /** What is being played, before the volume control, as a stream for recording. */
  recordStream(): MediaStream {
    const ctx = this.graph();
    if (!this.tap) {
      this.tap = ctx.createMediaStreamDestination();
      this.analyser!.connect(this.tap);
    }
    return this.tap.stream;
  }

  /** Current spectrum, or null while nothing is playing. */
  levels(): Uint8Array | null {
    if (!this.analyser || !this.playing) return null;
    this.analyser.getByteFrequencyData(this.freq);
    return this.freq;
  }
}

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}
