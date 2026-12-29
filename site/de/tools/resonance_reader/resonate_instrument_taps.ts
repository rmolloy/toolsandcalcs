import { peakAnalysisSourceMeasureModeResolve } from "./resonate_mode_config.js";
import { spectrumShowsPlayedNote } from "./resonate_played_note_rule.js";
import { independentTaps, playedWindows, type SampleRange } from "./resonate_tap_windows.js";
import type { noteSegmentationBuildFromWave } from "./resonate_note_segmentation.js";

type Notes = Awaited<ReturnType<typeof noteSegmentationBuildFromWave>>;
type State = Record<string, any>;

export async function playedRangesFromSegments(notes: Notes, rate: number): Promise<SampleRange[]> {
  const engine = (globalThis.window as any)?.createFftEngine?.({});
  if (!engine?.magnitude) return [];
  const played = [];
  for (const slice of notes.slices) {
    const pitch = notes.results.find(result => result.id === slice.id)?.f0;
    if (!Number.isFinite(pitch)) continue;
    const spectrum = await engine.magnitude(slice.samples, rate, { maxFreq: 1200, window: "hann" });
    if (spectrumShowsPlayedNote(spectrum.freqs, spectrum.mags, pitch)) played.push({ ...slice, played: true });
  }
  return playedWindows(played, rate);
}

export function instrumentPlayedRanges(state: State): SampleRange[] {
  if (peakAnalysisSourceMeasureModeResolve(state) !== "guitar") return [];
  return state.playedRanges || [];
}

export function eligibleTapIndexes(state: State): number[] {
  const taps: SampleRange[] = state.tapSegments || [];
  const accepted = new Set(independentTaps(taps, instrumentPlayedRanges(state), state.currentWave?.sampleRate));
  return taps.map((_, index) => index).filter(index => accepted.has(taps[index]));
}

// Keep full plucks out of the quiet-floor estimate, including tails after a transient.
export function decayEvents(state: State): SampleRange[] {
  const taps: SampleRange[] = state.tapSegments || [];
  const played = instrumentPlayedRanges(state);
  if (!played.length) return taps;
  const independent = independentTaps(taps, played, state.currentWave.sampleRate);
  return [...independent, ...played].sort((a, b) => a.start - b.start);
}
