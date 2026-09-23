/// <reference lib="webworker" />
// Runs signal analysis and Whisper transcription off the main thread.
import { analyzeVoice, analyzeFluency, detectSyllables, trackPitch } from './dsp';

type Request =
  | { id: number; type: 'voice'; samples: Float32Array; sampleRate: number; samples16k: Float32Array; fluency: boolean }
  | { id: number; type: 'ddk'; samples16k: Float32Array }
  | { id: number; type: 'transcribe'; samples16k: Float32Array; language: string };

// Multilingual Whisper (base) exported to ONNX; free and open-source (MIT).
// Downloaded once from the Hugging Face CDN and cached by the browser.
const WHISPER_MODEL = 'onnx-community/whisper-base';

type Transcriber = (audio: Float32Array, options: Record<string, unknown>) => Promise<{ text: string } | { text: string }[]>;
let transcriberPromise: Promise<Transcriber> | null = null;

function loadTranscriber(onProgress: (p: number) => void): Promise<Transcriber> {
  if (!transcriberPromise) {
    transcriberPromise = (async () => {
      const { pipeline, env } = await import('@huggingface/transformers');
      env.allowLocalModels = false;
      const progress_callback = (info: { status: string; progress?: number }) => {
        if (info.status === 'progress_total' && typeof info.progress === 'number') onProgress(info.progress);
      };
      const hasWebGpu = 'gpu' in navigator && !!(await (navigator as any).gpu?.requestAdapter?.().catch(() => null));
      try {
        if (hasWebGpu) {
          return (await pipeline('automatic-speech-recognition', WHISPER_MODEL, {
            device: 'webgpu',
            dtype: { encoder_model: 'fp32', decoder_model_merged: 'q4' },
            progress_callback,
          })) as unknown as Transcriber;
        }
      } catch (err) {
        console.warn('WebGPU unavailable for Whisper, falling back to WASM:', err);
      }
      return (await pipeline('automatic-speech-recognition', WHISPER_MODEL, {
        device: 'wasm',
        dtype: { encoder_model: 'fp32', decoder_model_merged: 'q8' },
        progress_callback,
      })) as unknown as Transcriber;
    })();
    transcriberPromise.catch(() => {
      transcriberPromise = null;
    });
  }
  return transcriberPromise;
}

self.onmessage = async (event: MessageEvent<Request>) => {
  const req = event.data;
  try {
    if (req.type === 'voice') {
      const voice = analyzeVoice(req.samples, req.sampleRate, req.samples16k);
      const fluency = req.fluency ? analyzeFluency(req.samples16k, trackPitch(req.samples16k, 16000)) : null;
      self.postMessage({ id: req.id, result: { voice, fluency } });
    } else if (req.type === 'ddk') {
      const syllables = detectSyllables(req.samples16k, { pitch: trackPitch(req.samples16k, 16000) });
      self.postMessage({ id: req.id, result: syllables });
    } else if (req.type === 'transcribe') {
      const transcriber = await loadTranscriber(progress => self.postMessage({ id: req.id, progress }));
      self.postMessage({ id: req.id, progress: 100 });
      const output = await transcriber(req.samples16k, {
        language: req.language,
        task: 'transcribe',
        chunk_length_s: 30,
        stride_length_s: 5,
      });
      const text = (Array.isArray(output) ? output.map(o => o.text).join(' ') : output.text).trim();
      self.postMessage({ id: req.id, result: text });
    }
  } catch (err) {
    self.postMessage({ id: req.id, error: err instanceof Error ? err.message : String(err) });
  }
};
