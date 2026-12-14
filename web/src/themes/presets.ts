import adminLight from "./admin-light.css?raw";
import kanbanLight from "./kanban-light.css?raw";
import { parseColor, THEME_PRESET_PALETTES, type ThemePresetPalette } from "@hermes/shared";
import type { DashboardTheme, ThemePalette, ThemeTypography, ThemeLayout } from "./types";

/**
 * Built-in dashboard themes.
 *
 * Each theme defines its own palette, typography, and layout so switching
 * themes produces visible changes beyond just color — fonts, density, and
 * corner-radius all shift to match the theme's personality.
 *
 * Theme names must stay in sync with the backend's
 * `_BUILTIN_DASHBOARD_THEMES` list in `hermes_cli/web_server.py`.
 *
 * Presets that also ship on the desktop (midnight, ember, mono, cyberpunk)
 * take their colours from `@hermes/shared` `THEME_PRESET_PALETTES` so both
 * surfaces render one palette; only typography/layout/overrides live here.
 */

// ---------------------------------------------------------------------------
// Shared typography / layout presets
// ---------------------------------------------------------------------------

/** Default system stack — neutral, safe fallback for every platform. */
const SYSTEM_SANS =
  'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const SYSTEM_MONO =
  'ui-monospace, "SF Mono", "Cascadia Mono", Menlo, Consolas, monospace';

/** Inter is bundled locally; the system stack is its fallback. */
const DEFAULT_TYPOGRAPHY: ThemeTypography = {
  fontSans: `"Inter", ${SYSTEM_SANS}`,
  fontMono: SYSTEM_MONO,
  baseSize: "15px",
  lineHeight: "1.55",
  letterSpacing: "0",
};

const DEFAULT_LAYOUT: ThemeLayout = {
  radius: "0.5rem",
  density: "comfortable",
};

/**
 * Project a shared (desktop-shaped) preset palette onto the dashboard's
 * 3-slot model. The dashboard's `midground` is its text + primary-fill
 * colour, which is the desktop's `primary`; its `warmGlow` is the brand
 * accent stroke, which is the desktop's `midground` (falling back to `ring`).
 * `foreground` stays the dashboard's invisible white overlay. Dark palettes
 * are the dashboard's home turf, so a preset shipping `darkColors` is read
 * from that side.
 */
export function webPresetFromShared(
  preset: ThemePresetPalette,
): Omit<ThemePalette, "noiseOpacity"> {
  const colors = preset.darkColors ?? preset.colors;
  const [r, g, b] = parseColor(colors.midground ?? colors.ring) ?? [255, 255, 255];
  return {
    background: { hex: colors.background, alpha: 1 },
    midground: { hex: colors.primary, alpha: 1 },
    foreground: { hex: "#ffffff", alpha: 0 },
    warmGlow: `rgba(${r}, ${g}, ${b}, 0.3)`,
  };
}

// ---------------------------------------------------------------------------
// Themes
// ---------------------------------------------------------------------------

