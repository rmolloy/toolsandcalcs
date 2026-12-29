import { resonanceModeCardHtml } from "../common/resonance_mode_card.js";
import { overlayToggleShouldRender } from "./resonate_overlay_gate.js";
import type { ModeCard } from "./resonate_types.js";
import { peakAnalysisSourceMeasureModeResolve } from "./resonate_mode_config.js";
import { resonanceLocalizedMessages } from "./resonate_localized_messages.js";

export type ModeMeta = { label: string; aliasHtml: string; aliasText: string; tooltip: string; color: string };

export type ModeCardDeps = {
  state: Record<string, any>;
  modeMeta: Record<string, ModeMeta>;
};

type ModeCardFormatters = {
  formatProximity: (c: number | null) => { label: string; tone: string } | null;
  formatQ: (q: number | null) => string;
};

export function modeCardsHtmlBuild(modes: ModeCard[], deps: ModeCardDeps, editingKey: string | null) {
  const formatters = modeCardFormattersBuild();
  const modeCardsHtml = modes.map((m) => modeCardHtmlBuildFromMode(m, deps, editingKey, formatters)).join("");
  return `${modeCardsHtml}${modeCardAddCustomHtmlBuild()}`;
}

export function modeBehaviorHtmlBuild(mode: ModeCard) {
  const formatters = modeCardFormattersBuild();
  return modeBehaviorHtmlBuildFromMode(mode, formatters.formatProximity(mode.cents), formatters.formatQ);
}

function modeCardAddCustomHtmlBuild() {
  return `
    <button class="mode-card mode-custom mode-card-add" type="button" aria-label="${resonanceLocalizedMessages.modeCardsAddCustomAriaLabel}">
      <span class="mode-card-add-plus" aria-hidden="true">+</span>
      <span class="mode-card-add-title">${resonanceLocalizedMessages.modeCardsAddMode}</span>
    </button>
  `;
}

function modeCardFormattersBuild(): ModeCardFormatters {
  const formatProximity = (c: number | null) => {
    if (!Number.isFinite(c)) return null;
    const abs = Math.abs(c as number);
    return modeProximityLabelBuildFromAbsCents(abs);
  };
  const formatQ = (q: number | null) => modeQLabelBuildFromValue(q);
  return { formatProximity, formatQ };
}

function modeQLabelBuildFromValue(q: number | null) {
  if (!Number.isFinite(q)) return "Q —";
  return `Q ${Math.round(q as number)}`;
}

const MODE_PROXIMITY_TIERS = [
  { limit: 10, label: resonanceLocalizedMessages.modeCardsWolfLikely, tone: "high" },
  { limit: 15, label: resonanceLocalizedMessages.modeCardsWolfPossible, tone: "med" },
  { limit: 25, label: resonanceLocalizedMessages.modeCardsWolfPossible, tone: "low" },
] as const;

function modeProximityLabelBuildFromAbsCents(cents: number) {
  const tier = MODE_PROXIMITY_TIERS.find((entry) => cents <= entry.limit);
  if (!tier) return null;
  return { label: modeProximityLabelTextFromTier(tier.label), tone: tier.tone };
}

function modeProximityLabelTextFromTier(label: string) {
  return resonanceLocalizedMessages.modeCardsWolfTemplate.replace("{likelihood}", label);
}

function modeCardHtmlBuildFromMode(m: ModeCard, deps: ModeCardDeps, editingKey: string | null, formatters: ModeCardFormatters) {
  const proximity = formatters.formatProximity(m.cents);
  return resonanceModeCardHtml({
    key: m.key, custom: m.kind === "custom", selected: deps.state.peakAnalysisSelectedKey === m.key,
    frequency: m.freq, note: m.note, cents: m.cents,
    headerHtml: modeCardHeaderHtmlBuildFromMode(m, deps),
    behaviorHtml: modeBehaviorHtmlBuildFromMode(m, proximity, formatters.formatQ),
    targetHtml: modeTargetHtmlBuildFromMode(m, editingKey),
  });
}

function modeCardHeaderHtmlBuildFromMode(m: ModeCard, deps: ModeCardDeps) {
  return `${modeCardActionHtmlBuildFromMode(m)}${modeTitleHtmlBuildFromMode(m, deps)}`;
}

function modeCardActionHtmlBuildFromMode(m: ModeCard) {
  if (m.kind === "custom") {
    return `<button class="mode-card-delete" type="button" data-mode="${m.key}" title="${resonanceLocalizedMessages.modeCardsDeleteCustomTitle}">X</button>`;
  }
  return `<div class="pencil" title="${resonanceLocalizedMessages.modeCardsReassignPeakTitle}">✎</div>`;
}

function modeOverrideResetHtmlBuildFromMode(m: ModeCard) {
  if (!Number.isFinite(m.peakOverrideHz)) return "";
  return ` <a class="mode-override-reset" href="#" data-mode="${m.key}">${resonanceLocalizedMessages.modeCardsReset}</a>`;
}

function escapeHtmlAttr(text: string) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/\n/g, "&#10;");
}

