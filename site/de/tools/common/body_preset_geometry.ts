"use strict";

/*
Guitar body presets shared by the tools that size a top from its outline.
Lengths are canonical millimetres. A tool offers the presets its model covers:
steelStringXBraced marks the presets an X-braced steel-string model applies to.
*/

(() => {
  type BodyPreset = {
    bodyLength: number;
    lowerBout: number;
    steelStringXBraced: boolean;
  };

  const bodyPresetGeometry = {
    gore_medium_ss: { bodyLength: 490, lowerBout: 390, steelStringXBraced: true },
    obrien_om_ss: { bodyLength: 494, lowerBout: 381, steelStringXBraced: true },
    martin_om_ss: { bodyLength: 492, lowerBout: 381, steelStringXBraced: true },
    obrien_classical: { bodyLength: 494, lowerBout: 365, steelStringXBraced: false },
  } as const satisfies Record<string, BodyPreset>;

  // Proper names of the published plans; shown as written in every locale.
  const bodyPresetLabels: Record<keyof typeof bodyPresetGeometry, string> = {
    gore_medium_ss: "Gore Medium SS",
    obrien_om_ss: "O'Brien OM SS",
    martin_om_ss: "Martin OM SS",
    obrien_classical: "O'Brien Classical",
  };

  const BodyPresetGeometry = {
    bodyPresetGeometry,
    bodyPresetLabels,
  };

  const globalScope = typeof globalThis !== "undefined"
    ? globalThis
    : typeof window !== "undefined"
      ? window
      : undefined;

  if (globalScope) {
    (globalScope as any).BodyPresetGeometry = BodyPresetGeometry;
  }

  if (typeof module !== "undefined" && (module as any).exports) {
    (module as any).exports = BodyPresetGeometry;
  }
})();
