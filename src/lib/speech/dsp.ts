// Signal-processing routines for clinical voice and speech measures.
// Pure functions over mono Float32 PCM so they can run inside a Web Worker.
//
// Methods follow the conventions used by Praat (Boersma 1993; Boersma & Weenink)
// closely enough for screening, but values are estimates from an uncalibrated
// microphone and should be confirmed with dedicated software when they matter.

export interface PitchFrame {
  time: number; // seconds, frame centre
  f0: number; // Hz, 0 when unvoiced
  r: number; // peak normalised autocorrelation (0-1)
  db: number; // frame RMS level, dBFS
}

export interface VoiceMeasures {
  durationSec: number;
  voicedSec: number;
  longestVoicedSec: number;
  f0Mean: number | null;
  f0Median: number | null;
  f0Sd: number | null;
  f0SdSemitones: number | null; // SD of F0 in semitones re the median (robust to octave errors)
  f0Min: number | null; // 5th percentile
  f0Max: number | null; // 95th percentile
  jitterLocalPct: number | null;
  jitterAbsUs: number | null;
  shimmerLocalPct: number | null;
  shimmerLocalDb: number | null;
  hnrDb: number | null;
  meanDb: number | null;
  dbSd: number | null;
  periodsAnalysed: number;
}

export interface SyllableMeasures {
  count: number;
  startSec: number;
  endSec: number;
  activeSec: number; // first onset to last offset
  rate: number; // syllables per second over activeSec
  intervalCv: number | null; // regularity of inter-syllable intervals (%)
  peakTimes: number[];
}

export interface FluencyMeasures {
  syllables: number;
  speechRate: number; // syllables / total speaking time incl. pauses
  articulationRate: number; // syllables / phonation time excl. pauses
  pauseCount: number;
  pauseSec: number;
  phonationSec: number;
}

const MIN_F0 = 70;
const MAX_F0 = 600;
const VOICING_THRESHOLD = 0.45;
const SILENCE_BELOW_PEAK_DB = 30;
const ABSOLUTE_FLOOR_DB = -60;
const MAX_PERIOD_FACTOR = 1.3;

const toDb = (rms: number) => 20 * Math.log10(Math.max(rms, 1e-10));

// Frame RMS levels in dBFS.
export function intensityContour(x: Float32Array, sr: number, winSec = 0.03, hopSec = 0.01) {
  const win = Math.max(1, Math.round(winSec * sr));
  const hop = Math.max(1, Math.round(hopSec * sr));
  const db: number[] = [];
  const times: number[] = [];
  for (let start = 0; start + win <= x.length; start += hop) {
    let sum = 0;
    for (let i = start; i < start + win; i++) sum += x[i] * x[i];
    db.push(toDb(Math.sqrt(sum / win)));
    times.push((start + win / 2) / sr);
  }
  return { db, times, hopSec: hop / sr };
}

function silenceThreshold(db: number[]) {
  let peak = -Infinity;
  for (const v of db) if (v > peak) peak = v;
  return Math.max(peak - SILENCE_BELOW_PEAK_DB, ABSOLUTE_FLOOR_DB);
}

