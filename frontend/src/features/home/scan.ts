/**
 * Page de confirmation de présence ouverte par un QR code de classe. Enseignant : `as` absent ; surveillant (classe
 * vide à déclarer, ou présence en garde) : `as=surveillant`. Commun au grand bouton de l'accueil et à l'icône de
 * l'en-tête de l'accueil vocal.
 */
export function presenceUrl(token: string, asSupervisor: boolean): string {
  return `/gardes/presence?c=${encodeURIComponent(token)}${asSupervisor ? '&as=surveillant' : ''}`;
}
