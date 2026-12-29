import type { ClippingEvidence } from "./resonate_clipping.js";

type Messages = { clippingRecording: string; clippingTaps: string; clippingAdvice: string };

export function renderClippingWarning(evidence: ClippingEvidence | null, messages: Messages) {
  const host = document.getElementById("wave_nav");
  if (!host) return;
  const existing = host.querySelector(".wave-clip-warning");
  if (!evidence) {
    existing?.remove();
    return;
  }
  const title = clippingTitle(evidence, messages);
  const advice = " " + messages.clippingAdvice;
  if (existing?.textContent === title + advice) return;
  const warning = existing ?? document.createElement("div");
  warning.className = "wave-clip-warning";
  warning.setAttribute("role", "status");
  const heading = document.createElement("strong");
  heading.textContent = title;
  warning.replaceChildren(heading, advice);
  if (!existing) host.appendChild(warning);
}

function clippingTitle({ affected, total }: ClippingEvidence, messages: Messages) {
  if (!affected || total === 1) return messages.clippingRecording;
  return messages.clippingTaps.replace("{count}", String(affected)).replace("{total}", String(total));
}
