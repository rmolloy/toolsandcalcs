import { decayEvents, instrumentPlayedRanges } from "./resonate_instrument_taps.js";
import type { ModeCard } from "./resonate_types.js";
import type { analyzeAdaptiveRingdown, RingdownMath } from "./resonate_ringdown_adaptive.js";
import { analyzeObservedRingdown } from "./resonate_ringdown_observed.js";
import { peakAnalysisSourceMeasureModeResolve } from "./resonate_mode_config.js";
import { refineParabolicPeak } from "./resonate_mode_detection.js";
import { externalModelDestinationResolveFromMeasureMode } from "./resonate_model_destination.js";
import {
  resonanceSpectrumSmoothingEnabled,
  resonanceSpectrumLineWidthResolve,
  resonanceTapAveragingEnabled,
  resonanceParabolicPeakRefineEnabled,
} from "./resonate_debug_flags.js";
import { resolveColorHexFromRole, resolveColorRgbaFromRole } from "./resonate_color_roles.js";
import { stockMeasurementsPanelRender } from "./resonate_stock_measurements_panel.js";
import { stockPeakLabelsForSpecimen } from "./resonate_stock_peak_context.js";
import { resonanceLocalizedMessages } from "./resonate_localized_messages.js";
import { spectralQFromMode } from "./resonate_q_measurement.js";
import { reuseRingdownFit } from "./resonate_ringdown_cache.js";
import type { RingdownFitInput } from "./resonate_ringdown_worker_protocol.js";

type SpectrumLike = {
  freqs?: number[];
  dbs?: number[];
  mags?: number[];
};

type PlotlyLike = {
  react: (element: HTMLElement, data: unknown[], layout: Record<string, unknown>, config?: Record<string, unknown>) => unknown;
  relayout?: (element: HTMLElement, layout: Record<string, unknown>) => unknown;
  purge?: (element: HTMLElement) => unknown;
  Plots?: { resize?: (element: HTMLElement) => unknown };
};

type RingdownApi = Partial<RingdownMath> & {
  analyzeModeRingdown: (args: {
    buffer: ArrayLike<number>;
    sampleRate: number;
    targetFrequencyHz: number;
    spectrum?: SpectrumLike | null;
    modeBandwidthHz?: number | null;
    smoothWindowMs?: number;
    attackSkipMs?: number;
    fitFloorDb?: number;
  }) => PeakAnalysisRingdownResult;
};

type PeakAnalysisRingdownResult = {
  f0: number | null;
  tau: number | null;
  Q: number | null;
  deltaF: number | null;
  envelopeR2: number | null;
  slope: number | null;
  fitStartSec?: number | null;
  fitEndSec?: number | null;
  flags: string[];
  envelope: number[];
  response?: number[];
  timeAxis?: number[];
  sampleRate: number;
  attackSkipMs: number;
  smoothWindowMs: number;
  fitMethod?: "envelope" | "damped_sinusoid";
  isolationBandwidthHz?: number | null;
  evidence?: ReturnType<typeof analyzeAdaptiveRingdown>["evidence"];
};

export type PeakAnalysisRingdownData = {
  result: PeakAnalysisRingdownResult;
  provenance: PeakAnalysisRingdownProvenance;
  pending?: boolean;
};

type PeakAnalysisRingdownProvenance = {
  tapCount: number;
  tapIndex: number | null;
  windowMs: number;
  expectedWindowMs: number;
  limit: "expected" | "next_tap" | "recording_end";
  preOnsetMs: number;
  sampleRate: number;
  sampleCount: number;
  bandwidthHz: number | null;
};

const PEAK_RINGDOWN_DEFAULT_WINDOW_MS = 1200;
const PEAK_RINGDOWN_MIN_WINDOW_MS = PEAK_RINGDOWN_DEFAULT_WINDOW_MS;
const PEAK_RINGDOWN_MAX_WINDOW_MS = 3000;
const PEAK_RINGDOWN_PRE_ONSET_MS = 20;
const PEAK_RINGDOWN_NEXT_TAP_GUARD_MS = 20;
const PEAK_RINGDOWN_ATTACK_SKIP_MS = 40;
const PEAK_RINGDOWN_SMOOTH_MS = 5;
const PEAK_RINGDOWN_FIT_FLOOR_DB = 26;
const PEAK_ANALYSIS_FULL_RESPONSE_MAX_HZ = 500;
const PEAK_ANALYSIS_CANDIDATE_PROMINENCE_DB = 4.5;
const PEAK_ANALYSIS_CANDIDATE_NEIGHBOR_COUNT = 6;
const PEAK_ANALYSIS_CANDIDATE_MODE_MATCH_HZ = 3;
const PEAK_ANALYSIS_MEASURED_TRACE_LINE_WIDTH = 1;
const PEAK_ANALYSIS_WAVEFORM_COLOR = resolveColorHexFromRole("peakAnalysisWaveform");
const PEAK_ANALYSIS_PROJECTION_COLOR = resolveColorHexFromRole("peakAnalysisProjection");

type PeakAnalysisCandidate = ModeCard & {
  db: number;
};

export function peakAnalysisPanelInitialize(state: Record<string, any>) {
  peakAnalysisActionListenersAttach(state);
  peakAnalysisSelectionSyncFromState(state);
  peakAnalysisPanelRenderFromState(state);
}

export function peakAnalysisPanelRenderFromState(state: Record<string, any>) {
  const selectedMode = peakAnalysisSelectionSyncFromState(state);
  const ringdownData = peakAnalysisRingdownDataBuild(state, selectedMode);
  peakAnalysisPlotRender(state, selectedMode, ringdownData);
  peakAnalysisRingdownRender(ringdownData);
  stockMeasurementsPanelRender(state, selectedMode
    ? { key: selectedMode.key, freq: selectedMode.freq }
    : null);
  peakAnalysisActionsRender(state, selectedMode, ringdownData);
}

export function peakAnalysisCompletedQRenderFromState(state: Record<string, any>) {
  const selectedMode = peakAnalysisSelectionSyncFromState(state);
  const data = peakAnalysisRingdownDataBuild(state, selectedMode);
  peakAnalysisCompletedQAnnotationRefresh(selectedMode, data);
  peakAnalysisRingdownRender(data);
  peakAnalysisActionsRender(state, selectedMode, data);
}

function peakAnalysisCompletedQAnnotationRefresh(selectedMode: ModeCard | null, data: PeakAnalysisRingdownData | null) {
  const plot = peakAnalysisPlotElementGet() as (HTMLElement & Record<string, any>) | null;
  if (!selectedMode || !plot?.__peakAnalysisLatestData) return;
  plot.__peakAnalysisLatestData = { ...plot.__peakAnalysisLatestData, selectedDecayQ: true,
    selectedQ: data?.pending ? null : data?.result.Q ?? null };
  peakAnalysisQAnnotationPlotApply(plot);
}

function peakAnalysisQAnnotationPlotApply(plot: HTMLElement & Record<string, any>) {
  const Plotly = peakAnalysisPlotlyResolve();
  if (!Plotly?.relayout) return;
  plot.__peakAnalysisPlotReady = Promise.resolve(plot.__peakAnalysisPlotReady)
    .then(() => Plotly.relayout!(plot, { annotations: peakAnalysisQAnnotationsBuild(plot.__peakAnalysisLatestData) }))
    .catch(() => undefined);
}

export function peakAnalysisSelectionApplyFromModeKey(state: Record<string, any>, modeKey: string) {
  state.peakAnalysisSelectedKey = modeKey;
}

export function peakAnalysisCandidateSelectionApply(state: Record<string, any>, modeKey: string) {
  const candidate = peakAnalysisCardFindByKey(peakAnalysisCandidatesReadFromState(state), modeKey);
  if (!Number.isFinite(candidate?.freq)) return;
  peakAnalysisSelectionApplyFromModeKey(state, modeKey);
  if (typeof state.rerenderFromLastSpectrum === "function") {
    state.rerenderFromLastSpectrum({ skipDof: true });
    return;
  }
  peakAnalysisPanelRenderFromState(state);
}

export function peakAnalysisNextModeReview(state: Record<string, any>) {
  const candidates = peakAnalysisCandidatesReadFromState(state);
  if (!candidates.length) return null;
  const currentIndex = candidates.findIndex((candidate) => candidate.key === state.peakAnalysisSelectedKey);
  const nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % candidates.length;
  state.peakAnalysisSelectedKey = candidates[nextIndex].key;
  return candidates[nextIndex];
}

