import type { Me } from '../../api/types';
import type { ClientSettings } from '../../api/settings';

/**
 * Accueil à grands boutons (016 ; surveillants depuis le 2026-12-08) : employé membre du groupe Enseignants ou
 * Surveillants. Un admin ou le super administrateur, même enseignant ou surveillant, garde son accueil (« Mes
 * demandes » avec validation, tableau de bord).
 */
export function hasTeacherHome(me: Me | undefined): boolean {
  return me?.role === 'EMPLOYEE' && (Boolean(me.isTeacher) || Boolean(me.isSupervisor));
}

/**
 * Accueil vocal (022, D4 ; 023, D5 : tout le personnel) : le serveur donne au compte au moins un bouton
 * (`voiceHomeButtons`) et le réglage « teacherVoiceHomeEnabled » est allumé. Sans bouton (parent) : l'accueil habituel
 * du compte.
 */
export function hasVoiceHome(me: Me | undefined, settings: Pick<ClientSettings, 'teacherVoiceHomeEnabled'>): boolean {
  return settings.teacherVoiceHomeEnabled && hasVoiceHomeButtons(me);
}

/** Le compte a des boutons d'accueil vocal (quel que soit le réglage). */
export function hasVoiceHomeButtons(me: Me | undefined): boolean {
  return me !== undefined && me.role !== 'PARENT' && (me.voiceHomeButtons?.length ?? 0) > 0;
}
