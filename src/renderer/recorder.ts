const FPS = 30;
const TYPES = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];

/** Records the art canvas, with the music that is playing, as a short WebM clip. */
export class Recorder {
  private recorder: MediaRecorder | null = null;
  private startedAt = 0;
  private timer = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    /** The audio to record alongside the picture. */
    private readonly audio: () => MediaStream,
  ) {}

  get active(): boolean {
    return this.recorder !== null;
  }

  /** Seconds recorded so far. */
  get elapsed(): number {
    return this.active ? (performance.now() - this.startedAt) / 1000 : 0;
  }

  /** Resolves with the clip once `seconds` have passed or stop() is called. */
  start(seconds: number): Promise<Uint8Array> {
    const picture = this.canvas.captureStream(FPS);
    const stream = new MediaStream([...picture.getVideoTracks(), ...this.audio().getAudioTracks()]);
    const recorder = new MediaRecorder(stream, {
      mimeType: TYPES.find((type) => MediaRecorder.isTypeSupported(type)),
      videoBitsPerSecond: 6_000_000,
    });
    const chunks: Blob[] = [];
    this.recorder = recorder;
    this.startedAt = performance.now();
    return new Promise((resolve, reject) => {
      recorder.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data);
      };
      recorder.onerror = () => {
        this.finish(picture);
        reject(new Error('The recording failed.'));
      };
      recorder.onstop = () => {
        this.finish(picture);
        new Blob(chunks, { type: 'video/webm' }).arrayBuffer().then((buffer) => resolve(new Uint8Array(buffer)), reject);
      };
      recorder.start(500);
      this.timer = window.setTimeout(() => this.stop(), seconds * 1000);
    });
  }

  stop(): void {
    if (this.recorder?.state === 'recording') this.recorder.stop();
  }

  private finish(picture: MediaStream): void {
    clearTimeout(this.timer);
    for (const track of picture.getTracks()) track.stop();
    this.recorder = null;
  }
}
