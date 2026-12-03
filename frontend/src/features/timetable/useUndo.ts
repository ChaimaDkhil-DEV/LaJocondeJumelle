import { useCallback, useRef, useState } from 'react';

/** Une action de la grille qui se défait et se refait (déplacement, copie, modification, suppression, duplication). */
export interface UndoEntry {
  /** Ce qui a été fait, au participe (« Séance déplacée ») : repris dans les notifications. */
  label: string;
  undo: () => Promise<unknown>;
  redo: () => Promise<unknown>;
}

/**
 * Pile d'annulation de la grille (Ctrl/Cmd+Z, Ctrl/Cmd+Maj+Z ou Ctrl+Y, bouton « Annuler » des notifications).
 * Une nouvelle action vide la pile « Rétablir ». Une annulation qui échoue (créneau repris entre-temps) remet l'action
 * en place et renvoie l'erreur.
 */
export function useUndo() {
  const past = useRef<UndoEntry[]>([]);
  const future = useRef<UndoEntry[]>([]);
  // Tailles des piles, en état : les boutons et les raccourcis se mettent à jour sans lire les refs au rendu.
  const [sizes, setSizes] = useState({ past: 0, future: 0 });
  const touch = () => setSizes({ past: past.current.length, future: future.current.length });

  const push = useCallback((entry: UndoEntry) => {
    past.current.push(entry);
    future.current = [];
    touch();
  }, []);

  const undo = useCallback(async (): Promise<UndoEntry | null> => {
    const entry = past.current.pop();
    if (!entry) return null;
    try {
      await entry.undo();
    } catch (error) {
      past.current.push(entry);
      touch();
      throw error;
    }
    future.current.push(entry);
    touch();
    return entry;
  }, []);

  const redo = useCallback(async (): Promise<UndoEntry | null> => {
    const entry = future.current.pop();
    if (!entry) return null;
    try {
      await entry.redo();
    } catch (error) {
      future.current.push(entry);
      touch();
      throw error;
    }
    past.current.push(entry);
    touch();
    return entry;
  }, []);

  return { push, undo, redo, canUndo: sizes.past > 0, canRedo: sizes.future > 0 };
}