function modeTitleHtmlBuildFromMode(m: ModeCard, deps: ModeCardDeps) {
  if (m.kind === "custom") return modeTitleHtmlBuildFromCustomMode(m);
  const stockLongLabel = modeCardStockLongLabelBuild(m, deps.state);
  const currentLabel = stockLongLabel || deps.modeMeta[m.key]?.label || m.label;
  const tooltip = escapeHtmlAttr(deps.modeMeta[m.key]?.tooltip || currentLabel);
  const aliasHtml = deps.modeMeta[m.key]?.aliasHtml || "";
  return `
    <h3>
      <span class="mode-title" tabindex="0" data-tooltip="${tooltip}">
        <span class="mode-dot"></span>
        <span>${currentLabel}</span>
        ${stockLongLabel ? "" : `<span class="mode-alias">${aliasHtml}</span>`}
      </span>
    </h3>
  `;
}

function modeCardStockLongLabelBuild(mode: ModeCard, state: Record<string, any>) {
  if (mode.key !== "long" || peakAnalysisSourceMeasureModeResolve(state) !== "brace_stock") return null;
  const confirmedFrequency = state.braceStockConfirmedLongMode?.frequencyHz;
  if (!Number.isFinite(confirmedFrequency) || !Number.isFinite(mode.freq)) {
    return resonanceLocalizedMessages.modeCardsSuggestedLong;
  }
  return Math.abs(confirmedFrequency - Number(mode.freq)) < 0.05
    ? resonanceLocalizedMessages.modeCardsConfirmedLong
    : resonanceLocalizedMessages.modeCardsSuggestedLong;
}

function modeTitleHtmlBuildFromCustomMode(m: ModeCard) {
  return `
    <h3>
      <span class="mode-title mode-title-custom">
        <span class="mode-dot"></span>
        <span>${m.label}</span>
      </span>
    </h3>
  `;
}

function modeBehaviorHtmlBuildFromMode(
  m: ModeCard,
  proximity: { label: string; tone: string } | null,
  formatQ: (q: number | null) => string,
) {
  if (m.isPeak === false) {
    return `<span class="behavior">${resonanceLocalizedMessages.modeCardsNoPeak}</span>`;
  }
  const wolf = proximity ? ` • ${proximity.label}` : "";
  if (m.qEvidence?.pending) return `<span class="behavior" aria-busy="true">Q …${wolf}</span>`;
  if (m.qEvidence?.aggregation === "median") {
    const taps = m.qEvidence.taps;
    const accepted = taps.filter(tap => Number.isFinite(tap.q) && tap.q > 0).length;
    const median = document.querySelector("#settings_q_aggregation option[value=median]")?.textContent || "";
    const proximityLine = proximity ? `<br>${proximity.label}` : "";
    return `<span class="behavior">${median} ${formatQ(m.q)} · ${accepted}/${taps.length}${proximityLine}</span>`;
  }
  return `<span class="behavior">${formatQ(m.q)}${wolf}</span>`;
}

function modeTargetHtmlBuildFromMode(m: ModeCard, editingKey: string | null) {
  if (m.kind === "custom") {
    return `<a class="mode-target-link mode-custom-value-link" href="#" data-mode="${m.key}">${resonanceLocalizedMessages.modeCardsSetValue}</a>`;
  }
  if (!modeTargetRenderAllowed()) return modeTargetResetRowHtmlBuildFromMode(m, "");
  const isEditing = Number.isFinite(m.targetHz) || editingKey === m.key;
  const resetHtml = modeOverrideResetHtmlBuildFromMode(m);
  if (!isEditing) {
    return modeTargetResetRowHtmlBuildFromMode(m, `<a class="mode-target-link" href="#" data-mode="${m.key}">${resonanceLocalizedMessages.modeCardsSetTarget}</a>`);
  }
  const value = modeTargetInputValueBuildFromMode(m);
  const targetHtml = `${resonanceLocalizedMessages.modeCardsTargetLabel}: <input class="mode-target-input" data-mode="${m.key}" inputmode="decimal" value="${value}"> <span class="mode-target-unit">Hz</span>`;
  return modeTargetResetRowHtmlBuildFromMode(m, targetHtml);
}

function modeTargetResetRowHtmlBuildFromMode(m: ModeCard, targetHtml: string) {
  const resetHtml = modeOverrideResetHtmlBuildFromMode(m);
  if (!resetHtml) return targetHtml;
  return `<span class="mode-target-row"><span class="mode-target-main">${targetHtml}</span>${resetHtml}</span>`;
}

function modeTargetRenderAllowed() {
  const measureMode = (document.getElementById("measure_mode") as HTMLSelectElement | null)?.value;
  if (measureMode && measureMode !== "guitar" && measureMode !== "played_note") return false;
  const toggle = document.getElementById("toggle_overlay") as HTMLInputElement | null;
  return overlayToggleShouldRender(toggle);
}

function modeTargetInputValueBuildFromMode(m: ModeCard) {
  if (Number.isFinite(m.targetHz)) return (m.targetHz as number).toFixed(1);
  if (Number.isFinite(m.freq)) return (m.freq as number).toFixed(1);
  return "";
}