// Normalised cross-correlation pitch tracker with a small octave cost and
// median smoothing to suppress octave jumps. Expects ~16 kHz input.
export function trackPitch(x: Float32Array, sr: number): PitchFrame[] {
  const win = Math.round(0.04 * sr);
  const hop = Math.round(0.01 * sr);
  const minLag = Math.floor(sr / MAX_F0);
  const maxLag = Math.ceil(sr / MIN_F0);
  const frames: PitchFrame[] = [];
  const levels: number[] = [];

  for (let s = 0; s + win + maxLag + 1 < x.length; s += hop) {
    let e0 = 0;
    for (let n = 0; n < win; n++) e0 += x[s + n] * x[s + n];
    levels.push(toDb(Math.sqrt(e0 / win)));
  }
  const threshold = silenceThreshold(levels);
  const corr = new Float32Array(maxLag + 2);

  let frameIdx = 0;
  for (let s = 0; s + win + maxLag + 1 < x.length; s += hop, frameIdx++) {
    const db = levels[frameIdx];
    const time = (s + win / 2) / sr;
    if (db < threshold) {
      frames.push({ time, f0: 0, r: 0, db });
      continue;
    }
    let e0 = 0;
    for (let n = 0; n < win; n++) e0 += x[s + n] * x[s + n];
    let eL = 0;
    for (let n = 0; n < win; n++) eL += x[s + minLag + n] * x[s + minLag + n];

    for (let lag = minLag; lag <= maxLag + 1; lag++) {
      let num = 0;
      for (let n = 0; n < win; n++) num += x[s + n] * x[s + n + lag];
      corr[lag] = eL > 0 && e0 > 0 ? num / Math.sqrt(e0 * eL) : 0;
      eL += x[s + lag + win] * x[s + lag + win] - x[s + lag] * x[s + lag];
    }

    let bestLag = 0;
    let bestScore = -Infinity;
    let bestR = 0;
    for (let lag = minLag + 1; lag <= maxLag; lag++) {
      if (corr[lag] > corr[lag - 1] && corr[lag] >= corr[lag + 1] && corr[lag] > 0) {
        const f = sr / lag;
        const score = corr[lag] + 0.01 * Math.log2(f / MIN_F0);
        if (score > bestScore) {
          bestScore = score;
          bestLag = lag;
          bestR = corr[lag];
        }
      }
    }

    if (bestLag === 0 || bestR < VOICING_THRESHOLD) {
      frames.push({ time, f0: 0, r: bestR, db });
      continue;
    }
    // Parabolic interpolation for a fractional lag.
    const a = corr[bestLag - 1], b = corr[bestLag], c = corr[bestLag + 1];
    const denom = a - 2 * b + c;
    const shift = denom !== 0 ? (0.5 * (a - c)) / denom : 0;
    const lag = bestLag + Math.max(-0.5, Math.min(0.5, shift));
    frames.push({ time, f0: sr / lag, r: Math.min(bestR, 0.9999), db });
  }

  return medianSmoothVoiced(frames);
}

function medianSmoothVoiced(frames: PitchFrame[]): PitchFrame[] {
  const out = frames.map(f => ({ ...f }));
  for (let i = 0; i < frames.length; i++) {
    if (!frames[i].f0) continue;
    const neighbours: number[] = [];
    for (let j = Math.max(0, i - 2); j <= Math.min(frames.length - 1, i + 2); j++) {
      if (frames[j].f0) neighbours.push(frames[j].f0);
    }
    if (neighbours.length >= 3) {
      neighbours.sort((p, q) => p - q);
      const med = neighbours[Math.floor(neighbours.length / 2)];
      // Correct isolated octave errors; keep genuine movement.
      const ratio = frames[i].f0 / med;
      if (ratio > 1.8 || ratio < 0.55) out[i].f0 = med;
    }
  }
  return out;
}

// Groups consecutive voiced frames into runs, bridging gaps shorter than maxGapSec.
function voicedRuns(frames: PitchFrame[], maxGapSec = 0.03) {
  const runs: { start: number; end: number }[] = [];
  let runStart = -1;
  let lastVoiced = -1;
  frames.forEach((f, i) => {
    if (!f.f0) return;
    if (runStart >= 0 && f.time - frames[lastVoiced].time > 0.01 + maxGapSec + 1e-6) {
      runs.push({ start: runStart, end: lastVoiced });
      runStart = i;
    } else if (runStart < 0) {
      runStart = i;
    }
    lastVoiced = i;
  });
  if (runStart >= 0) runs.push({ start: runStart, end: lastVoiced });
  return runs;
}

const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
const sd = (v: number[]) => {
  if (v.length < 2) return 0;
  const m = mean(v);
  return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / (v.length - 1));
};
const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const percentile = (v: number[], p: number) => {
  const s = [...v].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round((p / 100) * (s.length - 1))))];
};

