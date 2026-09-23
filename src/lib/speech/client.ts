// Promise-based wrapper around the analysis worker.
import type { FluencyMeasures, SyllableMeasures, VoiceMeasures } from './dsp';
import type { RecordedAudio } from './recorder';
import { resample } from '../audio';

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; onProgress?: (p: number) => void }>();

function getWorker() {
  if (!worker) {
    worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ id: number; result?: unknown; error?: string; progress?: number }>) => {
      const job = pending.get(e.data.id);
      if (!job) return;
      if (typeof e.data.progress === 'number') {
        job.onProgress?.(e.data.progress);
        return;
      }
      pending.delete(e.data.id);
      if (e.data.error) job.reject(new Error(e.data.error));
      else job.resolve(e.data.result);
    };
    worker.onerror = e => {
      for (const job of pending.values()) job.reject(new Error(e.message || 'Analysis worker failed'));
      pending.clear();
      worker = null;
    };
  }
  return worker;
}

function call<T>(message: Record<string, unknown>, onProgress?: (p: number) => void): Promise<T> {
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve, reject, onProgress });
    getWorker().postMessage({ id, ...message });
  });
}

export interface PreparedAudio extends RecordedAudio {
  samples16k: Float32Array;
}

export async function prepareAudio(audio: RecordedAudio): Promise<PreparedAudio> {
  return { ...audio, samples16k: await resample(audio.samples, audio.sampleRate, 16000) };
}

export function analyzeVoiceSample(audio: PreparedAudio, fluency: boolean) {
  return call<{ voice: VoiceMeasures; fluency: FluencyMeasures | null }>({
    type: 'voice',
    samples: audio.samples,
    sampleRate: audio.sampleRate,
    samples16k: audio.samples16k,
    fluency,
  });
}

export function analyzeDdkSample(audio: PreparedAudio) {
  return call<SyllableMeasures>({ type: 'ddk', samples16k: audio.samples16k });
}

// Whisper language names for the assessment languages offered in the app.
const WHISPER_LANGUAGES: Record<string, string> = {
  English: 'english',
  Hindi: 'hindi',
  Kannada: 'kannada',
  Telugu: 'telugu',
  Tamil: 'tamil',
  Malayalam: 'malayalam',
};

export function transcribe(audio: PreparedAudio, language: string, onDownloadProgress?: (percent: number) => void) {
  return call<string>(
    { type: 'transcribe', samples16k: audio.samples16k, language: WHISPER_LANGUAGES[language] ?? 'english' },
    onDownloadProgress,
  );
}
