import { refreshFftFromState } from "./resonate_fft_refresh.js";
import { modeProfileResolveFromMeasureMode } from "./resonate_mode_config.js";
import { primaryRangeAutoSelectFromState } from "./resonate_primary_range_auto.js";
import { tapIndexesInAnalysisWindow } from "./resonate_q_measurement.js";
import { installRingdownWorkerProvider } from "./resonate_ringdown_worker_provider.js";
import { spectrumFftMaxHzResolve } from "./resonate_spectrum_config.js";
import type { SampleRange } from "./resonate_tap_windows.js";
import { detectTaps } from "./resonate_transient_detection.js";
import { sliceCurrentWaveFromState } from "./resonate_wave_slices.js";
import type { ModeCard } from "./resonate_types.js";

type Source = { wave: Float32Array | number[]; sampleRate: number };

export function instrumentRecordingState(source: Source, playedRanges: SampleRange[]) {
  const fullLengthMs = 1000 * source.wave.length / source.sampleRate;
  const currentWave = { ...source, fullLengthMs };
  const tapSegments = detectTaps(source.wave, source.sampleRate);
  const viewRangeMs = primaryRangeAutoSelectFromState(currentWave, { currentWave, tapSegments, playedRanges, measureMode: "guitar" });
  return { measureMode: "guitar", currentWave, tapSegments, viewRangeMs, playedRanges, lastModeCards: [] as ModeCard[] };
}

export async function measureInstrumentRecording(
  source: Source, playedRanges: SampleRange[], onComplete: (cards: ModeCard[]) => void,
) {
  const state = instrumentRecordingState(source, playedRanges);
  const taps = tapIndexesInAnalysisWindow(state).map(index => state.tapSegments[index]);
  if (!taps.length) return { taps, cards: [], dispose: () => {} };

  const provider = installRingdownWorkerProvider(state, publishCompletedCards);
  try {
    await refreshFftFromState({
      state, setStatus: () => {}, modeMeta: modeProfileResolveFromMeasureMode("guitar").meta,
      fftMaxHz: spectrumFftMaxHzResolve(), sliceCurrentWave: () => sliceCurrentWaveFromState(state),
    });
    if (!pending()) provider.dispose();
    return { taps, cards: state.lastModeCards, dispose: provider.dispose };
  } catch (error) {
    provider.dispose();
    throw error;
  }

  function pending() {
    return state.lastModeCards.some(card => card.qEvidence?.pending);
  }

  function publishCompletedCards() {
    if (pending()) return;
    provider.dispose();
    onComplete(state.lastModeCards);
  }
}
