/**
 * Design tokens : source unique des couleurs, typographies, espacements, rayons, ombre et durées.
 * Le thème MUI (app/theme.ts) et les composants partagés lisent ces valeurs ; aucun écran ne doit
 * coder une couleur ou une taille en dur.
 *
 * Contrastes vérifiés (WCAG AA) : texte principal et secondaire ≥ 7:1, texte discret ≥ 4.5:1 sur
 * fond et sur carte ; les couleurs « text » des tons sémantiques ≥ 4.5:1 sur leur fond « soft ».
 */

export type ColorMode = 'light' | 'dark';

/** Ton d'un badge ou d'un message : neutre, accent, ou l'une des 4 couleurs sémantiques réservées. */
export type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'error' | 'info';

export interface ToneColors {
  /** Couleur pleine (bouton, icône, bordure active). */
  main: string;
  /** Fond très léger (badge, bandeau). */
  soft: string;
  /** Texte et icône posés sur `soft`. */
  text: string;
  /** Bordure discrète posée sur `soft`. */
  border: string;
}

/** Accents décoratifs : tuiles d'indicateurs, séries de graphiques, pastilles. */
export type AccentName = 'indigo' | 'cyan' | 'orange' | 'green' | 'yellow' | 'red';

export interface ColorTokens {
  /** Fond de page (gris lavande : les cartes blanches s'en détachent). */
  background: string;
  /** Cartes, barre latérale, champs. */
  surface: string;
  /** Survol, zones secondaires, squelettes. */
  surfaceMuted: string;
  border: string;
  borderStrong: string;
  /** Bordure des champs et cases à cocher : contraste ≥ 3:1 (WCAG 1.4.11). */
  control: string;
  text: string;
  textSecondary: string;
  textMuted: string;
  /** Une seule couleur d'accent : indigo sobre. */
  accent: ToneColors & { hover: string; contrastText: string };
  success: ToneColors;
  warning: ToneColors;
  error: ToneColors;
  info: ToneColors;
  /** Anneau de focus clavier. */
  focus: string;
  /** Fond de l'infobulle. */
  tooltip: string;
  /**
   * Séries des graphiques : contraste ≥ 3:1 sur la carte (WCAG 1.4.11), distinguables par les
   * daltoniens (indigo / sarcelle) ; « terminées » est en plus tiretée.
   */
  chart: {
    created: string;
    completed: string;
    /** Séries supplémentaires (camembert, mini-graphiques), dans l'ordre d'usage : ≥ 3:1 sur la carte. */
    series: readonly string[];
  };
  /**
   * Accents des tuiles d'indicateurs : `main` (icône, ≥ 4.5:1 sur `soft`) et `soft` (fond de tuile),
   * pour varier les cartes sans changer le sens des couleurs sémantiques.
   */
  accents: Record<AccentName, { main: string; soft: string }>;
}

export const colors: Record<ColorMode, ColorTokens> = {
  light: {
    background: '#eef0f8',
    surface: '#ffffff',
    surfaceMuted: '#f4f5fb',
    border: '#e3e6f0',
    borderStrong: '#cfd3e3',
    control: '#8b8b9c',
    text: '#18181b',
    textSecondary: '#52525b',
    // ≥ 4.5:1 sur la carte blanche et sur le fond lavande.
    textMuted: '#62626e',
    accent: {
      main: '#4f46e5',
      hover: '#4338ca',
      soft: '#eef2ff',
      text: '#3730a3',
      border: '#c7d2fe',
      contrastText: '#ffffff',
    },
    success: { main: '#15803d', soft: '#f0fdf4', text: '#166534', border: '#bbf7d0' },
    warning: { main: '#b45309', soft: '#fffbeb', text: '#92400e', border: '#fde68a' },
    error: { main: '#dc2626', soft: '#fef2f2', text: '#b91c1c', border: '#fecaca' },
    info: { main: '#0369a1', soft: '#f0f9ff', text: '#075985', border: '#bae6fd' },
    focus: '#4f46e5',
    tooltip: '#27272a',
    chart: { created: '#4f46e5', completed: '#0d9488', series: ['#4f46e5', '#0891b2', '#ea580c', '#16a34a', '#9333ea', '#64748b'] },
    accents: {
      indigo: { main: '#4f46e5', soft: '#e8eafd' },
      cyan: { main: '#0e7490', soft: '#dff4f8' },
      orange: { main: '#c2410c', soft: '#fdeee4' },
      green: { main: '#15803d', soft: '#e3f5ea' },
      yellow: { main: '#a16207', soft: '#fefce8' },
      red: { main: '#b91c1c', soft: '#fee2e2' },
    },
  },
  // Prêt pour un mode sombre : il suffit de passer « dark » à createAppTheme (app/theme.ts).
  dark: {
    background: '#0f0f11',
    surface: '#18181b',
    surfaceMuted: '#232327',
    border: '#2e2e33',
    borderStrong: '#3f3f46',
    control: '#71717a',
    text: '#fafafa',
    textSecondary: '#c4c4cc',
    textMuted: '#a1a1aa',
    accent: {
      main: '#818cf8',
      hover: '#a5b4fc',
      soft: '#1e1b4b',
      text: '#c7d2fe',
      border: '#3730a3',
      contrastText: '#0f0f11',
    },
    success: { main: '#4ade80', soft: '#052e16', text: '#bbf7d0', border: '#14532d' },
    warning: { main: '#fbbf24', soft: '#2a1a03', text: '#fde68a', border: '#78350f' },
    error: { main: '#f87171', soft: '#2a0a0a', text: '#fecaca', border: '#7f1d1d' },
    info: { main: '#38bdf8', soft: '#04212f', text: '#bae6fd', border: '#0c4a6e' },
    focus: '#a5b4fc',
    tooltip: '#3f3f46',
    chart: { created: '#6366f1', completed: '#0d9488', series: ['#818cf8', '#22d3ee', '#fb923c', '#4ade80', '#c084fc', '#94a3b8'] },
    accents: {
      indigo: { main: '#a5b4fc', soft: '#1e1b4b' },
      cyan: { main: '#67e8f9', soft: '#083344' },
      orange: { main: '#fdba74', soft: '#431407' },
      green: { main: '#86efac', soft: '#052e16' },
      yellow: { main: '#fde047', soft: '#422006' },
      red: { main: '#fca5a5', soft: '#450a0a' },
    },
  },
};

