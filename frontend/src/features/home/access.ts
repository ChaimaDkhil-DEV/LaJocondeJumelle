import type { Me } from '../../api/types';

/**
 * Accueil à grands boutons (016 ; surveillants depuis le 2026-12-08) : employé membre du groupe Enseignants ou
 * Surveillants. Un admin ou le super administrateur, même enseignant ou surveillant, garde son accueil (« Mes
 * demandes » avec validation, tableau de bord).
 */
export function hasTeacherHome(me: Me | undefined): boolean {
  return me?.role === 'EMPLOYEE' && (Boolean(me.isTeacher) || Boolean(me.isSupervisor));
}