// Cycle-level perturbation (jitter/shimmer) and harmonicity at the original
// sample rate, guided by the pitch contour.
function perturbation(x: Float32Array, sr: number, frames: PitchFrame[]) {
  const periods: number[][] = [];
  const amps: number[][] = [];
  const hnrValues: number[] = [];
  const f0At = (t: number) => {
    const i = Math.min(frames.length - 1, Math.max(0, Math.round((t - frames[0].time) / 0.01)));
    return frames[i].f0;
  };

  for (const run of voicedRuns(frames)) {
    const t0 = frames[run.start].time - 0.02;
    const t1 = frames[run.end].time + 0.02;
    const startSample = Math.max(0, Math.floor(t0 * sr));
    const endSample = Math.min(x.length - 1, Math.floor(t1 * sr));
    if (endSample - startSample < sr * 0.06) continue;

    const runPeriods: number[] = [];
    const runAmps: number[] = [];
    let f0 = f0At(t0 + 0.02) || frames[run.start].f0;
    let T = sr / f0;

    let mark = startSample;
    for (let i = startSample; i < Math.min(endSample, startSample + Math.round(T)); i++) {
      if (x[i] > x[mark]) mark = i;
    }
    let markPos = refinePeak(x, mark);

    while (true) {
      f0 = f0At(markPos / sr) || f0;
      T = sr / f0;
      const lo = Math.round(markPos + 0.8 * T);
      const hi = Math.round(markPos + 1.2 * T);
      if (hi >= endSample) break;
      let next = lo;
      for (let i = lo; i <= hi; i++) if (x[i] > x[next]) next = i;
      const nextPos = refinePeak(x, next);
      const period = (nextPos - markPos) / sr;

      let min = Infinity, max = -Infinity;
      for (let i = Math.floor(markPos); i < Math.ceil(nextPos); i++) {
        if (x[i] < min) min = x[i];
        if (x[i] > max) max = x[i];
      }
      if (period >= 1 / MAX_F0 && period <= 1 / MIN_F0) {
        runPeriods.push(period);
        runAmps.push(max - min);
      } else if (runPeriods.length) {
        periods.push(runPeriods.splice(0));
        amps.push(runAmps.splice(0));
      }
      markPos = nextPos;
    }
    if (runPeriods.length) {
      periods.push(runPeriods);
      amps.push(runAmps);
    }

    // Harmonicity: normalised autocorrelation at the local period, per 40 ms frame.
    for (let i = run.start; i <= run.end; i++) {
      const lagCentre = sr / frames[i].f0;
      const win = Math.round(0.04 * sr);
      const s = Math.round(frames[i].time * sr - win / 2);
      if (s < 0 || s + win + lagCentre + 3 >= x.length) continue;
      let best = 0;
      for (let lag = Math.floor(lagCentre) - 2; lag <= Math.ceil(lagCentre) + 2; lag++) {
        let num = 0, e0 = 0, eL = 0;
        for (let n = 0; n < win; n++) {
          num += x[s + n] * x[s + n + lag];
          e0 += x[s + n] * x[s + n];
          eL += x[s + n + lag] * x[s + n + lag];
        }
        const r = e0 > 0 && eL > 0 ? num / Math.sqrt(e0 * eL) : 0;
        if (r > best) best = r;
      }
      if (best > 0) {
        const r = Math.min(best, 0.9999);
        hnrValues.push(10 * Math.log10(r / (1 - r)));
      }
    }
  }

  let jitterSum = 0, jitterN = 0, periodSum = 0, periodN = 0;
  let shimPctSum = 0, shimDbSum = 0, shimN = 0, ampSum = 0, ampN = 0;
  periods.forEach((seq, k) => {
    const a = amps[k];
    for (let i = 0; i < seq.length; i++) {
      periodSum += seq[i];
      periodN++;
      ampSum += a[i];
      ampN++;
      if (i === 0) continue;
      const ratio = seq[i] / seq[i - 1];
      if (ratio > MAX_PERIOD_FACTOR || ratio < 1 / MAX_PERIOD_FACTOR) continue;
      jitterSum += Math.abs(seq[i] - seq[i - 1]);
      jitterN++;
      if (a[i] > 0 && a[i - 1] > 0) {
        shimPctSum += Math.abs(a[i] - a[i - 1]);
        shimDbSum += Math.abs(20 * Math.log10(a[i] / a[i - 1]));
        shimN++;
      }
    }
  });

  const meanPeriod = periodN ? periodSum / periodN : 0;
  const meanAmp = ampN ? ampSum / ampN : 0;
  const enough = jitterN >= 10;
  return {
    jitterLocalPct: enough && meanPeriod ? (jitterSum / jitterN / meanPeriod) * 100 : null,
    jitterAbsUs: enough ? (jitterSum / jitterN) * 1e6 : null,
    shimmerLocalPct: shimN >= 10 && meanAmp ? (shimPctSum / shimN / meanAmp) * 100 : null,
    shimmerLocalDb: shimN >= 10 ? shimDbSum / shimN : null,
    hnrDb: hnrValues.length >= 5 ? mean(hnrValues) : null,
    periodsAnalysed: periodN,
  };
}