export function peakAnalysisPreviousModeReview(state: Record<string, any>) {
  const candidates = peakAnalysisCandidatesReadFromState(state);
  if (!candidates.length) return null;
  const currentIndex = candidates.findIndex((candidate) => candidate.key === state.peakAnalysisSelectedKey);
  const previousIndex = currentIndex <= 0 ? candidates.length - 1 : currentIndex - 1;
  state.peakAnalysisSelectedKey = candidates[previousIndex].key;
  return candidates[previousIndex];
}

export function peakAnalysisSpectrumReadFromState(state: Record<string, any>) {
  return state.lastSpectrum || state.lastSpectrumRaw || null;
}

export function peakAnalysisSelectionSyncFromState(state: Record<string, any>) {
  const candidates = peakAnalysisCandidatesReadFromState(state);
  const current = peakAnalysisCardFindByKey(candidates, state.peakAnalysisSelectedKey);
  if (current) return current;
  const cards = peakAnalysisCardsReadFromState(state);
  const fallback = peakAnalysisCardPreferredResolve(cards);
  state.peakAnalysisSelectedKey = fallback?.key ?? null;
  return peakAnalysisCardFindByKey(candidates, fallback?.key) || fallback;
}

export function peakAnalysisWidthHzResolveFromMode(mode: Pick<ModeCard, "freq" | "q" | "qEvidence"> | null | undefined) {
  const spectralQ = mode ? spectralQFromMode(mode) : null;
  if (!Number.isFinite(mode?.freq) || !Number.isFinite(spectralQ) || (spectralQ as number) <= 0) return null;
  return (mode?.freq as number) / (spectralQ as number);
}

export function peakAnalysisRingdownDataBuild(state: Record<string, any>, selectedMode: ModeCard | null): PeakAnalysisRingdownData | null {
  if (typeof state.ringdownDataRead === "function") return state.ringdownDataRead(state, selectedMode);
  const api = peakAnalysisRingdownApiResolve();
  const adaptive = new URLSearchParams(String(globalThis.window?.location?.search || "")).get("ringdownMethod") !== "legacy";
  const input = peakAnalysisRingdownInputBuild(state, selectedMode, adaptive);
  if (!api || !input) return null;
  return peakAnalysisRingdownFitReuse(state, selectedMode!, input, api, adaptive);
}

function peakAnalysisRingdownFitReuse(
  state: Record<string, any>, selectedMode: ModeCard,
  input: NonNullable<ReturnType<typeof peakAnalysisRingdownInputBuild>>, api: RingdownApi, adaptive: boolean,
): PeakAnalysisRingdownData | null {
  return reuseRingdownFit(input.wave as object, [
    api.analyzeModeRingdown, api.transformComplex, api.fitDampedSinusoid, adaptive,
    input.wave.length, input.provenance.sampleRate, JSON.stringify(decayEvents(state)),
    JSON.stringify(peakAnalysisNeighborFrequenciesRead(state, selectedMode.freq as number)),
    adaptive ? null : JSON.stringify(peakAnalysisSpectrumReadFromState(state)),
  ], JSON.stringify([selectedMode.freq, input.selectedStart, input.provenance]),
  () => peakAnalysisRingdownFitCalculate(state, selectedMode, input, api, adaptive));
}

function peakAnalysisRingdownFitCalculate(
  state: Record<string, any>, selectedMode: ModeCard,
  input: NonNullable<ReturnType<typeof peakAnalysisRingdownInputBuild>>, api: RingdownApi, adaptive: boolean,
): PeakAnalysisRingdownData | null {
  try {
    if (adaptive) return peakAnalysisAdaptiveDataBuild(state, selectedMode, input, api);
    return {
      result: api.analyzeModeRingdown({
        buffer: input.buffer,
        sampleRate: input.provenance.sampleRate,
        targetFrequencyHz: selectedMode.freq as number,
        spectrum: peakAnalysisSpectrumReadFromState(state),
        modeBandwidthHz: input.provenance.bandwidthHz,
        smoothWindowMs: PEAK_RINGDOWN_SMOOTH_MS,
        attackSkipMs: PEAK_RINGDOWN_ATTACK_SKIP_MS,
        fitFloorDb: PEAK_RINGDOWN_FIT_FLOOR_DB,
      }),
      provenance: input.provenance,
    };
  } catch {
    return null;
  }
}

function peakAnalysisAdaptiveDataBuild(
  state: Record<string, any>, selectedMode: ModeCard,
  input: NonNullable<ReturnType<typeof peakAnalysisRingdownInputBuild>>, api: RingdownApi,
): PeakAnalysisRingdownData | null {
  if (!api.transformComplex || !api.fitDampedSinusoid) return null;
  const result = analyzeObservedRingdown({
    buffer: input.buffer, wave: input.wave, sampleRate: input.provenance.sampleRate,
    targetFrequencyHz: selectedMode.freq as number, spectralWidthHz: input.provenance.bandwidthHz,
    neighborFrequencies: peakAnalysisNeighborFrequenciesRead(state, selectedMode.freq as number),
    taps: decayEvents(state), selectedStart: input.selectedStart, onsetSec: input.onsetSec,
  }, api as RingdownMath);
  return { result, provenance: input.provenance };
}

function peakAnalysisRingdownInputBuild(state: Record<string, any>, selectedMode: ModeCard | null, adaptive = false) {
  const input = peakAnalysisRingdownWindowBuild(state, selectedMode, adaptive);
  if (!input) return null;
  const buffer = Float32Array.from({ length: input.provenance.sampleCount }, (_, index) => Number(input.wave[input.startSample + index]) || 0);
  return { ...input, buffer };
}

export function peakAnalysisRingdownRequestBuild(state: Record<string, any>, selectedMode: ModeCard | null) {
  const adaptive = new URLSearchParams(String(globalThis.window?.location?.search || "")).get("ringdownMethod") !== "legacy";
  const window = peakAnalysisRingdownWindowBuild(state, selectedMode, adaptive);
  if (!window) return null;
  const input: RingdownFitInput = {
    method: adaptive ? "adaptive" : "legacy",
    targetFrequencyHz: selectedMode!.freq as number,
    spectralWidthHz: window.provenance.bandwidthHz,
    neighborFrequencies: peakAnalysisNeighborFrequenciesRead(state, selectedMode!.freq as number),
    taps: decayEvents(state), selectedStart: window.selectedStart, onsetSec: window.onsetSec,
    startSample: window.startSample, sampleCount: window.provenance.sampleCount,
    ...(adaptive ? {} : { spectrum: peakAnalysisSpectrumReadFromState(state) }),
  };
  return { wave: window.wave as ArrayLike<number> & object, provenance: window.provenance, input };
}

function peakAnalysisRingdownWindowBuild(state: Record<string, any>, selectedMode: ModeCard | null, adaptive: boolean) {
  if (!Number.isFinite(selectedMode?.freq)) return null;
  const wave = peakAnalysisWaveReadFromState(state);
  const sampleRate = Number(state.currentWave?.sampleRate);
  if (!wave?.length || !Number.isFinite(sampleRate) || sampleRate <= 0) return null;
  const tap = peakAnalysisTapWindowResolve(state, sampleRate);
  const expectedWindowMs = adaptive ? PEAK_RINGDOWN_MAX_WINDOW_MS : peakAnalysisRingdownExpectedWindowMsResolve(selectedMode);
  const sampleWindow = peakAnalysisRingdownSampleWindowBuild(wave, sampleRate, tap?.start ?? 0, tap?.nextStart ?? null, expectedWindowMs);
  if (!sampleWindow.sampleCount) return null;
  return {
    startSample: sampleWindow.start,
    wave,
    selectedStart: tap?.start ?? 0,
    onsetSec: Math.min((tap?.start ?? 0) / sampleRate, PEAK_RINGDOWN_PRE_ONSET_MS / 1000),
    provenance: {
      tapCount: Array.isArray(state.tapSegments) ? state.tapSegments.length : 0,
      tapIndex: tap?.index ?? null,
      windowMs: sampleWindow.windowMs,
      expectedWindowMs,
      limit: sampleWindow.limit,
      preOnsetMs: PEAK_RINGDOWN_PRE_ONSET_MS,
      sampleRate,
      sampleCount: sampleWindow.sampleCount,
      bandwidthHz: peakAnalysisWidthHzResolveFromMode(selectedMode),
    },
  };
}

