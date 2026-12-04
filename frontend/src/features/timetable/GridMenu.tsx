import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import { useEffect } from 'react';
import type { GridPoint } from './WeekGrid';

export interface GridMenuItem {
  label: string;
  onClick: () => void;
  disabled?: boolean;
}

interface Props {
  /** Position d'ouverture (fenêtre) ; null : menu fermé. */
  at: GridPoint | null;
  items: GridMenuItem[];
  onClose: () => void;
  label: string;
}

/**
 * Menu contextuel de la grille. Il reste dans la fenêtre (positionné par MUI), se ferme sur un clic extérieur, sur
 * Échap et au moindre défilement ; il se parcourt au clavier (flèches, Entrée), le focus revenant ensuite à la grille.
 */
export function GridMenu({ at, items, onClose, label }: Props) {
  useEffect(() => {
    if (!at) return;
    const close = () => onClose();
    window.addEventListener('scroll', close, true);
    window.addEventListener('wheel', close, { passive: true });
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('wheel', close);
      window.removeEventListener('resize', close);
    };
  }, [at, onClose]);

  return (
    <Menu
      open={Boolean(at)}
      onClose={onClose}
      anchorReference="anchorPosition"
      anchorPosition={at ?? undefined}
      // Sans verrou de défilement : un défilement ferme le menu (au lieu d'être bloqué).
      disableScrollLock
      slotProps={{ list: { 'aria-label': label, dense: true } }}
    >
      {items.map((item) => (
        <MenuItem
          key={item.label}
          disabled={item.disabled}
          onClick={() => {
            onClose();
            item.onClick();
          }}
        >
          {item.label}
        </MenuItem>
      ))}
    </Menu>
  );
}