export const defaultTheme: DashboardTheme = {
  name: "default",
  label: "TailPanel Light",
  customCSS: `
    body, #root {background:#f1f5f9}
    #app-sidebar,header[role=banner]{background:white!important;border-color:#e2e8f0}
    header[role=banner] h1,#app-sidebar :is(summary,a,button,.font-mono,.font-courier){font-family:Inter,system-ui,sans-serif;letter-spacing:normal}
    #app-sidebar nav a[aria-current=page] {background:#eff6ff;color:#1d4ed8;box-shadow:inset 3px 0 #2563eb}
    #app-sidebar nav a:hover {background:#f1f5f9;color:#1d4ed8}
    #app-sidebar nav details {border-color:#e2e8f0;color:#334155}
    #app-sidebar nav summary {font-weight:550}
    #app-sidebar .os-brand:before {content:'A';display:inline-grid;place-items:center;background:#2563eb;color:white;border-radius:7px;margin-right:7px;width:25px;height:25px}
    :is(button,a,input,select,summary,textarea):focus-visible {outline:2px solid #2563eb;outline-offset:2px}
    :is(input,textarea,select).font-courier,button[aria-haspopup=listbox].font-courier {background:white;border-color:#cbd5e1;border-radius:8px}
    .hermes-kanban :is(.hermes-kanban-boardswitcher,.hermes-kanban-column){background:white;border-color:#e2e8f0;border-radius:12px}

    :is(button, input, select, textarea, label, [role=option], [role=combobox], [role=tab], [role=menuitem], nav, th, .hermes-kanban, .hermes-kanban-drawer):not(.font-code),
    :is(button, [role=option], nav) :is(.font-mono,.font-courier,span:not(.lucide)),
    :is(.font-courier,.font-mono):is(input,select,textarea,button,[role=listbox],label) {
      font-family: Inter, system-ui, sans-serif !important;
      letter-spacing: normal;
    }
    button.font-mono.group.grid, button.font-mono.group.grid span {
      font-weight: 550; letter-spacing: normal; text-transform: none;
    }
    button.font-mono.group.grid {border-radius: 8px; font-size: .875rem; transition: background-color .15s, border-color .15s;}
    button.font-mono.group.grid.bg-midground, .hermes-kanban .hermes-kanban-boardswitcher-inner button[title^="Create a new board"], .hermes-kanban .hermes-kanban-boardswitcher-compact button:first-of-type {
      background: #2563eb; color: white; border: 1px solid #2563eb; min-height: 34px;
    }
    button.font-mono.group.grid.bg-midground:hover, .hermes-kanban button.font-mono.group.grid:hover {background:#1d4ed8; border-color:#1d4ed8;}
    .hermes-kanban button.font-mono.group.grid:is([title^='Wake the dispatcher'],[title^='Reload the board'],[title^='Clear all active'],[title^='Board settings']),
    .hermes-kanban .hermes-kanban-boardswitcher-compact button.font-mono.group.grid:nth-of-type(2) {
      background:white; color:#334155; border-color:#cbd5e1;
    }
    .hermes-kanban button.font-mono.group.grid:is([title^='Wake the dispatcher'],[title^='Reload the board'],[title^='Clear all active'],[title^='Board settings']):hover,
    .hermes-kanban .hermes-kanban-boardswitcher-compact button.font-mono.group.grid:nth-of-type(2):hover {background:#eff6ff; color:#1d4ed8; border-color:#93c5fd;}
    .hermes-kanban :is(button[aria-haspopup=listbox],input:not([type=checkbox]),select) {background:white; color:#334155; border:1px solid #cbd5e1; border-radius:8px; font-size:.875rem;}
    .hermes-kanban button[role=checkbox] {border-radius:4px; border-color:#cbd5e1;}
    .hermes-kanban button[role=checkbox][aria-checked=true] {background:#2563eb; color:white; border-color:#2563eb;}
    .hermes-kanban button.hermes-kanban-column-add {background:#eff6ff; color:#1d4ed8; border-color:#dbeafe; border-radius:6px;}
    .hermes-kanban :is(button,input,select):focus-visible {outline:2px solid #2563eb; outline-offset:2px;}
    .hermes-kanban button:disabled {opacity:.55;}
    ${kanbanLight}
    ${adminLight}
  `,
  description: "AURASOFT OS · Giao diện sáng",
  palette: {
    background: { hex: "#f1f5f9", alpha: 1 },
    midground: { hex: "#0f172a", alpha: 1 },
    foreground: { hex: "#ffffff", alpha: 0 },
    warmGlow: "rgba(37, 99, 235, 0.12)",
    noiseOpacity: 0,
  },
  componentStyles: {
    sidebar: { background: "#ffffff" },
    header: { background: "#ffffff" },
  },
  colorOverrides: {
    card: "#ffffff", popover: "#ffffff", border: "#e2e8f0",
    primary: "#2563eb", primaryForeground: "#ffffff", ring: "#2563eb",
    mutedForeground: "#475569", accent: "#eff6ff", accentForeground: "#1d4ed8",
  },
  seriesColors: { inputTokenAccent: "#0f172a", outputTokenAccent: "#2563eb" },
  swatchColors: ["#f1f5f9", "#0f172a", "#2563eb"],
  typography: DEFAULT_TYPOGRAPHY,
  layout: DEFAULT_LAYOUT,
  terminalBackground: "#000000",
};

export const midnightTheme: DashboardTheme = {
  name: "midnight",
  label: "Midnight",
  description: "Deep blue-violet with cool accents",
  palette: {
    ...webPresetFromShared(THEME_PRESET_PALETTES.midnight),
    noiseOpacity: 0.8,
  },
  typography: {
    ...DEFAULT_TYPOGRAPHY,
    fontSans: `"Inter", ${SYSTEM_SANS}`,
    fontMono: `"JetBrains Mono", ${SYSTEM_MONO}`,
    fontUrl:
      "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;700&display=swap",
    letterSpacing: "-0.005em",
  },
  layout: {
    ...DEFAULT_LAYOUT,
    radius: "0.75rem",
  },
};

export const emberTheme: DashboardTheme = {
  name: "ember",
  label: "Ember",
  description: "Warm crimson and bronze — forge vibes",
  palette: {
    ...webPresetFromShared(THEME_PRESET_PALETTES.ember),
    noiseOpacity: 1,
  },
  typography: {
    ...DEFAULT_TYPOGRAPHY,
    fontSans: `"Spectral", Georgia, "Times New Roman", serif`,
    fontMono: `"IBM Plex Mono", ${SYSTEM_MONO}`,
    fontUrl:
      "https://fonts.googleapis.com/css2?family=Spectral:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500;700&display=swap",
  },
  layout: {
    ...DEFAULT_LAYOUT,
    radius: "0.25rem",
  },
  colorOverrides: {
    destructive: "#c92d0f",
    warning: "#f97316",
  },
};