function peakAnalysisContextAveragingLabelBuild() {
  return resonanceTapAveragingEnabled()
    ? resonanceLocalizedMessages.peakAnalysisAveragingPowerMean
    : resonanceLocalizedMessages.peakAnalysisAveragingSingleTap;
}

function peakAnalysisContextSmoothingLabelBuild() {
  return resonanceSpectrumSmoothingEnabled()
    ? resonanceLocalizedMessages.peakAnalysisSmoothingOn
    : resonanceLocalizedMessages.peakAnalysisSmoothingOff;
}

function peakAnalysisQLabelBuild(q: number | null) {
  if (!Number.isFinite(q)) return "—";
  return `Q ${Math.round(q as number)}`;
}

function peakAnalysisPlotRender(state: Record<string, any>, selectedMode: ModeCard | null, ringdownData: PeakAnalysisRingdownData | null) {
  const plot = peakAnalysisPlotElementGet();
  if (!plot) return;
  const responseData = peakAnalysisFullResponseDataBuild(
    peakAnalysisSpectrumReadFromState(state),
    selectedMode,
    peakAnalysisCandidatesReadFromState(state),
    ringdownData,
  );
  if (!responseData) {
    plot.hidden = true;
    peakAnalysisPlotClear(plot);
    return;
  }
  plot.hidden = false;
  peakAnalysisPlotApply(plot, responseData, state);
}

function peakAnalysisFullResponseDataBuild(
  spectrum: SpectrumLike | null | undefined,
  selectedMode: ModeCard | null,
  candidates: PeakAnalysisCandidate[],
  ringdownData: PeakAnalysisRingdownData | null,
) {
  if (!selectedMode || !Number.isFinite(selectedMode.freq)) return null;
  const freqs = Array.isArray(spectrum?.freqs) ? spectrum?.freqs : [];
  const dbs = peakAnalysisDbsResolveFromSpectrum(spectrum);
  if (!freqs.length || freqs.length !== dbs.length) return null;
  const centerHz = selectedMode.freq as number;
  const points = freqs.reduce<Array<{ freq: number; db: number }>>((rows, freq, index) => {
    const db = dbs[index];
    if (!Number.isFinite(freq) || !Number.isFinite(db)) return rows;
    if (freq < 0 || freq > PEAK_ANALYSIS_FULL_RESPONSE_MAX_HZ) return rows;
    rows.push({ freq, db });
    return rows;
  }, []);
  if (!points.length) return null;
  const selectedPoint = peakAnalysisPointNearestResolve(points, centerHz);
  const candidatePoints = candidates.reduce<Array<{ key: string; label: string; x: number; y: number; q: number | null; widthHz: number | null }>>((rows, candidate) => {
    if (candidate.key === selectedMode.key || !Number.isFinite(candidate.freq)) return rows;
    const point = peakAnalysisPointNearestResolve(points, candidate.freq as number);
    rows.push({
      key: candidate.key,
      label: candidate.label,
      x: point.freq,
      y: point.db,
      q: spectralQFromMode(candidate),
      widthHz: peakAnalysisWidthHzResolveFromMode(candidate),
    });
    return rows;
  }, []);
  return {
    x: points.map((point) => point.freq),
    y: points.map((point) => point.db),
    selectedX: selectedPoint.freq,
    selectedY: selectedPoint.db,
    selectedQ: ringdownData?.pending ? null : ringdownData?.result.Q ?? null,
    selectedDecayQ: true,
    widthHz: peakAnalysisWidthHzResolveFromMode(selectedMode),
    candidates: candidatePoints,
  };
}

export function peakAnalysisCandidatesBuild(
  spectrum: SpectrumLike | null | undefined,
  modeCards: ModeCard[],
  estimateQ: ((freqs: number[], dbs: number[], peak: { freq: number; db: number }) => number | null) | null = null,
) {
  const points = peakAnalysisSpectrumPointsBuild(spectrum);
  if (!points.length) return peakAnalysisModeCandidatesBuild(modeCards, []);
  const detected = peakAnalysisDetectedCandidatesBuild(points, modeCards, estimateQ);
  const resolved = peakAnalysisNearbyCandidatesConsolidate(detected);
  return peakAnalysisModeCandidatesBuild(modeCards, resolved).sort((left, right) => (left.freq || 0) - (right.freq || 0));
}

function peakAnalysisCandidatesReadFromState(state: Record<string, any>) {
  return stockPeakLabelsForSpecimen(state, peakAnalysisUnresolvedCandidatesRead(state));
}

function peakAnalysisUnresolvedCandidatesRead(state: Record<string, any>) {
  return peakAnalysisCandidatesBuild(
    peakAnalysisSpectrumReadFromState(state),
    peakAnalysisCardsReadFromState(state),
    state.analysisBoundary?.estimateQFromDb || null,
  );
}

function peakAnalysisNeighborFrequenciesRead(state: Record<string, any>, targetFrequencyHz: number) {
  const spectrum = peakAnalysisSpectrumReadFromState(state);
  const frequencies = peakAnalysisCandidatesBuild(spectrum, []).map((candidate) => candidate.freq as number);
  const nearest = [...frequencies].sort((left, right) => Math.abs(left - targetFrequencyHz) - Math.abs(right - targetFrequencyHz))[0];
  const binWidth = Math.abs(Number(spectrum?.freqs?.[1]) - Number(spectrum?.freqs?.[0])) || 0.5;
  return frequencies.filter((frequency) => frequency !== nearest || Math.abs(frequency - targetFrequencyHz) > binWidth);
}

function peakAnalysisSpectrumPointsBuild(spectrum: SpectrumLike | null | undefined) {
  const freqs = Array.isArray(spectrum?.freqs) ? spectrum.freqs : [];
  const dbs = peakAnalysisDbsResolveFromSpectrum(spectrum);
  if (freqs.length !== dbs.length) return [];
  return freqs.reduce<Array<{ freq: number; db: number }>>((rows, freq, index) => {
    const db = dbs[index];
    if (!Number.isFinite(freq) || !Number.isFinite(db)) return rows;
    if (freq < 0 || freq > PEAK_ANALYSIS_FULL_RESPONSE_MAX_HZ) return rows;
    rows.push({ freq, db });
    return rows;
  }, []);
}

function peakAnalysisDetectedCandidatesBuild(
  points: Array<{ freq: number; db: number }>,
  modeCards: ModeCard[],
  estimateQ: ((freqs: number[], dbs: number[], peak: { freq: number; db: number }) => number | null) | null,
) {
  const freqs = points.map((point) => point.freq);
  const dbs = points.map((point) => point.db);
  return points.reduce<PeakAnalysisCandidate[]>((candidates, point, index) => {
    if (!peakAnalysisLocalPeakIsDetected(points, index)) return candidates;
    const mode = peakAnalysisModeNearFrequencyResolve(modeCards, point.freq);
    candidates.push({
      key: mode?.key || `spectrum-peak-${index}`,
      kind: mode?.kind || "custom",
      label: mode?.label || resonanceLocalizedMessages.peakAnalysisCandidateLabel,
      freq: mode?.freq ?? peakAnalysisDetectedFrequencyResolve(freqs, dbs, index),
      note: mode?.note || null,
      cents: mode?.cents || null,
      q: mode?.qEvidence ? mode.q : mode?.q ?? estimateQ?.(freqs, dbs, point) ?? null,
      ...(mode?.qEvidence ? { qEvidence: mode.qEvidence } : {}),
      wolfRisk: mode?.wolfRisk || null,
      db: point.db,
    });
    return candidates;
  }, []);
}

function peakAnalysisDetectedFrequencyResolve(freqs: number[], dbs: number[], index: number) {
  if (!resonanceParabolicPeakRefineEnabled()) return freqs[index];
  return refineParabolicPeak(freqs, dbs, index)?.freq ?? freqs[index];
}

