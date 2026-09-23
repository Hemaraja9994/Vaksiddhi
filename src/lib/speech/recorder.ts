// Lossless microphone capture. MediaRecorder compresses to Opus/AAC and the
// browser's default voice processing (noise suppression, echo cancellation,
// automatic gain) alters exactly the cues jitter, shimmer and HNR measure, so
// raw PCM is captured through an AudioWorklet with processing disabled.

const WORKLET_SOURCE = `
class PcmCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(4096);
    this.filled = 0;
    this.port.onmessage = () => {
      this.port.postMessage(this.buffer.slice(0, this.filled));
      this.filled = 0;
      this.port.postMessage('flushed');
    };
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel) {
      for (let i = 0; i < channel.length; i++) {
        this.buffer[this.filled++] = channel[i];
        if (this.filled === this.buffer.length) {
          this.port.postMessage(this.buffer.slice());
          this.filled = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('pcm-capture', PcmCapture);
`;

export interface RecordedAudio {
  samples: Float32Array;
  sampleRate: number;
}

export class PcmRecorder {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private chunks: Float32Array[] = [];

  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    });
    try {
      this.ctx = new AudioContext();
      const url = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'application/javascript' }));
      try {
        await this.ctx.audioWorklet.addModule(url);
      } finally {
        URL.revokeObjectURL(url);
      }
      this.node = new AudioWorkletNode(this.ctx, 'pcm-capture', { numberOfOutputs: 1 });
      this.node.port.onmessage = e => {
        if (e.data instanceof Float32Array) this.chunks.push(e.data);
      };
      this.ctx.createMediaStreamSource(this.stream).connect(this.node);
      // The processor outputs silence; connecting keeps it scheduled in every browser.
      this.node.connect(this.ctx.destination);
    } catch (err) {
      this.release();
      throw err;
    }
  }

  async stop(): Promise<RecordedAudio> {
    const node = this.node;
    const sampleRate = this.ctx?.sampleRate ?? 48000;
    if (node) {
      await new Promise<void>(resolve => {
        const onFlush = (e: MessageEvent) => {
          if (e.data === 'flushed') {
            node.port.removeEventListener('message', onFlush);
            resolve();
          }
        };
        node.port.addEventListener('message', onFlush);
        node.port.postMessage('flush');
        setTimeout(resolve, 500);
      });
    }
    this.release();

    const total = this.chunks.reduce((n, c) => n + c.length, 0);
    const samples = new Float32Array(total);
    let offset = 0;
    for (const c of this.chunks) {
      samples.set(c, offset);
      offset += c.length;
    }
    this.chunks = [];
    return { samples, sampleRate };
  }

  private release() {
    this.stream?.getTracks().forEach(t => t.stop());
    this.node?.disconnect();
    this.ctx?.close().catch(() => {});
    this.stream = null;
    this.node = null;
    this.ctx = null;
  }
}
