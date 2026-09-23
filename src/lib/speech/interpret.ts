// Turns measurements into clinician-facing findings using published reference
// values. Thresholds are screening cut-offs, not diagnostic criteria.
import type { FluencyMeasures, SyllableMeasures, VoiceMeasures } from './dsp';

export type FindingStatus = 'within' | 'outside' | 'info';

export interface Finding {
  label: string;
  value: string;
  status: FindingStatus;
  note: string;
}

export interface Intelligibility {
  percent: number;
  recognised: number;
  total: number;
  targetName: string;
}

export interface SpeechAnalysisResult {
  task: string;
  language: string;
  voice: VoiceMeasures;
  fluency: FluencyMeasures | null;
  transcription: string | null;
  intelligibility: Intelligibility | null;
  findings: Finding[];
  summary: string;
}

// Praat/MDVP pathology thresholds for sustained vowels.
export const VOICE_NORMS = {
  jitterLocalPct: 1.04,
  shimmerLocalPct: 3.81,
  shimmerLocalDb: 0.35,
  hnrDb: 20,
  mptSec: 10,
};

// Typical adult DDK rates (Duffy, Motor Speech Disorders): AMR ~5-7 syllables/s.
export const DDK_NORMS = { minRate: 5, maxRate: 7, maxIntervalCvPct: 20 };

export const fmt = (v: number | null | undefined, digits = 2) => (v == null || !isFinite(v) ? '-' : v.toFixed(digits));

function f0Range(gender: string, age: number | null): [number, number] | null {
  if (age !== null && age < 12) return [200, 400];
  if (gender === 'male') return [85, 180];
  if (gender === 'female') return [165, 255];
  return null;
}

export function voiceFindings(v: VoiceMeasures, opts: { gender: string; age: number | null; sustained: boolean }): Finding[] {
  const out: Finding[] = [];
  const range = f0Range(opts.gender, opts.age);
  if (v.f0Mean !== null) {
    const outside = range && v.f0Median !== null ? v.f0Median < range[0] || v.f0Median > range[1] : false;
    out.push({
      label: 'Pitch (F0)',
      value: `${fmt(v.f0Median, 0)} Hz median (5–95%: ${fmt(v.f0Min, 0)}–${fmt(v.f0Max, 0)} Hz)`,
      status: range ? (outside ? 'outside' : 'within') : 'info',
      note: range ? `Reference ${range[0]}–${range[1]} Hz for this age/gender.` : 'Enter age and gender in the proforma for a reference range.',
    });
  }
  if (!opts.sustained) {
    if (v.f0SdSemitones !== null) {
      const semitones = v.f0SdSemitones;
      out.push({
        label: 'Pitch variation',
        value: `${fmt(semitones, 1)} semitones (SD)`,
        status: semitones < 1.5 ? 'outside' : 'within',
        note: semitones < 1.5 ? 'Reduced intonation range, consistent with monopitch.' : 'Intonation range within the expected spread for connected speech.',
      });
    }
    return out;
  }
  const add = (label: string, value: number | null, unit: string, limit: number, higherIsWorse: boolean, digits = 2) => {
    if (value === null) return;
    const outside = higherIsWorse ? value > limit : value < limit;
    out.push({
      label,
      value: `${fmt(value, digits)} ${unit}`,
      status: outside ? 'outside' : 'within',
      note: `Threshold ${higherIsWorse ? '≤' : '≥'} ${limit} ${unit}.`,
    });
  };
  add('Jitter (local)', v.jitterLocalPct, '%', VOICE_NORMS.jitterLocalPct, true);
  add('Shimmer (local)', v.shimmerLocalDb, 'dB', VOICE_NORMS.shimmerLocalDb, true);
  add('HNR', v.hnrDb, 'dB', VOICE_NORMS.hnrDb, false, 1);
  if (v.longestVoicedSec > 0) {
    out.push({
      label: 'Voicing duration',
      value: `${fmt(v.longestVoicedSec, 1)} s`,
      status: 'info',
      note: `Longest continuous voicing in this sample. For maximum phonation time use a maximal-effort trial; below ${VOICE_NORMS.mptSec} s is reduced.`,
    });
  }
  if (v.jitterLocalPct === null && v.f0Mean !== null) {
    out.push({
      label: 'Perturbation',
      value: 'Not enough stable voicing',
      status: 'info',
      note: 'Record at least 2–3 seconds of a steady /a/ for jitter, shimmer and HNR.',
    });
  }
  return out;
}

export function fluencyFindings(f: FluencyMeasures): Finding[] {
  return [
    {
      label: 'Speaking rate',
      value: `${fmt(f.speechRate, 1)} syll/s`,
      status: f.speechRate < 3 ? 'outside' : 'within',
      note: 'Includes pauses. Typical adult conversational rate is about 3–5.5 syllables/s.',
    },
    {
      label: 'Articulation rate',
      value: `${fmt(f.articulationRate, 1)} syll/s`,
      status: f.articulationRate < 3.5 ? 'outside' : 'within',
      note: 'Excludes pauses of 250 ms or more.',
    },
    {
      label: 'Pauses',
      value: `${f.pauseCount} (${fmt(f.pauseSec, 1)} s total)`,
      status: 'info',
      note: 'Silent intervals of 250 ms or longer within the sample.',
    },
  ];
}

