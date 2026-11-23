/**
 * Design tokens of the inspection UI (2026-11-17 redesign, after the Trent console's
 * language): dark only, an obsidian page, ink glass panels, bone text, mist secondary
 * text, one mint signal (the system acted, complete, verified) and a copper counter-signal
 * (a person's decision or follow-up is waiting); danger only for urgent or failed.
 * The solid colours live here once; `contrast.ts` checks the text pairs built from them.
 */
export const PALETTE = {
	obsidian: "#07070B",
	ink: "#121218",
	steel: "#1C1C24",
	slate: "#2A2A36",
	haze: "#6B6B78",
	mist: "#A1A1B0",
	bone: "#F5F5F7",
	bone2: "#E7E7EE",
	body: "#D0D0D8",
	pulse: "#E4F57A",
	pulseDeep: "#C6D94A",
	violet: "#8B7CFF",
	violetDeep: "#6D4AFF",
	ember: "#FB923C",
	emberDeep: "#EA580C",
	danger: "#F87171",
} as const;

/** The translucent layers, as written in the stylesheet (composited in `contrast.ts`). */
export const LAYERS = {
	glassBase: "rgba(16, 16, 25, 0.82)",
	glassSheen: "rgba(255, 255, 255, 0.05)",
	rowHover: "rgba(255, 255, 255, 0.025)",
	pulseTint: "rgba(228, 245, 122, 0.12)",
	emberTint: "rgba(251, 146, 60, 0.08)",
	dangerTint: "rgba(248, 113, 113, 0.1)",
	headBar: "rgba(15, 15, 23, 0.97)",
	railTop: "rgba(11, 11, 17, 0.86)",
} as const;

const FONT_SANS = `Inter, "SF Pro Display", "SF Pro Text", system-ui, -apple-system, "Segoe UI", sans-serif`;
const FONT_MONO = `"JetBrains Mono", "SF Mono", ui-monospace, Menlo, Consolas, monospace`;
const EASE = "cubic-bezier(0.16, 1, 0.3, 1)";

export const TOKENS_CSS = `
:root {
  color-scheme: dark;
  --obsidian: ${PALETTE.obsidian};
  --ink: ${PALETTE.ink};
  --steel: ${PALETTE.steel};
  --slate: ${PALETTE.slate};
  --haze: ${PALETTE.haze};
  --mist: ${PALETTE.mist};
  --bone: ${PALETTE.bone};
  --bone-2: ${PALETTE.bone2};
  --body: ${PALETTE.body};
  --pulse: ${PALETTE.pulse};
  --pulse-deep: ${PALETTE.pulseDeep};
  --violet: ${PALETTE.violet};
  --violet-deep: ${PALETTE.violetDeep};
  --ember: ${PALETTE.ember};
  --ember-deep: ${PALETTE.emberDeep};
  --danger: ${PALETTE.danger};
  --line-1: rgba(255, 255, 255, 0.07);
  --line-2: rgba(255, 255, 255, 0.12);
  --line-soft: rgba(255, 255, 255, 0.05);
  --line-pulse: rgba(228, 245, 122, 0.24);
  --line-ember: rgba(251, 146, 60, 0.26);
  --line-danger: rgba(248, 113, 113, 0.32);
  --pulse-tint: ${LAYERS.pulseTint};
  --ember-tint: ${LAYERS.emberTint};
  --danger-tint: ${LAYERS.dangerTint};
  --row-hover: ${LAYERS.rowHover};
  --head-bar: ${LAYERS.headBar};
  --glass: linear-gradient(168deg, ${LAYERS.glassSheen} 0%, rgba(255, 255, 255, 0.014) 34%, rgba(255, 255, 255, 0) 70%), ${LAYERS.glassBase};
  --glass-mint: linear-gradient(168deg, rgba(228, 245, 122, 0.075) 0%, rgba(255, 255, 255, 0.014) 38%, rgba(255, 255, 255, 0) 70%), rgba(16, 16, 25, 0.9);
  --shadow-card: inset 0 1px 0 rgba(255, 255, 255, 0.06), 0 1px 2px rgba(0, 0, 0, 0.5), 0 16px 40px -12px rgba(0, 0, 0, 0.55), 0 48px 120px -32px rgba(0, 0, 0, 0.7);
  --shadow-float: inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 2px 6px rgba(0, 0, 0, 0.45), 0 28px 80px -16px rgba(0, 0, 0, 0.78), 0 80px 200px -40px rgba(0, 0, 0, 0.62);
  --elev-1: inset 0 1px 0 rgba(255, 255, 255, 0.03), 0 1px 2px rgba(0, 0, 0, 0.4);
  --glow-pulse: 0 0 12px rgba(228, 245, 122, 0.75);
  --font-sans: ${FONT_SANS};
  --font-mono: ${FONT_MONO};
  --ease: ${EASE};
  --s-1: 4px;
  --s-2: 8px;
  --s-3: 12px;
  --s-4: 16px;
  --s-5: 24px;
  --s-6: 32px;
  --s-7: 40px;
  --s-8: 48px;
  --s-9: 64px;
  --r-sm: 6px;
  --r-btn: 8px;
  --r-md: 14px;
  --r-lg: 18px;
  --r-xl: 26px;
  --rail-w: 240px;
  --stage-max: 1120px;
  --gutter: clamp(16px, 4vw, 48px);
  --topbar-h: 64px;
}
`;