function peakAnalysisNearbyCandidatesConsolidate(candidates: PeakAnalysisCandidate[]) {
  return [...candidates]
    .sort((left, right) => (left.freq || 0) - (right.freq || 0))
    .reduce<PeakAnalysisCandidate[]>((resolved, candidate) => {
      const previous = resolved[resolved.length - 1];
      const previousWidthHz = peakAnalysisWidthHzResolveFromMode(previous);
      const candidateWidthHz = peakAnalysisWidthHzResolveFromMode(candidate);
      const samePeak = Number.isFinite(previousWidthHz)
        && Number.isFinite(candidateWidthHz)
        && (candidate.freq as number) - (previous?.freq as number) <= Math.min(previousWidthHz as number, candidateWidthHz as number) / 2;
      if (!previous || !samePeak) {
        resolved.push(candidate);
        return resolved;
      }
      if (candidate.db > previous.db) resolved[resolved.length - 1] = candidate;
      return resolved;
    }, []);
}

function peakAnalysisLocalPeakIsDetected(points: Array<{ freq: number; db: number }>, index: number) {
  if (index <= 0 || index >= points.length - 1) return false;
  const point = points[index];
  if (!(point.db > points[index - 1].db && point.db > points[index + 1].db)) return false;
  return peakAnalysisLocalProminenceDbResolve(points, index) >= PEAK_ANALYSIS_CANDIDATE_PROMINENCE_DB;
}

function peakAnalysisLocalProminenceDbResolve(points: Array<{ freq: number; db: number }>, index: number) {
  const start = Math.max(0, index - PEAK_ANALYSIS_CANDIDATE_NEIGHBOR_COUNT);
  const end = Math.min(points.length - 1, index + PEAK_ANALYSIS_CANDIDATE_NEIGHBOR_COUNT);
  const neighbors = points
    .slice(start, end + 1)
    .filter((_point, neighborIndex) => neighborIndex !== index - start)
    .map((point) => point.db)
    .sort((left, right) => left - right);
  if (!neighbors.length) return 0;
  const middle = Math.floor(neighbors.length / 2);
  const baseline = neighbors.length % 2 ? neighbors[middle] : (neighbors[middle - 1] + neighbors[middle]) / 2;
  return points[index].db - baseline;
}

function peakAnalysisModeCandidatesBuild(
  modeCards: ModeCard[],
  candidates: PeakAnalysisCandidate[],
) {
  return modeCards.reduce<PeakAnalysisCandidate[]>((rows, mode) => {
    if (!Number.isFinite(mode.freq) || rows.some((candidate) => candidate.key === mode.key)) return rows;
    rows.push({
      ...mode,
      kind: mode.kind || "built-in",
      freq: mode.freq,
      q: mode.q ?? null,
      db: 0,
    });
    return rows;
  }, [...candidates]);
}

function peakAnalysisModeNearFrequencyResolve(modeCards: ModeCard[], frequencyHz: number) {
  return modeCards.find((mode) => Number.isFinite(mode.freq) && Math.abs((mode.freq as number) - frequencyHz) <= PEAK_ANALYSIS_CANDIDATE_MODE_MATCH_HZ) || null;
}

function peakAnalysisDbsResolveFromSpectrum(spectrum: SpectrumLike | null | undefined) {
  if (Array.isArray(spectrum?.dbs)) return spectrum.dbs as number[];
  const mags = Array.isArray(spectrum?.mags) ? spectrum.mags : [];
  return mags.map((magnitude) => 20 * Math.log10(Math.max(Number(magnitude) || 0, 1e-12)));
}

function peakAnalysisPointNearestResolve(points: Array<{ freq: number; db: number }>, centerHz: number) {
  return points.reduce((best, point) => {
    if (!best) return point;
    return Math.abs(point.freq - centerHz) < Math.abs(best.freq - centerHz) ? point : best;
  }, null as { freq: number; db: number } | null)!;
}

function peakAnalysisPlotApply(
  plot: HTMLElement,
  data: {
    x: number[];
    y: number[];
    selectedX: number;
    selectedY: number;
    selectedQ: number | null;
    selectedDecayQ?: boolean;
    widthHz: number | null;
    candidates: Array<{ key: string; label: string; x: number; y: number; q: number | null; widthHz: number | null }>;
  },
  state: Record<string, any>,
) {
  const Plotly = peakAnalysisPlotlyResolve();
  if (!Plotly?.react) return;
  const plotAny = plot as any;
  plotAny.__peakAnalysisState = state;
  plotAny.__peakAnalysisLatestData = data;
  plotAny.__peakAnalysisPlotNeedsRedraw = true;
  if (plotAny.__peakAnalysisPlotDrawing) return;
  plotAny.__peakAnalysisPlotReady = peakAnalysisPlotDrainLatest(plot, Plotly);
}

function peakAnalysisPlotDraw(
  plot: HTMLElement,
  Plotly: PlotlyLike,
  data: {
    x: number[];
    y: number[];
    selectedX: number;
    selectedY: number;
    selectedQ: number | null;
    selectedDecayQ?: boolean;
    widthHz: number | null;
    candidates: Array<{ key: string; label: string; x: number; y: number; q: number | null; widthHz: number | null }>;
  },
) {
  const drawResult = Plotly.react(
    plot,
    peakAnalysisTracesBuild(data),
    peakAnalysisLayoutBuild(data),
    { displayModeBar: false, responsive: true },
  );
  const plotAny = plot as any;
  if (typeof plotAny.removeAllListeners === "function") plotAny.removeAllListeners("plotly_click");
  if (typeof plotAny.on === "function") {
    plotAny.__peakAnalysisCandidateSelectionListener = (event: any) => {
      const modeKey = event?.points?.[0]?.customdata;
      if (typeof modeKey !== "string") return;
      peakAnalysisCandidateSelectionApply(plotAny.__peakAnalysisState, modeKey);
    };
    plotAny.on("plotly_click", plotAny.__peakAnalysisCandidateSelectionListener);
  }
  return Promise.resolve(drawResult)
    .catch(() => undefined)
    .then(() => peakAnalysisPlotResize(plot, Plotly));
}

async function peakAnalysisPlotDrainLatest(plot: HTMLElement, Plotly: PlotlyLike) {
  const plotAny = plot as any;
  plotAny.__peakAnalysisPlotDrawing = true;
  try {
    while (plotAny.__peakAnalysisPlotNeedsRedraw) {
      plotAny.__peakAnalysisPlotNeedsRedraw = false;
      await peakAnalysisPlotDraw(plot, Plotly, plotAny.__peakAnalysisLatestData);
    }
  } finally {
    plotAny.__peakAnalysisPlotDrawing = false;
  }
}

function peakAnalysisPlotResize(plot: HTMLElement, Plotly: PlotlyLike) {
  try {
    const resizeResult = Plotly.Plots?.resize?.(plot);
    return Promise.resolve(resizeResult).catch(() => undefined);
  } catch {
    return undefined;
  }
}

function peakAnalysisRingdownRender(data: PeakAnalysisRingdownData | null) {
  const provenance = peakAnalysisProvenanceElementGet();
  const plot = peakAnalysisRingdownPlotElementGet();
  if (!data || data.pending) {
    if (provenance) provenance.textContent = "";
    if (plot) {
      plot.hidden = true;
      peakAnalysisPlotClear(plot);
    }
    return;
  }
  if (provenance) provenance.textContent = peakAnalysisProvenanceTextBuild(data.provenance, data.result);
  peakAnalysisRingdownPlotRender(plot, data);
}

function peakAnalysisActionsRender(
  state: Record<string, any>,
  selectedMode: ModeCard | null,
  data: PeakAnalysisRingdownData | null,
) {
  const actions = peakAnalysisActionsElementGet();
  if (!actions) return;
  peakAnalysisActionButtonsSetEnabled(actions, Boolean(selectedMode), Boolean(data && !data.pending));
  const candidates = peakAnalysisCandidatesReadFromState(state);
  const selectedIndex = candidates.findIndex((candidate) => candidate.key === selectedMode?.key);
  const position = document.getElementById("peak_analysis_position");
  if (position) {
    position.textContent = selectedIndex < 0
      ? resonanceLocalizedMessages.peakAnalysisPositionEmpty
      : resonanceLocalizedMessages.peakAnalysisPositionTemplate
        .replace("{current}", String(selectedIndex + 1))
        .replace("{total}", String(candidates.length));
  }
  peakAnalysisModelLinkRender(state);
}