/**
 * Trois grands boutons de l'accueil enseignant : mêmes couleurs en clair et en sombre (fonds pleins).
 * Seul l'anneau de focus change : sombre sur fond clair, blanc en mode sombre. Titre et indication (petit texte) à
 * 4,5:1 au moins sur le fond, au repos et au survol (WCAG 1.4.3) : tests/design/home-actions-contrast.test.ts.
 */
export const homeActions = {
  scan: { main: '#0B5ED7', hover: '#0A4FB5', text: '#FFFFFF', hint: '#DBEAFE', shadow: '0 8px 20px rgba(11, 94, 215, .35)' },
  urgent: { main: '#DC2626', hover: '#B91C1C', text: '#FFFFFF', hint: '#FFFFFF', relief: '#991B1B' },
  normal: { main: '#F59E0B', hover: '#D97706', text: '#1F2937', hint: '#3B1702', relief: '#B45309' },
  focusRing: { light: '#1F2937', dark: '#FFFFFF' },
} as const;

/**
 * Accueil vocal de l'enseignant (022, maquettes 1 à 6) : fond, texte et couleur de chaque bouton, identiques en clair
 * et en sombre (écrans pleins). Blanc sur chaque bouton ≥ 4,5:1 ; `taken` (texte et bouton vert) sur `takenLight`
 * ≥ 4,5:1 ; texte du bouton indisponible sur son fond ≥ 4,5:1 : tests/voice-home/voice-home.test.tsx.
 */
export const voiceHome = {
  background: '#E8F0F8',
  text: '#14213D',
  /** Cartes et en-tête compact : blanc fixe, y compris avec un thème sombre. */
  surface: '#FFFFFF',
  /** Icônes de l'en-tête au survol. */
  iconHover: '#DCE7F3',
  /** Filet sous l'en-tête compact. */
  divider: '#D3DCE8',
  /** Texte secondaire (indication, « Bonjour ») sur le fond de page : ≥ 4,5:1. */
  textSecondary: '#4A5568',
  /** Couleur de chaque bouton (blanc dessus ≥ 4,5:1) ; « Enseignement » (R20) : vert sarcelle foncé. */
  buttons: { ADMINISTRATION: '#0A12BC', SURVEILLANCE: '#A8420C', CLEANING: '#86288F', TEACHING: '#0B6B5E' },
  /** Teinte claire de chaque catégorie (023) : groupe non choisi, rond d'un profil ; sa couleur dessus ≥ 4,5:1. */
  tints: { ADMINISTRATION: '#E2E2F8', SURVEILLANCE: '#F8E6DA', CLEANING: '#F2E0F5', TEACHING: '#DDF0EC' },
  /** Enregistrement en cours (023) : rouge, blanc dessus ≥ 4,5:1. */
  recording: '#B3261E',
  /** Demande prise en charge : vert foncé (texte, bouton « Répondre ») et son fond clair. */
  taken: '#0F5132',
  takenLight: '#DAEEE1',
  /** Réponse vocale d'un membre (« Répondre en vocal » et son enregistreur) : blanc dessus ≥ 4,5:1. */
  reply: '#17653D',
  /** Bouton dont la catégorie n'est pas disponible : gris neutre, texte ≥ 4,5:1. */
  disabled: { background: '#C9D3E0', text: '#2D3748' },
  /** Anneau de focus clavier sur les boutons pleins. */
  focusRing: '#14213D',
} as const;

