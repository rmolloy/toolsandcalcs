import { peakAnalysisSourceMeasureModeResolve } from "./resonate_mode_config.js?rev=7b8b08ed5ec7";
import { spectrumShowsPlayedNote } from "./resonate_played_note_rule.js?rev=7b8b08ed5ec7";
import { independentTaps, playedWindows } from "./resonate_tap_windows.js?rev=7b8b08ed5ec7";
export async function playedRangesFromSegments(notes, rate) {
    const engine = globalThis.window?.createFftEngine?.({});
    if (!engine?.magnitude)
        return [];
    const played = [];
    for (const slice of notes.slices) {
        const pitch = notes.results.find(result => result.id === slice.id)?.f0;
        if (!Number.isFinite(pitch))
            continue;
        const spectrum = await engine.magnitude(slice.samples, rate, { maxFreq: 1200, window: "hann" });
        if (spectrumShowsPlayedNote(spectrum.freqs, spectrum.mags, pitch))
            played.push({ ...slice, played: true });
    }
    return playedWindows(played, rate);
}
export function instrumentPlayedRanges(state) {
    if (peakAnalysisSourceMeasureModeResolve(state) !== "guitar")
        return [];
    return state.playedRanges || [];
}
export function eligibleTapIndexes(state) {
    const taps = state.tapSegments || [];
    const accepted = new Set(independentTaps(taps, instrumentPlayedRanges(state), state.currentWave?.sampleRate));
    return taps.map((_, index) => index).filter(index => accepted.has(taps[index]));
}
// Keep full plucks out of the quiet-floor estimate, including tails after a transient.
export function decayEvents(state) {
    const taps = state.tapSegments || [];
    const played = instrumentPlayedRanges(state);
    if (!played.length)
        return taps;
    const independent = independentTaps(taps, played, state.currentWave.sampleRate);
    return [...independent, ...played].sort((a, b) => a.start - b.start);
}