function peakAnalysisActionListenersAttach(state: Record<string, any>) {
  peakAnalysisActionButtonListen("peak_analysis_previous", () => {
    const previous = peakAnalysisPreviousModeReview(state);
    if (!previous) return;
    peakAnalysisStatusSet(resonanceLocalizedMessages.peakAnalysisReviewingTemplate.replace(
      "{label}",
      previous.label || resonanceLocalizedMessages.peakAnalysisPreviousFallback,
    ));
    peakAnalysisPanelRenderFromState(state);
  });
  peakAnalysisActionButtonListen("peak_analysis_next", () => peakAnalysisReviewNextApply(state));
  peakAnalysisActionButtonListen("peak_analysis_export_data", () => peakAnalysisEvidenceExport(state));
}

function peakAnalysisActionButtonListen(id: string, listener: () => void) {
  const button = document.getElementById(id) as HTMLButtonElement | null;
  const buttonAny = button as (HTMLButtonElement & { __peakAnalysisListenerAttached?: boolean }) | null;
  if (!buttonAny || buttonAny.__peakAnalysisListenerAttached) return;
  buttonAny.__peakAnalysisListenerAttached = true;
  buttonAny.addEventListener("click", listener);
}

function peakAnalysisReviewNextApply(state: Record<string, any>) {
  const next = peakAnalysisNextModeReview(state);
  if (!next) return;
  peakAnalysisStatusSet(resonanceLocalizedMessages.peakAnalysisReviewingTemplate.replace(
    "{label}",
    next.label || resonanceLocalizedMessages.peakAnalysisNextFallback,
  ));
  peakAnalysisPanelRenderFromState(state);
}

function peakAnalysisEvidenceExport(state: Record<string, any>) {
  const selectedMode = peakAnalysisSelectionSyncFromState(state);
  const data = peakAnalysisRingdownDataBuild(state, selectedMode);
  if (!selectedMode || !data || data.pending) return;
  peakAnalysisJsonDownload(
    peakAnalysisEvidenceFilenameBuild(selectedMode),
    peakAnalysisEvidencePayloadBuild(state, selectedMode, data),
  );
  peakAnalysisStatusSet(resonanceLocalizedMessages.peakAnalysisEvidenceExported);
}

function peakAnalysisEvidencePayloadBuild(
  state: Record<string, any>,
  selectedMode: ModeCard,
  data: PeakAnalysisRingdownData,
) {
  return {
    selectedMode,
    provenance: data.provenance,
    spectral: {
      widthHz: peakAnalysisWidthHzResolveFromMode(selectedMode),
      smoothing: peakAnalysisContextSmoothingLabelBuild(),
      averaging: peakAnalysisContextAveragingLabelBuild(),
      sourceMode: peakAnalysisSourceMeasureModeResolve(state),
    },
    decay: {
      tau: data.result.tau,
      Q: data.result.Q,
      deltaF: data.result.deltaF,
      confidence: peakAnalysisRingdownConfidenceLabelBuild(data.result),
      envelopeR2: data.result.envelopeR2,
      fitStartSec: data.result.fitStartSec ?? null,
      fitEndSec: data.result.fitEndSec ?? null,
      flags: data.result.flags,
      evidence: data.result.evidence,
    },
  };
}

function peakAnalysisEvidenceFilenameBuild(selectedMode: ModeCard) {
  const label = String(selectedMode.label || selectedMode.key || "peak").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `peak-q-${label || "peak"}.json`;
}

function peakAnalysisJsonDownload(filename: string, payload: Record<string, unknown>) {
  const scope = window as typeof window & { URL?: typeof URL };
  if (typeof Blob === "undefined" || !scope.URL?.createObjectURL) return;
  const blob = new Blob([`${JSON.stringify(payload, null, 2)}\n`], { type: "application/json" });
  const url = scope.URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  scope.URL.revokeObjectURL?.(url);
}

function peakAnalysisActionButtonsSetEnabled(actions: HTMLElement, canNavigate: boolean, canExport: boolean) {
  actions.querySelectorAll<HTMLButtonElement>("button").forEach((button) => {
    button.disabled = !canNavigate || (button.id === "peak_analysis_export_data" && !canExport);
  });
}

function peakAnalysisModelLinkRender(state: Record<string, any>) {
  const link = peakAnalysisModelLinkElementGet();
  if (!link) return;
  const destination = externalModelDestinationResolveFromMeasureMode(peakAnalysisSourceMeasureModeResolve(state));
  link.hidden = !destination.showModelRow;
  link.href = destination.href;
  link.textContent = destination.label;
}

function peakAnalysisStatusSet(text: string) {
  const status = (window as any).ResonateStatus;
  if (typeof status?.setStatus === "function") status.setStatus(text);
}

function peakAnalysisRingdownConfidenceLabelBuild(result: PeakAnalysisRingdownResult) {
  if (result.evidence?.rejected) {
    return resonanceLocalizedMessages.peakAnalysisConfidenceUnavailable;
  }
  if (result.evidence && result.flags.length) {
    return resonanceLocalizedMessages.peakAnalysisConfidenceProvisional;
  }
  if (!Number.isFinite(result.envelopeR2) || !Number.isFinite(result.Q)) {
    return resonanceLocalizedMessages.peakAnalysisConfidenceWeak;
  }
  if ((result.envelopeR2 as number) >= 0.92) {
    return resonanceLocalizedMessages.peakAnalysisConfidenceStrong;
  }
  if ((result.envelopeR2 as number) >= 0.85) {
    return resonanceLocalizedMessages.peakAnalysisConfidenceUsable;
  }
  return resonanceLocalizedMessages.peakAnalysisConfidenceWeak;
}

function peakAnalysisProvenanceTextBuild(
  provenance: PeakAnalysisRingdownProvenance,
  result: PeakAnalysisRingdownResult,
) {
  const tapLabel = provenance.tapIndex === null
    ? resonanceLocalizedMessages.peakAnalysisProvenanceFullFileStart
    : resonanceLocalizedMessages.peakAnalysisProvenanceTapTemplate
      .replace("{tapNumber}", String(provenance.tapIndex + 1))
      .replace("{tapCount}", String(Math.max(provenance.tapCount, provenance.tapIndex + 1)));
  const spectralBandwidth = Number.isFinite(provenance.bandwidthHz)
    ? resonanceLocalizedMessages.peakAnalysisProvenanceSpectralBandwidthTemplate.replace(
      "{bandwidthHz}",
      (provenance.bandwidthHz as number).toFixed(2),
    )
    : resonanceLocalizedMessages.peakAnalysisProvenanceAutomaticBandwidth;
  const isolationBandwidth = Number.isFinite(result.isolationBandwidthHz)
    ? resonanceLocalizedMessages.peakAnalysisProvenanceIsolationBandwidthTemplate.replace(
      "{bandwidthHz}",
      (result.isolationBandwidthHz as number).toFixed(2),
    )
    : null;
  const bandwidth = [spectralBandwidth, isolationBandwidth].filter(Boolean).join(" · ");
  const limit = provenance.limit === "next_tap"
    ? resonanceLocalizedMessages.peakAnalysisProvenanceNextTapLimit
    : provenance.limit === "recording_end"
      ? resonanceLocalizedMessages.peakAnalysisProvenanceRecordingEndsLimit
      : "";
  const window = resonanceLocalizedMessages.peakAnalysisProvenanceWindowTemplate
    .replace("{seconds}", (provenance.windowMs / 1000).toFixed(2))
    .replace("{limit}", limit);
  return resonanceLocalizedMessages.peakAnalysisProvenanceSourceTemplate
    .replace("{tapLabel}", tapLabel)
    .replace("{window}", window)
    .replace("{preOnsetMs}", String(provenance.preOnsetMs))
    .replace("{bandwidth}", bandwidth)
    .replace("{sampleRateHz}", provenance.sampleRate.toLocaleString())
    .replace("{adaptiveStatus}", peakAnalysisAdaptiveStatusText(result));
}