export function ddkNote(s: SyllableMeasures): string {
  const parts: string[] = [];
  if (s.rate && s.rate < DDK_NORMS.minRate) parts.push(`slow (typical ${DDK_NORMS.minRate}–${DDK_NORMS.maxRate}/s)`);
  if (s.intervalCv !== null && s.intervalCv > DDK_NORMS.maxIntervalCvPct) parts.push(`irregular rhythm (CV ${fmt(s.intervalCv, 0)}%)`);
  return parts.join('; ');
}

export function buildSummary(findings: Finding[], intelligibility: Intelligibility | null, sustained: boolean): string {
  const outside = findings.filter(f => f.status === 'outside');
  const lines: string[] = [];
  if (!findings.length) {
    return 'No voicing was detected. Check the microphone level and record again in a quiet room.';
  }
  if (outside.length) {
    lines.push(`Outside reference range: ${outside.map(f => `${f.label.toLowerCase()} (${f.value})`).join('; ')}.`);
  } else {
    lines.push(sustained ? 'Measured voice parameters are within reference limits.' : 'Measured rate and prosody parameters are within reference limits.');
  }
  if (intelligibility) {
    lines.push(`Automatic word recognition matched ${intelligibility.percent}% of the ${intelligibility.targetName} (${intelligibility.recognised}/${intelligibility.total} words).`);
  }
  lines.push('Values are automated estimates from an uncalibrated microphone. Interpret them alongside perceptual judgement (GRBAS, FDA-2).');
  return lines.join(' ');
}

// ---------- Word recognition against known targets ----------

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];

export function normaliseWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/\b(\d{1,2})\b/g, (m, d) => NUMBER_WORDS[Number(d)] ?? m)
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

// Standard reading and automatic-speech targets (English).
export const KNOWN_TARGETS: Record<string, { name: string; text: string }> = {
  'Rainbow Passage': {
    name: 'Rainbow Passage',
    text: 'When the sunlight strikes raindrops in the air, they act as a prism and form a rainbow. The rainbow is a division of white light into many beautiful colors. These take the shape of a long round arch, with its path high above, and its two ends apparently beyond the horizon. There is, according to legend, a boiling pot of gold at one end. People look, but no one ever finds it. When a man looks for something beyond his reach, his friends say he is looking for the pot of gold at the end of the rainbow.',
  },
  'Counting 1-20': {
    name: 'counting task (1–20)',
    text: 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty',
  },
};

// Longest common subsequence of words; the denominator runs to the last target
// word reached so a partial reading is scored on the part attempted.
export function scoreAgainstTarget(transcript: string, targetKey: string): Intelligibility | null {
  const target = KNOWN_TARGETS[targetKey];
  if (!target) return null;
  const t = normaliseWords(target.text);
  const h = normaliseWords(transcript);
  if (!h.length) return { percent: 0, recognised: 0, total: t.length, targetName: target.name };
  const dp = Array.from({ length: t.length + 1 }, () => new Array<number>(h.length + 1).fill(0));
  for (let i = 1; i <= t.length; i++) {
    for (let j = 1; j <= h.length; j++) {
      dp[i][j] = t[i - 1] === h[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }
  // Last target index that participates in the alignment.
  let i = t.length, j = h.length, lastMatched = 0;
  while (i > 0 && j > 0) {
    if (t[i - 1] === h[j - 1]) {
      lastMatched = Math.max(lastMatched, i);
      i--; j--;
    } else if (dp[i - 1][j] >= dp[i][j - 1]) i--;
    else j--;
  }
  const recognised = dp[t.length][h.length];
  const total = Math.max(lastMatched, 1);
  return { percent: Math.round((recognised / total) * 100), recognised, total, targetName: target.name };
}

// Articulation: report which stimulus words the recogniser heard. This is a
// hint for the clinician, not a scoring decision.
export function articulationNote(stimuli: { initial: string; medial: string; final: string }, transcript: string, language: string): string {
  const heard = transcript.trim() || '(nothing recognised)';
  if (language !== 'English') {
    return `Transcribed: "${heard}". Compare with the target words and mark each position.`;
  }
  const words = new Set(normaliseWords(transcript));
  const marks = (['initial', 'medial', 'final'] as const)
    .filter(pos => stimuli[pos] && stimuli[pos] !== '-')
    .map(pos => `${stimuli[pos]} ${words.has(stimuli[pos].toLowerCase()) ? '✓' : '✗'}`);
  return `Transcribed: "${heard}". Recognised as target: ${marks.join(', ')}. ✗ means the recogniser did not hear the target word, which may reflect an error; confirm by listening.`;
}
