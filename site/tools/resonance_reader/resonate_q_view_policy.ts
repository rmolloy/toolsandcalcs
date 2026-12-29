import type { ModeCard } from "./resonate_types.js";
import { measureModeNormalize } from "./resonate_mode_config.js";
import { resolveQForModeCards, spectralQFromMode, type DecayQFit } from "./resonate_q_measurement.js";
import { qSettingsResolve } from "./resonate_q_settings.js";

export function resolveQForViewModeCards<Card extends ModeCard>(state: Record<string, any>, cards: Card[], fit?: DecayQFit): Card[] {
  if (state.measureMode === "guitar") {
    const qSettings = { method: "decay", aggregation: "median" };
    return resolveQForModeCards({ ...state, qSettings }, cards, fit);
  }
  if (stockQSettingsAreApplicable(state) && qSettingsResolve(state).method === "decay") return resolveQForModeCards(state, cards, fit);
  if (measureModeNormalize(state.measureMode) === "peak_analysis") return cards.map((card) => resolveSelectedTapCardQ(state, card, fit));
  return cards.map(restoreSpectralCardQ);
}

function resolveSelectedTapCardQ<Card extends ModeCard>(state: Record<string, any>, card: Card, fit?: DecayQFit): Card {
  const data = fit?.(state, card);
  const tapIndex = data?.provenance?.tapIndex;
  return { ...card, q: data?.pending ? null : data?.result.Q ?? null, qEvidence: {
    method: "decay", aggregation: "selected_tap", spectralQ: spectralQFromMode(card),
    taps: tapIndex == null ? [] : [{ tapIndex, q: data?.result.Q ?? null, flags: data?.result.flags ?? [] }],
    ...(data?.pending ? { pending: true } : {}),
  } };
}

export function stockQSettingsAreApplicable(state: Record<string, any>): boolean {
  return ["plate_stock", "brace_stock"].includes(measureModeNormalize(state.measureMode));
}

function restoreSpectralCardQ<Card extends ModeCard>(card: Card): Card {
  if (!card.qEvidence) return card;
  const { qEvidence, ...spectralCard } = card;
  return { ...spectralCard, q: qEvidence.spectralQ } as Card;
}