function peakAnalysisAdaptiveStatusText(result: PeakAnalysisRingdownResult) {
  if (!result.evidence) return "";
  const labels: Record<string, string> = {
    insufficient_decay: resonanceLocalizedMessages.peakAnalysisProvenanceTooLittleDecay,
    non_decaying: resonanceLocalizedMessages.peakAnalysisProvenanceNoConsistentDecay,
    overlapping_modes: resonanceLocalizedMessages.peakAnalysisProvenanceOverlappingPeaks,
    filter_sensitive: resonanceLocalizedMessages.peakAnalysisProvenanceFilterSensitive,
    unstable_decay: resonanceLocalizedMessages.peakAnalysisProvenancePoorFit,
    target_not_observed: resonanceLocalizedMessages.peakAnalysisProvenanceTargetNotObserved,
  };
  const reasons = result.flags.map((flag) => labels[flag]).filter(Boolean);
  const fit = result.evidence.rejected
    ? resonanceLocalizedMessages.peakAnalysisProvenanceDecayFitUnavailableTemplate.replace(
      "{reasons}",
      reasons.join(", "),
    )
    : resonanceLocalizedMessages.peakAnalysisProvenanceAdaptiveFit;
  return resonanceLocalizedMessages.peakAnalysisProvenanceAdaptiveStatusTemplate
    .replace("{fit}", fit)
    .replace("{noiseStatus}", result.evidence.noise.status);
}

function peakAnalysisRingdownPlotRender(plot: HTMLElement | null, data: PeakAnalysisRingdownData) {
  if (!plot) return;
  const Plotly = peakAnalysisPlotlyResolve();
  const plotData = peakAnalysisRingdownPlotDataBuild(data.result);
  if (!Plotly?.react || !plotData) {
    plot.hidden = true;
    peakAnalysisPlotClear(plot);
    return;
  }
  plot.hidden = false;
  const plotAny = plot as any;
  plotAny.__peakAnalysisRingdownLatestData = { plotData, result: data.result };
  plotAny.__peakAnalysisRingdownNeedsRedraw = true;
  if (plotAny.__peakAnalysisRingdownDrawing) return;
  plotAny.__peakAnalysisRingdownReady = peakAnalysisRingdownPlotDrainLatest(plot, Plotly);
}

function peakAnalysisRingdownPlotDraw(
  plot: HTMLElement,
  Plotly: PlotlyLike,
  data: {
    plotData: {
      x: number[];
      response: number[];
      envelope: number[];
      fit: { x: number[]; y: number[] } | null;
    };
    result: PeakAnalysisRingdownResult;
  },
) {
  const drawResult = Plotly.react(
    plot,
    peakAnalysisRingdownTracesBuild(data.plotData),
    peakAnalysisRingdownLayoutBuild(data.plotData, data.result),
    { displayModeBar: false, responsive: true },
  );
  return Promise.resolve(drawResult)
    .catch(() => undefined)
    .then(() => peakAnalysisPlotResize(plot, Plotly));
}

async function peakAnalysisRingdownPlotDrainLatest(plot: HTMLElement, Plotly: PlotlyLike) {
  const plotAny = plot as any;
  plotAny.__peakAnalysisRingdownDrawing = true;
  try {
    while (plotAny.__peakAnalysisRingdownNeedsRedraw) {
      plotAny.__peakAnalysisRingdownNeedsRedraw = false;
      await peakAnalysisRingdownPlotDraw(plot, Plotly, plotAny.__peakAnalysisRingdownLatestData);
    }
  } finally {
    plotAny.__peakAnalysisRingdownDrawing = false;
  }
}

function peakAnalysisRingdownPlotDataBuild(result: PeakAnalysisRingdownResult) {
  if (!Array.isArray(result.envelope) || !result.envelope.length || !Number.isFinite(result.sampleRate)) return null;
  const envelope = result.envelope.map((value) => Math.max(0, Number(value) || 0));
  const x = peakAnalysisRingdownTimeAxisBuild(result, envelope.length);
  const response = peakAnalysisRingdownResponseBuild(result, envelope.length);
  const fit = peakAnalysisRingdownFitLineBuild({ x, envelope, result });
  return { x, response, envelope, fit };
}

function peakAnalysisRingdownTimeAxisBuild(result: PeakAnalysisRingdownResult, sampleCount: number) {
  if (Array.isArray(result.timeAxis) && result.timeAxis.length === sampleCount) {
    return result.timeAxis.map((value) => Number(value) || 0);
  }
  const durationSec = (sampleCount * Math.max(1, Math.floor(((result.sampleRate || 1) * PEAK_RINGDOWN_DEFAULT_WINDOW_MS) / 1000 / sampleCount))) / result.sampleRate;
  return Array.from({ length: sampleCount }, (_value, index) => durationSec * (index / Math.max(1, sampleCount - 1)));
}

function peakAnalysisRingdownResponseBuild(result: PeakAnalysisRingdownResult, sampleCount: number) {
  if (!Array.isArray(result.response) || result.response.length !== sampleCount) return [];
  return result.response.map((value) => Number(value) || 0);
}

function peakAnalysisRingdownFitLineBuild(args: { x: number[]; envelope: number[]; result: PeakAnalysisRingdownResult }) {
  const { x, envelope, result } = args;
  if (!Number.isFinite(result.slope) || x.length < 2 || envelope.length < 2) return null;
  const fitWindow = peakAnalysisRingdownFitWindowResolve(x, result);
  const foundStartIndex = x.findIndex((value) => value >= fitWindow.start);
  const startIndex = foundStartIndex >= 0 ? foundStartIndex : 0;
  const foundEndIndex = peakAnalysisRingdownFitEndIndexResolve(x, fitWindow.end);
  const endIndex = Math.max(startIndex, foundEndIndex >= 0 ? foundEndIndex : x.length - 1);
  if (endIndex - startIndex < 1) return null;
  const y0 = Math.max(envelope[startIndex] ?? envelope[0] ?? 0, 1e-6);
  const x0 = x[startIndex] ?? x[0] ?? 0;
  const slope = result.slope as number;
  const fitX = peakAnalysisRingdownFitProjectionAxisBuild({
    observed: x.slice(startIndex, endIndex + 1),
    slope,
    startAmplitude: y0,
  });
  return {
    x: fitX,
    y: fitX.map((value) => y0 * Math.exp(slope * (value - x0))),
  };
}

function peakAnalysisRingdownFitProjectionAxisBuild(args: { observed: number[]; slope: number; startAmplitude: number }) {
  const lastObserved = args.observed[args.observed.length - 1];
  const firstObserved = args.observed[0];
  if (!Number.isFinite(lastObserved) || !Number.isFinite(firstObserved) || args.slope >= 0 || args.startAmplitude <= 0) {
    return args.observed;
  }
  const decayFloorRatio = Math.pow(10, -PEAK_RINGDOWN_FIT_FLOOR_DB / 20);
  const projectionEnd = firstObserved + Math.log(decayFloorRatio) / args.slope;
  if (!Number.isFinite(projectionEnd) || projectionEnd <= lastObserved) return args.observed;
  const extensionCount = 120;
  const extension = Array.from(
    { length: extensionCount },
    (_value, index) => lastObserved + ((projectionEnd - lastObserved) * (index + 1)) / extensionCount,
  );
  return [...args.observed, ...extension];
}

function peakAnalysisRingdownFitEndIndexResolve(x: number[], fitEndSec: number) {
  for (let index = x.length - 1; index >= 0; index -= 1) {
    if (x[index] <= fitEndSec) return index;
  }
  return -1;
}

function peakAnalysisRingdownFitWindowResolve(x: number[], result: PeakAnalysisRingdownResult) {
  const fallbackStart = Math.max(0, (result.attackSkipMs || PEAK_RINGDOWN_ATTACK_SKIP_MS) / 1000);
  const fallbackEnd = x[x.length - 1] ?? fallbackStart;
  const start = Number(result.fitStartSec);
  const end = Number(result.fitEndSec);
  if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
    return { start: Math.max(0, start), end: Math.min(fallbackEnd, end) };
  }
  return { start: fallbackStart, end: fallbackEnd };
}

