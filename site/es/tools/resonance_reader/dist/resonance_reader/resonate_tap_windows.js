export const TAP_SPECTRUM_SECONDS = 0.35;
export function playedWindows(notes, rate) {
    return notes.filter(note => note.played).map(note => ({
        start: Math.floor(note.startMs * rate / 1000),
        end: Math.ceil(note.endMs * rate / 1000),
    }));
}
export function independentTaps(taps, played, rate) {
    const size = Math.round(rate * TAP_SPECTRUM_SECONDS);
    return taps.filter(tap => !played.some(note => tap.start < note.end && tap.start + size > note.start));
}