export const monoTheme: DashboardTheme = {
  name: "mono",
  label: "Mono",
  description: "Clean grayscale — minimal and focused",
  palette: {
    ...webPresetFromShared(THEME_PRESET_PALETTES.mono),
    noiseOpacity: 0.6,
  },
  typography: {
    ...DEFAULT_TYPOGRAPHY,
    fontSans: `"IBM Plex Sans", ${SYSTEM_SANS}`,
    fontMono: `"IBM Plex Mono", ${SYSTEM_MONO}`,
    fontUrl:
      "https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500&display=swap",
  },
  layout: {
    ...DEFAULT_LAYOUT,
    radius: "0",
  },
};

export const cyberpunkTheme: DashboardTheme = {
  name: "cyberpunk",
  label: "Cyberpunk",
  description: "Neon green on black — matrix terminal",
  palette: {
    ...webPresetFromShared(THEME_PRESET_PALETTES.cyberpunk),
    noiseOpacity: 1.2,
  },
  typography: {
    ...DEFAULT_TYPOGRAPHY,
    fontSans: `"Share Tech Mono", "JetBrains Mono", ${SYSTEM_MONO}`,
    fontMono: `"Share Tech Mono", "JetBrains Mono", ${SYSTEM_MONO}`,
    fontUrl:
      "https://fonts.googleapis.com/css2?family=Share+Tech+Mono&family=JetBrains+Mono:wght@400;700&display=swap",
  },
  layout: {
    ...DEFAULT_LAYOUT,
    radius: "0",
  },
  colorOverrides: {
    success: "#00ff88",
    warning: "#ffd700",
    destructive: "#ff0055",
  },
};

export const roseTheme: DashboardTheme = {
  name: "rose",
  label: "Rosé",
  description: "Soft pink and warm ivory — easy on the eyes",
  palette: {
    background: { hex: "#1a0f15", alpha: 1 },
    midground: { hex: "#ffd4e1", alpha: 1 },
    foreground: { hex: "#ffffff", alpha: 0 },
    warmGlow: "rgba(249, 168, 212, 0.3)",
    noiseOpacity: 0.9,
  },
  typography: {
    ...DEFAULT_TYPOGRAPHY,
    fontSans: `"Fraunces", Georgia, serif`,
    fontMono: `"DM Mono", ${SYSTEM_MONO}`,
    fontUrl:
      "https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,400;9..144,500;9..144,600&family=DM+Mono:wght@400;500&display=swap",
  },
  layout: {
    ...DEFAULT_LAYOUT,
    radius: "1rem",
  },
};

/** Light mode — vivid Nous-blue accents on a cream canvas. */
export const nousBlueTheme: DashboardTheme = {
  name: "nous-blue",
  label: "Nous Blue",
  description: "Light mode — vivid Nous-blue accents on cream canvas",
  palette: {
    background: { hex: "#E8F2FD", alpha: 1 },
    midground: { hex: "#0053FD", alpha: 1 },
    foreground: { hex: "#170d02", alpha: 0 },
    warmGlow: "rgba(0, 83, 253, 0.12)",
    noiseOpacity: 0,
  },
  typography: DEFAULT_TYPOGRAPHY,
  layout: DEFAULT_LAYOUT,
  terminalBackground: "#f5f8fc",
  terminalForeground: "#170d02",
  seriesColors: {
    inputTokenAccent: "#001934",
    outputTokenAccent: "#0053fd",
  },
  swatchColors: ["#170d02", "#0053FD", "#E8F2FD"],
};

/**
 * Same look as ``defaultTheme`` but with a larger root font size, looser
 * line-height, and ``spacious`` density so every rem-based size in the
 * dashboard scales up. For users who find the default 15px UI too dense.
 */
export const defaultLargeTheme: DashboardTheme = {
  ...defaultTheme,
  name: "default-large",
  label: "TailPanel Light (Large)",
  description: "TailPanel Light with bigger fonts and roomier spacing",
  palette: defaultTheme.palette,
  typography: {
    ...DEFAULT_TYPOGRAPHY,
    baseSize: "18px",
    lineHeight: "1.65",
  },
  layout: {
    ...DEFAULT_LAYOUT,
    density: "spacious",
  },
};

export const BUILTIN_THEMES: Record<string, DashboardTheme> = {
  default: defaultTheme,
  "default-large": defaultLargeTheme,
  "nous-blue": nousBlueTheme,
  midnight: midnightTheme,
  ember: emberTheme,
  mono: monoTheme,
  cyberpunk: cyberpunkTheme,
  rose: roseTheme,
};