/**
 * Tokens de couleur du thème courant. Repli sur le mode clair quand un composant est rendu hors du
 * ThemeProvider de l'application (tests de composants isolés) : aucune couleur n'est alors perdue.
 */
export function tokensOf(theme: { tokens?: ColorTokens; palette: { mode: ColorMode } }): ColorTokens {
  return theme.tokens ?? colors[theme.palette.mode];
}

/** Une seule police, trois graisses : 600 réservé aux titres de page et aux chiffres clés. */
export const font = {
  family: '"Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  regular: 400,
  medium: 500,
  semibold: 600,
} as const;

/**
 * Six tailles seulement. 16 px pour le texte courant et les champs (évite le zoom automatique
 * d'iOS sur les champs de saisie), 14 px pour les métadonnées et les boutons, 28 px pour les
 * titres de page et les chiffres des alertes.
 */
export const fontSize = {
  xs: 12,
  sm: 14,
  md: 16,
  lg: 20,
  xl: 24,
  xxl: 28,
} as const;

/** Échelle d'espacement en px (4/8/12/16/24/32). Dans `sx`, l'unité MUI vaut 8 px : 0.5, 1, 1.5, 2, 3, 4. */
export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;

export const radius = {
  /** Contrôles : boutons, champs, menus. */
  control: 10,
  /** Cartes et fenêtres. */
  card: 16,
  /** Avatars et pastilles. */
  round: 999,
} as const;

/** Ombre des éléments flottants (menus, fenêtres, toasts). */
export const shadow = '0 4px 16px rgba(16, 24, 40, 0.08)';

/** Ombre très douce de toutes les cartes, en plus de leur bordure discrète. */
export const cardShadow = '0 1px 2px rgba(35, 42, 89, 0.04), 0 6px 20px rgba(35, 42, 89, 0.06)';

/** Micro-interactions : 150 à 200 ms, désactivées si l'utilisateur réduit les animations. */
export const motion = { fast: 150, base: 200, easing: 'cubic-bezier(0.2, 0, 0, 1)' } as const;

/** Icônes Lucide (style outline) : une seule taille par contexte, trait constant. */
export const icon = { sm: 16, md: 18, lg: 20, stroke: 1.75 } as const;

/** Largeurs de mise en page. */
export const layout = { sidebar: 256, content: 1200, readable: 720 } as const;

/**
 * Teintes des séances dans la grille de la semaine : une par classe (choix stable), pour reconnaître une classe d'un
 * coup d'œil. `bar` est le liseré (décoratif) ; `text` sur `bg` ≥ 4.5:1 (tests/timetable/week-grid-logic.test.ts).
 */
export interface SessionTint {
  bg: string;
  bar: string;
  text: string;
}
export const sessionPalette: Record<ColorMode, readonly SessionTint[]> = {
  light: [
    { bg: '#ede9fe', bar: '#7c3aed', text: '#5b21b6' },
    { bg: '#ffedd5', bar: '#f59e0b', text: '#9a3412' },
    { bg: '#fce7f3', bar: '#ec4899', text: '#9d174d' },
    { bg: '#dcfce7', bar: '#16a34a', text: '#166534' },
    { bg: '#ccfbf1', bar: '#0d9488', text: '#115e59' },
    { bg: '#dbeafe', bar: '#3b82f6', text: '#1e40af' },
    { bg: '#fee2e2', bar: '#ef4444', text: '#991b1b' },
    { bg: '#e0f2fe', bar: '#0284c7', text: '#075985' },
  ],
  dark: [
    { bg: '#2e1f5e', bar: '#a78bfa', text: '#ddd6fe' },
    { bg: '#3b2208', bar: '#fbbf24', text: '#fed7aa' },
    { bg: '#4a1632', bar: '#f472b6', text: '#fbcfe8' },
    { bg: '#0f3320', bar: '#4ade80', text: '#bbf7d0' },
    { bg: '#0b3a36', bar: '#2dd4bf', text: '#99f6e4' },
    { bg: '#16295a', bar: '#60a5fa', text: '#bfdbfe' },
    { bg: '#4a1717', bar: '#f87171', text: '#fecaca' },
    { bg: '#0c3347', bar: '#38bdf8', text: '#bae6fd' },
  ],
};

/** Couleurs douces des avatars (fond, texte) : contraste ≥ 4.5:1. */
export const avatarColors: ReadonlyArray<{ bg: string; fg: string }> = [
  { bg: '#e0e7ff', fg: '#3730a3' },
  { bg: '#dcfce7', fg: '#166534' },
  { bg: '#fef3c7', fg: '#92400e' },
  { bg: '#fce7f3', fg: '#9d174d' },
  { bg: '#e0f2fe', fg: '#075985' },
  { bg: '#ede9fe', fg: '#5b21b6' },
  { bg: '#f1f5f9', fg: '#334155' },
  { bg: '#ccfbf1', fg: '#115e59' },
  { bg: '#ffedd5', fg: '#9a3412' },
];
