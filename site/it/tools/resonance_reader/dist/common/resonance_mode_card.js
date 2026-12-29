export function resonanceModeCardHtml(card) {
    const kind = card.custom ? "custom" : card.key;
    const selected = card.selected ? " is-analysis-selected" : "";
    return `
    <div class="mode-card mode-${kind}${selected}" data-mode="${card.key}">
      ${card.headerHtml}
      <div class="mode-primary-row">${modePrimaryHtml(card)}</div>
      <div class="mode-behavior">${card.behaviorHtml}</div>
      <div class="mode-target">${card.targetHtml}</div>
    </div>
  `;
}
function modeCentsLabel(cents) {
    if (!Number.isFinite(cents))
        return "—";
    return `${Number(cents) >= 0 ? "+" : ""}${Math.round(Number(cents))}¢`;
}
function modePrimaryHtml(card) {
    const frequency = Number.isFinite(card.frequency) ? Number(card.frequency).toFixed(1) : "";
    const value = card.frequencyControl ? card.frequencyControl(frequency) : frequency || "—";
    const noteLabel = card.note || "—";
    const cents = modeCentsLabel(card.cents);
    return `
    <table class="mode-primary-table" role="presentation">
      <tr>
        <td class="mode-primary-value">
          ${value}
        </td>
        <td class="mode-primary-meta">
          <div class="mode-primary-note">
            <span class="mode-note-name">${noteLabel}</span>
            <span class="mode-note-cents ${(card.cents ?? 0) >= 0 ? "positive" : "negative"}">${cents}</span>
          </div>
          <div class="mode-primary-unit"><span class="mode-unit">Hz</span></div>
        </td>
      </tr>
    </table>
  `;
}
