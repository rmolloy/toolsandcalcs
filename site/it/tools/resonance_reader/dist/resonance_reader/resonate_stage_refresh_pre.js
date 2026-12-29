import { independentTaps } from "./resonate_tap_windows.js?rev=7b8b08ed5ec7";
import { resonanceFftMinSamplesResolve, resonanceFftWindowResolve, resonanceTapAveragingEnabled } from "./resonate_debug_flags.js?rev=7b8b08ed5ec7";
export async function stageRefreshPreRun(args) {
    const engine = args.fftFactory({});
    const candidates = args.signal.detectTaps(args.wave, args.sampleRate);
    const offset = Math.floor(Math.max(0, args.startMs || 0) / 1000 * args.sampleRate);
    const played = (args.playedRanges || []).map(({ start, end }) => ({ start: start - offset, end: end - offset }));
    const taps = independentTaps(candidates, played, args.sampleRate);
    const fftOptions = {
        maxFreq: args.fftMaxHz,
        minFftSamples: resonanceFftMinSamplesResolve(),
        window: resonanceFftWindowResolve(),
    };
    const directSpectrum = await engine.magnitude(args.wave, args.sampleRate, fftOptions);
    let spectrum = directSpectrum;
    if (tapAveragingAllowedForRefresh(args.allowTapAveraging) && taps.length && resonanceTapAveragingEnabled()) {
        const averaged = await args.signal.averageTapSpectra(args.wave, args.sampleRate, taps, engine);
        if (averaged?.freqs?.length) {
            spectrum = { freqs: averaged.freqs, mags: averaged.mags, dbs: averaged.dbs };
        }
    }
    return { directSpectrum, spectrum, taps };
}
function tapAveragingAllowedForRefresh(allowTapAveraging) {
    return allowTapAveraging !== false;
}