function peakAnalysisRingdownTracesBuild(data: {
  x: number[];
  response: number[];
  envelope: number[];
  fit: { x: number[]; y: number[] } | null;
}) {
  const traces: Record<string, unknown>[] = [
    ...(data.response.length
      ? [
          {
            x: data.x,
            y: data.response,
            type: "scatter",
            mode: "lines",
            line: { color: PEAK_ANALYSIS_WAVEFORM_COLOR, width: 1 },
            opacity: 0.82,
            hovertemplate: "%{x:.3f} s<br>%{y:.3f}<extra></extra>",
            name: resonanceLocalizedMessages.peakAnalysisRingdownSelectedResponseTrace,
          },
        ]
      : []),
    {
      x: data.x,
      y: data.envelope,
      type: "scatter",
      mode: "lines",
      line: { color: PEAK_ANALYSIS_PROJECTION_COLOR, width: 2.2 },
      hovertemplate: "%{x:.3f} s<br>%{y:.3f}<extra></extra>",
      name: resonanceLocalizedMessages.peakAnalysisRingdownEnvelopeTrace,
    },
  ];
  if (data.fit) {
    traces.push({
      x: data.fit.x,
      y: data.fit.y,
      type: "scatter",
      mode: "lines",
      line: { color: PEAK_ANALYSIS_PROJECTION_COLOR, width: 1.7, dash: "dash" },
      hovertemplate: `${resonanceLocalizedMessages.peakAnalysisRingdownFitLabel}<br>%{x:.3f} s<br>%{y:.3f}<extra></extra>`,
      name: resonanceLocalizedMessages.peakAnalysisRingdownDecayFitTrace,
    });
  }
  return traces;
}

function peakAnalysisRingdownLayoutBuild(data: { x: number[]; response: number[]; fit: { x: number[]; y: number[] } | null }, result: PeakAnalysisRingdownResult) {
  return {
    margin: { l: 54, r: 18, t: 24, b: 42 },
    paper_bgcolor: "rgba(0,0,0,0)",
    plot_bgcolor: "rgba(0,0,0,0)",
    font: { color: "rgba(230, 233, 239, 0.85)" },
    xaxis: {
      title: resonanceLocalizedMessages.peakAnalysisRingdownSecondsAxis,
      gridcolor: "rgba(255,255,255,0.08)",
      zeroline: false,
      range: peakAnalysisRingdownXAxisRangeBuild([...data.x, ...(data.fit?.x || [])]),
    },
    yaxis: {
      title: resonanceLocalizedMessages.peakAnalysisRingdownAmplitudeAxis,
      gridcolor: "rgba(255,255,255,0.08)",
      zeroline: false,
      ...(data.response.length ? { range: [-1.35, 1.35] } : {}),
    },
    showlegend: false,
    shapes: peakAnalysisRingdownFitWindowShapesBuild(data.x, result),
  };
}

function peakAnalysisRingdownXAxisRangeBuild(x: number[]) {
  const first = x[0];
  const last = x[x.length - 1];
  if (!Number.isFinite(first) || !Number.isFinite(last) || last <= first) return undefined;
  const padding = Math.max(0.02, (last - first) * 0.06);
  return [Math.max(0, first), last + padding];
}

function peakAnalysisRingdownFitWindowShapesBuild(x: number[], result: PeakAnalysisRingdownResult) {
  if (!x.length || !Number.isFinite(result.slope)) return [];
  const fitWindow = peakAnalysisRingdownFitWindowResolve(x, result);
  return [
    {
      type: "line",
      x0: fitWindow.start,
      x1: fitWindow.start,
      y0: 0,
      y1: 1,
      yref: "paper",
      line: { color: resolveColorRgbaFromRole("peakAnalysisProjection", 0.62), width: 1, dash: "dot" },
      layer: "below",
    },
    {
      type: "line",
      x0: fitWindow.end,
      x1: fitWindow.end,
      y0: 0,
      y1: 1,
      yref: "paper",
      line: { color: resolveColorRgbaFromRole("peakAnalysisProjection", 0.38), width: 1, dash: "dot" },
      layer: "below",
    },
  ];
}

function peakAnalysisTracesBuild(data: {
  x: number[];
  y: number[];
  selectedX: number;
  selectedY: number;
  candidates: Array<{ key: string; label: string; x: number; y: number; q: number | null; widthHz: number | null }>;
}) {
  const candidateKeysByFrequency = new Map(data.candidates.map((candidate) => [candidate.x, candidate.key]));
  return [
    {
      x: data.x,
      y: data.y,
      customdata: data.x.map((frequency) => candidateKeysByFrequency.get(frequency) ?? null),
      type: "scatter",
      mode: "lines",
      line: { color: resolveColorHexFromRole("fftLine"), width: resonanceSpectrumLineWidthResolve(PEAK_ANALYSIS_MEASURED_TRACE_LINE_WIDTH) },
      hovertemplate: "%{x:.1f} Hz<br>%{y:.2f} dB<extra></extra>",
      name: resonanceLocalizedMessages.peakAnalysisFrequencyResponseTrace,
    },
    {
      x: data.candidates.map((candidate) => candidate.x),
      y: data.candidates.map((candidate) => candidate.y),
      customdata: data.candidates.map((candidate) => candidate.key),
      text: data.candidates.map((candidate) => {
        const q = peakAnalysisQLabelBuild(candidate.q);
        const width = Number.isFinite(candidate.widthHz) ? ` · BW ${(candidate.widthHz as number).toFixed(2)} Hz` : "";
        return `${candidate.label}<br>${candidate.x.toFixed(1)} Hz<br>${q}${width}`;
      }),
      type: "scatter",
      mode: "markers",
      marker: { color: "rgba(198, 205, 216, 0.76)", size: 8, line: { color: "rgba(15, 17, 24, 0.9)", width: 1.25 } },
      hovertemplate: "%{text}<extra></extra>",
      name: resonanceLocalizedMessages.peakAnalysisCandidatesTrace,
    },
    {
      x: [data.selectedX],
      y: [data.selectedY],
      type: "scatter",
      mode: "markers",
      marker: { color: "#f5c46f", size: 9, line: { color: "rgba(15, 17, 24, 0.9)", width: 1.5 } },
      hovertemplate: `${resonanceLocalizedMessages.peakAnalysisSelectedTrace}<br>%{x:.1f} Hz<br>%{y:.2f} dB<extra></extra>`,
      name: resonanceLocalizedMessages.peakAnalysisSelectedTrace,
    },
  ];
}

function peakAnalysisLayoutBuild(data: { selectedX: number; selectedY: number; selectedQ: number | null; selectedDecayQ?: boolean; widthHz: number | null }) {
  const halfWidth = Number.isFinite(data.widthHz) ? (data.widthHz as number) / 2 : null;
  return {
    margin: { l: 54, r: 18, t: 24, b: 42 },
    paper_bgcolor: "rgba(0,0,0,0)",
    plot_bgcolor: "rgba(0,0,0,0)",
    font: { color: "rgba(230, 233, 239, 0.85)" },
    xaxis: {
      title: "Hz",
      gridcolor: "rgba(255,255,255,0.08)",
      zeroline: false,
      range: [0, PEAK_ANALYSIS_FULL_RESPONSE_MAX_HZ],
      fixedrange: true,
    },
    yaxis: {
      title: "dB",
      gridcolor: "rgba(255,255,255,0.08)",
      zeroline: false,
    },
    showlegend: false,
    shapes: halfWidth
      ? [
          peakAnalysisBandwidthShapeBuild(data.selectedX - halfWidth, data.selectedX + halfWidth),
          peakAnalysisBandEdgeShapeBuild(data.selectedX - halfWidth),
          peakAnalysisBandEdgeShapeBuild(data.selectedX + halfWidth),
          peakAnalysisReferenceLineShapeBuild(data.selectedY - 3),
        ]
      : [],
    annotations: peakAnalysisQAnnotationsBuild(data),
  };
}

function peakAnalysisBandwidthShapeBuild(leftHz: number, rightHz: number) {
  return {
    type: "rect",
    x0: leftHz,
    x1: rightHz,
    y0: 0,
    y1: 1,
    yref: "paper",
    fillcolor: "rgba(245, 196, 111, 0.12)",
    line: { width: 0 },
    layer: "below",
  };
}

function peakAnalysisBandEdgeShapeBuild(x: number) {
  return {
    type: "line",
    x0: x,
    x1: x,
    y0: 0,
    y1: 1,
    yref: "paper",
    line: { color: "rgba(245, 196, 111, 0.36)", width: 1.2, dash: "dot" },
  };
}

function peakAnalysisWaveReadFromState(state: Record<string, any>) {
  const wave = state.currentWave?.wave || state.currentWave?.samples;
  return wave?.length ? wave as ArrayLike<number> : null;
}

