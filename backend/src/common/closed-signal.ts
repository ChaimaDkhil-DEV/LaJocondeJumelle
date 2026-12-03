import type { Request, Response } from 'express';

/**
 * Déclenché si la connexion se ferme avant la réponse (onglet fermé, requête interrompue par le navigateur) :
 * un vocal en attente de conversion quitte alors la file. Une réponse envoyée normalement ne déclenche rien.
 *
 * La connexion peut s'être fermée avant que le contrôleur ne pose son écoute (lecture du corps,
 * téléversement, gardes) : l'événement « close » ne se reproduira pas, d'où la vérification immédiate.
 * `req.destroyed` n'en dit rien (Node le passe à vrai dès que le corps est lu) : seules la réponse et
 * la connexion (socket) détruites signalent une coupure.
 */
export function closedSignal(req: Request, res: Response): AbortSignal {
  const controller = new AbortController();
  if (res.destroyed || req.socket?.destroyed) {
    controller.abort();
    return controller.signal;
  }
  res.on('close', () => {
    if (!res.writableFinished) controller.abort();
  });
  return controller.signal;
}
