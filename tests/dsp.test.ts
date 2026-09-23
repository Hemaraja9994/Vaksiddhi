// Run with: npm test  (Node 22.18+ strips TypeScript types natively)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeVoice, detectSyllables, trackPitch, analyzeFluency } from '../src/lib/speech/dsp.ts';

// Deterministic PRNG so tests are repeatable.
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}
const gauss = (rand: () => number) => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());

// Synthetic sustained vowel: a pulse train through two damped resonances
// (formants ~700 and ~1200 Hz), with controllable cycle-to-cycle period and
// amplitude perturbation plus additive white noise. Evaluated analytically so
// the same "voice" can be rendered at any sample rate.
function vowel({ f0 = 150, seconds = 3, jitterPct = 0, shimmerPct = 0, noise = 0, seed = 1 }) {
  const rand = rng(seed);
  const pulses: { t: number; a: number }[] = [];
  let t = 0.01;
  while (t < seconds - 0.01) {
    pulses.push({ t, a: 1 + (shimmerPct / 100) * gauss(rand) });
    t += (1 / f0) * (1 + (jitterPct / 100) * gauss(rand));
  }
  const render = (sr: number) => {
    const x = new Float32Array(Math.round(seconds * sr));
    const nrand = rng(seed + 99);
    for (const p of pulses) {
      const start = Math.ceil(p.t * sr);
      for (let i = start; i < Math.min(x.length, start + Math.round(0.02 * sr)); i++) {
        const dt = i / sr - p.t;
        x[i] += p.a * (Math.exp(-dt * 400) * Math.sin(2 * Math.PI * 700 * dt) + 0.5 * Math.exp(-dt * 500) * Math.sin(2 * Math.PI * 1200 * dt));
      }
    }
    let peak = 0;
    for (const v of x) peak = Math.max(peak, Math.abs(v));
    for (let i = 0; i < x.length; i++) x[i] = (0.5 * x[i]) / peak + noise * gauss(nrand);
    return x;
  };
  return { x48: render(48000), x16: render(16000) };
}

test('F0 of a steady synthetic vowel', () => {
  for (const f0 of [110, 220]) {
    const { x48, x16 } = vowel({ f0 });
    const m = analyzeVoice(x48, 48000, x16);
    assert.ok(Math.abs(m.f0Mean! - f0) / f0 < 0.02, `f0 ${m.f0Mean} vs ${f0}`);
    assert.ok(m.longestVoicedSec > 2.7, `longest voiced ${m.longestVoicedSec}`);
  }
});

test('jitter and shimmer are near zero for a perfectly periodic voice', () => {
  const { x48, x16 } = vowel({});
  const m = analyzeVoice(x48, 48000, x16);
  assert.ok(m.jitterLocalPct! < 0.2, `jitter ${m.jitterLocalPct}`);
  assert.ok(m.shimmerLocalDb! < 0.1, `shimmer ${m.shimmerLocalDb}`);
  assert.ok(m.hnrDb! > 25, `hnr ${m.hnrDb}`);
});

test('measured jitter and shimmer track the injected perturbation', () => {
  const low = vowel({ jitterPct: 0.5, shimmerPct: 3, seed: 7 });
  const high = vowel({ jitterPct: 2, shimmerPct: 12, seed: 7 });
  const a = analyzeVoice(low.x48, 48000, low.x16);
  const b = analyzeVoice(high.x48, 48000, high.x16);
  // Local jitter of i.i.d. period noise with SD s is about (2/sqrt(pi)) * s ≈ 1.13 s.
  assert.ok(a.jitterLocalPct! > 0.3 && a.jitterLocalPct! < 0.9, `low jitter ${a.jitterLocalPct}`);
  assert.ok(b.jitterLocalPct! > 1.6 && b.jitterLocalPct! < 3.2, `high jitter ${b.jitterLocalPct}`);
  assert.ok(b.shimmerLocalDb! > a.shimmerLocalDb! * 2, `shimmer ${a.shimmerLocalDb} -> ${b.shimmerLocalDb}`);
});

test('HNR falls as noise is added', () => {
  const clean = vowel({ noise: 0.002 });
  const noisy = vowel({ noise: 0.05 });
  const a = analyzeVoice(clean.x48, 48000, clean.x16);
  const b = analyzeVoice(noisy.x48, 48000, noisy.x16);
  assert.ok(a.hnrDb! > b.hnrDb! + 6, `hnr ${a.hnrDb} vs ${b.hnrDb}`);
});

test('silence produces no voicing and null measures', () => {
  const x = new Float32Array(48000);
  const m = analyzeVoice(x, 48000, new Float32Array(16000));
  assert.equal(m.f0Mean, null);
  assert.equal(m.jitterLocalPct, null);
  assert.equal(m.voicedSec, 0);
});

// Synthetic DDK train: N "pa"-like syllables (burst + short vowel) at a given rate.
function ddkTrain(n: number, rate: number, seed = 3) {
  const sr = 16000;
  const rand = rng(seed);
  const period = 1 / rate;
  const x = new Float32Array(Math.round((0.5 + n * period + 0.5) * sr));
  for (let k = 0; k < n; k++) {
    const onset = Math.round((0.5 + k * period + 0.01 * gauss(rand)) * sr);
    for (let i = 0; i < 0.012 * sr; i++) x[onset + i] += 0.3 * gauss(rand); // burst
    const vowelLen = Math.round(period * 0.55 * sr);
    for (let i = 0; i < vowelLen; i++) {
      const env = Math.sin((Math.PI * i) / vowelLen);
      x[onset + Math.round(0.015 * sr) + i] += 0.5 * env * Math.sin((2 * Math.PI * 140 * i) / sr) * (1 + 0.3 * Math.sin((2 * Math.PI * 700 * i) / sr));
    }
  }
  return x;
}

test('DDK: stop bursts are not counted as extra syllables', () => {
  const x = ddkTrain(10, 5);
  assert.equal(detectSyllables(x, { pitch: trackPitch(x, 16000) }).count, 10);
});

test('DDK syllable count and rate', () => {
  for (const [n, rate] of [[15, 5], [20, 6.5], [12, 3]] as const) {
    const x = ddkTrain(n, rate);
    const s = detectSyllables(x, { pitch: trackPitch(x, 16000) });
    assert.equal(s.count, n, `count ${s.count} vs ${n} at ${rate}/s`);
    assert.ok(Math.abs(s.rate - rate) / rate < 0.12, `rate ${s.rate} vs ${rate}`);
  }
});

test('fluency: pauses are detected in connected speech', () => {
  const sr = 16000;
  const a = ddkTrain(8, 5, 4);
  const gap = new Float32Array(Math.round(0.8 * sr));
  const x = new Float32Array(a.length * 2 + gap.length);
  x.set(a, 0);
  x.set(gap, a.length);
  x.set(a, a.length + gap.length);
  const f = analyzeFluency(x, trackPitch(x, sr));
  assert.ok(f.syllables >= 14 && f.syllables <= 17, `syllables ${f.syllables}`);
  assert.ok(f.pauseCount >= 1, `pauses ${f.pauseCount}`);
  assert.ok(f.articulationRate > f.speechRate, 'articulation rate excludes pauses');
});