function refinePeak(x: Float32Array, i: number) {
  if (i <= 0 || i >= x.length - 1) return i;
  const a = x[i - 1], b = x[i], c = x[i + 1];
  const denom = a - 2 * b + c;
  return denom !== 0 ? i + Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / denom)) : i;
}

// Full voice analysis. `x16k` drives pitch tracking; `x`/`sr` (native rate)
// gives cycle-level precision for jitter, shimmer and HNR.
export function analyzeVoice(x: Float32Array, sr: number, x16k: Float32Array): VoiceMeasures {
  const frames = trackPitch(x16k, 16000);
  const voiced = frames.filter(f => f.f0 > 0);
  const f0s = voiced.map(f => f.f0);
  const dbs = voiced.map(f => f.db);

  let longest = 0;
  for (const run of voicedRuns(frames, 0.1)) {
    longest = Math.max(longest, frames[run.end].time - frames[run.start].time + 0.01);
  }

  const pert = voiced.length >= 5 ? perturbation(x, sr, frames) : null;
  let f0SdSemitones: number | null = null;
  if (f0s.length > 1) {
    const lo = percentile(f0s, 5), hi = percentile(f0s, 95), med = median(f0s);
    const trimmed = f0s.filter(f => f >= lo && f <= hi).map(f => 12 * Math.log2(f / med));
    f0SdSemitones = trimmed.length > 1 ? sd(trimmed) : 0;
  }
  return {
    durationSec: x.length / sr,
    voicedSec: voiced.length * 0.01,
    longestVoicedSec: longest,
    f0Mean: f0s.length ? mean(f0s) : null,
    f0Median: f0s.length ? median(f0s) : null,
    f0Sd: f0s.length > 1 ? sd(f0s) : null,
    f0SdSemitones,
    f0Min: f0s.length ? percentile(f0s, 5) : null,
    f0Max: f0s.length ? percentile(f0s, 95) : null,
    jitterLocalPct: pert?.jitterLocalPct ?? null,
    jitterAbsUs: pert?.jitterAbsUs ?? null,
    shimmerLocalPct: pert?.shimmerLocalPct ?? null,
    shimmerLocalDb: pert?.shimmerLocalDb ?? null,
    hnrDb: pert?.hnrDb ?? null,
    meanDb: dbs.length ? mean(dbs) : null,
    dbSd: dbs.length > 1 ? sd(dbs) : null,
    periodsAnalysed: pert?.periodsAnalysed ?? 0,
  };
}

