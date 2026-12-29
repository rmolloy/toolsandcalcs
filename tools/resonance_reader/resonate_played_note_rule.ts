export const PLAYED_NOTE_PARTIALS_CHECKED = 3;
export const PLAYED_NOTE_PARTIALS_REQUIRED = 2;
export const PLAYED_NOTE_PARTIAL_FLOOR_DB = -20;
export const PARTIAL_SEARCH_REACH_RATIO = 0.02;

export function peakMagnitudeResolveNearFrequency(freqs: ArrayLike<number>, mags: ArrayLike<number>, frequencyHz: number): number {
  let peakMagnitude = 0;
  for (let index = 0; index < freqs.length; index += 1) {
    const isNear = Math.abs(freqs[index] - frequencyHz) <= frequencyHz * PARTIAL_SEARCH_REACH_RATIO;
    peakMagnitude = isNear ? Math.max(peakMagnitude, mags[index]) : peakMagnitude;
  }
  return peakMagnitude;
}

export function strongestMagnitudeResolve(mags: ArrayLike<number>): number {
  return Array.from(mags).reduce((strongest, magnitude) => Math.max(strongest, magnitude), 0);
}

export function partialLevelsDbResolveFromSpectrum(freqs: ArrayLike<number>, mags: ArrayLike<number>, fundamentalHz: number): number[] {
  const strongest = strongestMagnitudeResolve(mags);
  const partialNumbers = Array.from({ length: PLAYED_NOTE_PARTIALS_CHECKED }, (_unused, index) => index + 1);
  return partialNumbers.map((partialNumber) => {
    const magnitude = peakMagnitudeResolveNearFrequency(freqs, mags, fundamentalHz * partialNumber);
    return 20 * Math.log10(magnitude / strongest);
  });
}

export function spectrumShowsPlayedNote(freqs: ArrayLike<number>, mags: ArrayLike<number>, fundamentalHz: number | null): boolean {
  if (!Number.isFinite(fundamentalHz)) return false;
  const partialLevelsDb = partialLevelsDbResolveFromSpectrum(freqs, mags, fundamentalHz as number);
  const strongPartials = partialLevelsDb.filter((levelDb) => levelDb >= PLAYED_NOTE_PARTIAL_FLOOR_DB);
  if (strongPartials.length < PLAYED_NOTE_PARTIALS_REQUIRED) return false;
  if (strongPartials.length === PLAYED_NOTE_PARTIALS_CHECKED) return true;
  // Two octave-related modes alone are ambiguous when another strong mode lies below the proposed fundamental.
  return !hasStrongLowerMode(freqs, mags, fundamentalHz);
}

function hasStrongLowerMode(freqs: ArrayLike<number>, mags: ArrayLike<number>, pitch: number): boolean {
  const floor = strongestMagnitudeResolve(mags) * 10 ** (PLAYED_NOTE_PARTIAL_FLOOR_DB / 20);
  return Array.from(freqs).some((hz, index) => hz >= pitch / 4 && hz <= pitch * 0.75 && mags[index] >= floor);
}
