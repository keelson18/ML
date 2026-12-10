const THEME_PALETTES = {
  light: {
    bg: 'rgb(250, 250, 252)', text: 'rgb(23, 23, 35)', muted: 'rgb(105, 105, 120)',
    border: 'rgb(234, 234, 240)', primary: 'rgb(12, 133, 105)',
    success: 'rgb(21, 122, 57)', danger: 'rgb(220, 38, 38)',
  },
  dark: {
    bg: 'rgb(12, 12, 16)', text: 'rgb(240, 240, 248)', muted: 'rgb(150, 150, 165)',
    border: 'rgb(42, 42, 52)', primary: 'rgb(52, 211, 153)',
    success: 'rgb(34, 197, 94)', danger: 'rgb(248, 113, 113)',
  },
} as const;

export function resolveThemeColors(theme: 'light' | 'dark') {
  const rootElement = typeof document !== 'undefined' ? document.documentElement : null;
  const root = rootElement ? getComputedStyle(rootElement) : null;
  const actualTheme = rootElement?.classList?.contains('dark') === true ? 'dark'
    : rootElement?.classList?.contains('dark') === false ? 'light' : null;
  const palette = THEME_PALETTES[theme];

  // A theme update can render the chart before ThemeProvider updates the root
  // class. In that brief window, use the requested mode's palette directly.
  if (actualTheme && actualTheme !== theme) return palette;

  const toColor = (varName: string, fallback: string) => {
    const value = root?.getPropertyValue(varName).trim();
    if (!value) return fallback;
    if (/^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i.test(value)) return value;

    const channels = value.split(/\s+/);
    if (channels.length !== 3 || channels.some((channel) => !/^\d+$/.test(channel))) return fallback;
    const numericChannels = channels.map(Number);
    if (numericChannels.some((channel) => channel < 0 || channel > 255)) return fallback;
    return `rgb(${numericChannels.join(', ')})`;
  };
  return {
    bg: toColor('--bg', theme === 'dark' ? '#14141a' : '#ffffff'),
    text: toColor('--text', theme === 'dark' ? '#f3f4f6' : '#111827'),
    muted: toColor('--muted', theme === 'dark' ? '#9696a5' : '#787887'),
    border: toColor('--border', theme === 'dark' ? '#1e1e26' : '#f0f0f4'),
    primary: toColor('--primary', palette.primary),
    success: toColor('--success', palette.success),
    danger: toColor('--danger', palette.danger),
  };
}