// Syllable nuclei as prominent peaks in the smoothed intensity contour
// (after de Jong & Wempe, 2009). `requireVoicing` restricts peaks to voiced
// frames, which suits connected speech; DDK uses intensity alone.
export function detectSyllables(
  x16k: Float32Array,
  { minDipDb = 3, minSpacingSec = 0.06, pitch }: { minDipDb?: number; minSpacingSec?: number; pitch?: PitchFrame[] } = {},
): SyllableMeasures {
  const { db: raw, times } = intensityContour(x16k, 16000, 0.02, 0.005);
  const db = raw.map((_, i) => {
    let s = 0, n = 0;
    for (let j = Math.max(0, i - 2); j <= Math.min(raw.length - 1, i + 2); j++) { s += raw[j]; n++; }
    return s / n;
  });
  const threshold = silenceThreshold(db) + 5;
  const isVoiced = (t: number) => {
    if (!pitch?.length) return true;
    const i = Math.min(pitch.length - 1, Math.max(0, Math.round((t - pitch[0].time) / 0.01)));
    return pitch[i].f0 > 0;
  };

  // Candidate peaks, then merge neighbours not separated by a real dip.
  const peaks: number[] = [];
  for (let i = 1; i < db.length - 1; i++) {
    if (!(db[i] > db[i - 1] && db[i] >= db[i + 1] && db[i] > threshold)) continue;
    if (!isVoiced(times[i])) continue;
    const prev = peaks[peaks.length - 1];
    if (prev === undefined) { peaks.push(i); continue; }
    let dip = Infinity;
    for (let j = prev; j <= i; j++) dip = Math.min(dip, db[j]);
    const separated = Math.min(db[prev], db[i]) - dip >= minDipDb;
    if (times[i] - times[prev] >= minSpacingSec && separated) {
      peaks.push(i);
    } else if (db[i] > db[prev]) {
      peaks[peaks.length - 1] = i;
    }
  }

  if (!peaks.length) {
    return { count: 0, startSec: 0, endSec: 0, activeSec: 0, rate: 0, intervalCv: null, peakTimes: [] };
  }
  let on = peaks[0];
  while (on > 0 && db[on - 1] > threshold) on--;
  let off = peaks[peaks.length - 1];
  while (off < db.length - 1 && db[off + 1] > threshold) off++;
  const startSec = times[on];
  const endSec = times[off];
  const activeSec = Math.max(endSec - startSec, 0.01);
  const peakTimes = peaks.map(i => times[i]);
  const intervals = peakTimes.slice(1).map((t, i) => t - peakTimes[i]);
  return {
    count: peaks.length,
    startSec,
    endSec,
    activeSec,
    rate: peaks.length / activeSec,
    intervalCv: intervals.length >= 3 ? (sd(intervals) / mean(intervals)) * 100 : null,
    peakTimes,
  };
}

// Pauses and speaking/articulation rate for connected speech.
export function analyzeFluency(x16k: Float32Array, pitch: PitchFrame[]): FluencyMeasures {
  const syl = detectSyllables(x16k, { minDipDb: 2, minSpacingSec: 0.08, pitch });
  const { db, times, hopSec } = intensityContour(x16k, 16000, 0.02, 0.01);
  const threshold = silenceThreshold(db) + 5;
  let pauseCount = 0, pauseSec = 0, silentRun = 0;
  for (let i = 0; i < db.length; i++) {
    const t = times[i];
    if (t < syl.startSec || t > syl.endSec) continue;
    if (db[i] < threshold) {
      silentRun += hopSec;
    } else {
      if (silentRun >= 0.25) { pauseCount++; pauseSec += silentRun; }
      silentRun = 0;
    }
  }
  const phonationSec = Math.max(syl.activeSec - pauseSec, 0.01);
  return {
    syllables: syl.count,
    speechRate: syl.activeSec > 0 ? syl.count / syl.activeSec : 0,
    articulationRate: syl.count / phonationSec,
    pauseCount,
    pauseSec,
    phonationSec,
  };
}
