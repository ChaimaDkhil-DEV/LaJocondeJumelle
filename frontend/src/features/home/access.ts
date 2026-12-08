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
 * Accueil vocal (022, D4) : employé du groupe Enseignants, réglage « teacherVoiceHomeEnabled » allumé. Un
 * surveillant seul, un admin ou le super administrateur gardent leur accueil.
 */
export function hasVoiceHome(me: Me | undefined, settings: Pick<ClientSettings, 'teacherVoiceHomeEnabled'>): boolean {
  return me?.role === 'EMPLOYEE' && Boolean(me.isTeacher) && settings.teacherVoiceHomeEnabled;
}