function peakAnalysisTapWindowResolve(state: Record<string, any>, sampleRate: number) {
  const taps = Array.isArray(state.tapSegments) ? state.tapSegments : [];
  const selectedIndex = peakAnalysisSelectedTapIndexResolve(state, taps, sampleRate);
  const eligibleIndexes = selectedIndex === null ? taps.map((_tap, index) => index) : [selectedIndex];
  for (const index of eligibleIndexes) {
    const tap = peakAnalysisTapWindowBuild(taps[index], index, sampleRate);
    if (!tap) continue;
    const nextTap = peakAnalysisTapWindowBuild(taps[index + 1], index + 1, sampleRate);
    const pluck = instrumentPlayedRanges(state).find(range => range.start > tap.start);
    const next = Math.min(nextTap?.start ?? Infinity, pluck?.start ?? Infinity);
    return { ...tap, nextStart: Number.isFinite(next) ? next : null };
  }
  return null;
}

function peakAnalysisSelectedTapIndexResolve(state: Record<string, any>, taps: unknown[], sampleRate: number) {
  const selectedIndex = Number(state.peakAnalysisSelectedTapIndex);
  if (!Number.isInteger(selectedIndex) || selectedIndex < 0 || selectedIndex >= taps.length) return null;
  return peakAnalysisTapWindowBuild(taps[selectedIndex], selectedIndex, sampleRate) ? selectedIndex : null;
}

function peakAnalysisTapWindowBuild(tap: any, index: number, sampleRate: number) {
  const start = Number(tap?.start);
  if (Number.isFinite(start) && start >= 0) return { start, index };
  const startMs = Number(tap?.startMs);
  if (Number.isFinite(startMs) && startMs >= 0) return { start: Math.round((startMs / 1000) * sampleRate), index };
  return null;
}

function peakAnalysisRingdownExpectedWindowMsResolve(selectedMode: ModeCard | null) {
  if (!Number.isFinite(selectedMode?.freq) || !Number.isFinite(selectedMode?.q) || (selectedMode?.q as number) <= 0) {
    return PEAK_RINGDOWN_DEFAULT_WINDOW_MS;
  }
  const tauSec = (selectedMode?.q as number) / (Math.PI * (selectedMode?.freq as number));
  const floorDecaySec = tauSec * Math.log(10) * (PEAK_RINGDOWN_FIT_FLOOR_DB / 20);
  const captureMs = PEAK_RINGDOWN_PRE_ONSET_MS + PEAK_RINGDOWN_ATTACK_SKIP_MS + floorDecaySec * 1000;
  return Math.min(PEAK_RINGDOWN_MAX_WINDOW_MS, Math.max(PEAK_RINGDOWN_MIN_WINDOW_MS, Math.round(captureMs)));
}

function peakAnalysisRingdownSampleWindowBuild(
  wave: ArrayLike<number>,
  sampleRate: number,
  tapStartSample: number,
  nextTapStartSample: number | null,
  windowMs: number,
) {
  const preOnsetSamples = Math.round((PEAK_RINGDOWN_PRE_ONSET_MS / 1000) * sampleRate);
  const nextTapGuardSamples = Math.round((PEAK_RINGDOWN_NEXT_TAP_GUARD_MS / 1000) * sampleRate);
  const windowSamples = Math.round((windowMs / 1000) * sampleRate);
  const start = Math.max(0, Math.round(tapStartSample) - preOnsetSamples);
  const expectedEnd = start + windowSamples;
  const nextTapEnd = Number.isFinite(nextTapStartSample)
    ? Math.max(start, Math.round(nextTapStartSample as number) - nextTapGuardSamples)
    : Infinity;
  const end = Math.min(wave.length, expectedEnd, nextTapEnd);
  const sampleCount = Math.max(0, end - start);
  const limit: PeakAnalysisRingdownProvenance["limit"] = end === expectedEnd ? "expected" : end === nextTapEnd ? "next_tap" : "recording_end";
  return { start, sampleCount, windowMs: Math.round((sampleCount / sampleRate) * 1000), limit };
}

function peakAnalysisReferenceLineShapeBuild(referenceDb: number) {
  return {
    type: "line",
    x0: 0,
    x1: 1,
    xref: "paper",
    y0: referenceDb,
    y1: referenceDb,
    line: { color: "rgba(245, 196, 111, 0.62)", width: 1.2, dash: "dash" },
  };
}

function peakAnalysisQAnnotationsBuild(data: { selectedX: number; selectedY: number; selectedQ: number | null; selectedDecayQ?: boolean; widthHz: number | null }) {
  return [
    {
      x: data.selectedX,
      y: data.selectedY,
      text: peakAnalysisQAnnotationTextBuild(data.selectedX, data.selectedQ, data.widthHz, data.selectedDecayQ),
      showarrow: true,
      arrowhead: 2,
      ax: 0,
      ay: -34,
      bgcolor: "rgba(15, 17, 24, 0.82)",
      bordercolor: "rgba(245, 196, 111, 0.45)",
      borderwidth: 1,
      borderpad: 5,
      font: { color: "rgba(255,255,255,0.92)", size: 13 },
    },
    {
      x: 1,
      xref: "paper",
      xanchor: "right",
      y: data.selectedY - 3,
      text: "-3 dB",
      showarrow: false,
      bgcolor: "rgba(15, 17, 24, 0.74)",
      bordercolor: "rgba(245, 196, 111, 0.28)",
      borderwidth: 1,
      borderpad: 3,
      font: { color: "rgba(245, 196, 111, 0.86)", size: 11 },
    },
  ];
}

function peakAnalysisQAnnotationTextBuild(frequencyHz: number, q: number | null, widthHz: number | null, decay = false) {
  const frequencyText = `${frequencyHz.toFixed(1)} Hz`;
  const qText = `Q ${Number.isFinite(q) ? Math.round(q as number) : "—"}`;
  if (decay) return `${frequencyText}<br>${qText} · ${resonanceLocalizedMessages.peakAnalysisRingdownDecayFitTrace}${peakAnalysisSpectralBandwidthTextBuild(widthHz)}`;
  if (!Number.isFinite(widthHz)) return `${frequencyText}<br>${qText}`;
  return `${frequencyText}<br>${qText} · BW ${(widthHz as number).toFixed(2)} Hz`;
}

function peakAnalysisSpectralBandwidthTextBuild(widthHz: number | null) {
  if (!Number.isFinite(widthHz)) return "";
  return `<br>${resonanceLocalizedMessages.peakAnalysisProvenanceSpectralBandwidthTemplate.replace("{bandwidthHz}", (widthHz as number).toFixed(2))}`;
}

function peakAnalysisPlotClear(plot: HTMLElement) {
  const Plotly = peakAnalysisPlotlyResolve();
  Plotly?.purge?.(plot);
}

function peakAnalysisCardsReadFromState(state: Record<string, any>) {
  return Array.isArray(state.lastModeCards) ? state.lastModeCards as ModeCard[] : [];
}

function peakAnalysisCardFindByKey(cards: ModeCard[], key: unknown) {
  if (typeof key !== "string" || !key) return null;
  return cards.find((card) => card.key === key) || null;
}

function peakAnalysisCardPreferredResolve(cards: ModeCard[]) {
  return cards.find((card) => Number.isFinite(card.freq)) || cards[0] || null;
}

function peakAnalysisPlotElementGet() {
  return document.getElementById("plot_peak_analysis") as HTMLElement | null;
}

function peakAnalysisRingdownPlotElementGet() {
  return document.getElementById("plot_peak_ringdown") as HTMLElement | null;
}

function peakAnalysisProvenanceElementGet() {
  return document.getElementById("peak_analysis_provenance") as HTMLElement | null;
}

function peakAnalysisActionsElementGet() {
  return document.getElementById("peak_analysis_actions") as HTMLElement | null;
}

function peakAnalysisModelLinkElementGet() {
  return document.getElementById("peak_analysis_open_model") as HTMLAnchorElement | null;
}

function peakAnalysisPlotlyResolve() {
  const scope = window as typeof window & { Plotly?: PlotlyLike };
  return scope.Plotly || null;
}

function peakAnalysisRingdownApiResolve() {
  const scope = (typeof window !== "undefined" ? window : globalThis) as typeof globalThis & { ModalRingdown?: RingdownApi };
  return scope.ModalRingdown || null;
}
