import { refreshFftFromState } from "./resonate_fft_refresh.js?rev=7b8b08ed5ec7";
import { modeProfileResolveFromMeasureMode } from "./resonate_mode_config.js?rev=7b8b08ed5ec7";
import { primaryRangeAutoSelectFromState } from "./resonate_primary_range_auto.js?rev=7b8b08ed5ec7";
import { tapIndexesInAnalysisWindow } from "./resonate_q_measurement.js?rev=7b8b08ed5ec7";
import { installRingdownWorkerProvider } from "./resonate_ringdown_worker_provider.js?rev=7b8b08ed5ec7";
import { spectrumFftMaxHzResolve } from "./resonate_spectrum_config.js?rev=7b8b08ed5ec7";
import { detectTaps } from "./resonate_transient_detection.js?rev=7b8b08ed5ec7";
import { sliceCurrentWaveFromState } from "./resonate_wave_slices.js?rev=7b8b08ed5ec7";
export function instrumentRecordingState(source, playedRanges) {
    const fullLengthMs = 1000 * source.wave.length / source.sampleRate;
    const currentWave = { ...source, fullLengthMs };
    const tapSegments = detectTaps(source.wave, source.sampleRate);
    const viewRangeMs = primaryRangeAutoSelectFromState(currentWave, { currentWave, tapSegments, playedRanges, measureMode: "guitar" });
    return { measureMode: "guitar", currentWave, tapSegments, viewRangeMs, playedRanges, lastModeCards: [] };
}
export async function measureInstrumentRecording(source, playedRanges, onComplete) {
    const state = instrumentRecordingState(source, playedRanges);
    const taps = tapIndexesInAnalysisWindow(state).map(index => state.tapSegments[index]);
    if (!taps.length)
        return { taps, cards: [], dispose: () => { } };
    const provider = installRingdownWorkerProvider(state, publishCompletedCards);
    try {
        await refreshFftFromState({
            state, setStatus: () => { }, modeMeta: modeProfileResolveFromMeasureMode("guitar").meta,
            fftMaxHz: spectrumFftMaxHzResolve(), sliceCurrentWave: () => sliceCurrentWaveFromState(state),
        });
        if (!pending())
            provider.dispose();
        return { taps, cards: state.lastModeCards, dispose: provider.dispose };
    }
    catch (error) {
        provider.dispose();
        throw error;
    }
    function pending() {
        return state.lastModeCards.some(card => card.qEvidence?.pending);
    }
    function publishCompletedCards() {
        if (pending())
            return;
        provider.dispose();
        onComplete(state.lastModeCards);
    }
}
