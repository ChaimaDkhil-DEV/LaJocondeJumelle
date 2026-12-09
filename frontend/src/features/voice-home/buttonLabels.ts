import { BriefcaseBusiness, BrushCleaning, Eye, GraduationCap, type LucideIcon } from 'lucide-react';
import { t } from '../../i18n';
import type { HomeButton } from './api';

/** Libellé et icône de chaque bouton (les libellés sont des chaînes littérales pour le dictionnaire anglais). */
export const HOME_BUTTON_FACES: Record<HomeButton, { label: () => string; icon: LucideIcon }> = {
  ADMINISTRATION: { label: () => t('Administration'), icon: BriefcaseBusiness },
  SURVEILLANCE: { label: () => t('Surveillance'), icon: Eye },
  CLEANING: { label: () => t('Femme de ménage'), icon: BrushCleaning },
  TEACHING: { label: () => t('Enseignement'), icon: GraduationCap },
};
