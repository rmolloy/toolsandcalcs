import type { SampleRange } from "./resonate_tap_windows.js";

type Recording = { wave: ArrayLike<number>; sampleRate: number; isDemo?: boolean };
export type ClippingEvidence = { affected: number; total: number };

export function possibleClipping(source: Recording | null, taps: SampleRange[]): ClippingEvidence | null {
  if (source?.isDemo) return null;
  if (!source?.wave?.length || !Number.isFinite(source.sampleRate) || source.sampleRate <= 0) return null;
  const affected = taps.filter(tap => hasFullScaleRun(source, tapWindow(source, tap))).length;
  if (!affected && !hasFullScaleRun(source, { start: 0, end: source.wave.length })) return null;
  return { affected, total: taps.length };
}

// The smoothed onset can lag the attack. Keep the lead-in shorter than the gap between taps.
function tapWindow({ wave, sampleRate }: Recording, tap: SampleRange): SampleRange {
  const start = Math.max(0, tap.start - Math.round(0.02 * sampleRate));
  return { start, end: Math.min(wave.length, tap.end) };
}

// Decoding at a different rate can move samples just off a flat digital rail.
const NEAR_RAIL = 0.9995;
const PCM16_FULL_SCALE = 32767 / 32768;

function hasFullScaleRun({ wave, sampleRate }: Recording, { start, end }: SampleRange): boolean {
  const minimumRun = Math.max(4, Math.round(sampleRate * 4 / 48000));
  let run = 0;
  let railHits = 0;
  for (let i = start; i < end; i++) {
    const sample = wave[i];
    const level = Math.abs(sample);
    if (!Number.isFinite(level) || level < NEAR_RAIL) {
      run = railHits = 0;
      continue;
    }
    if (run && sample * wave[i - 1] < 0) run = railHits = 0;
    run++;
    if (level >= PCM16_FULL_SCALE) railHits++;
    if (run >= minimumRun && railHits >= 2) return true;
  }
  return false;
}
