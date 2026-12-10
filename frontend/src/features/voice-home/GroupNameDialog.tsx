import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import TextField from '@mui/material/TextField';
import { useId, useState, type FormEvent } from 'react';
import { ApiError } from '../../api/client';
import { t } from '../../i18n';
import { useNameGroup, type GroupHomeButton } from './api';

interface Props {
  button: GroupHomeButton;
  /** Groupe à renommer ; absent : création. */
  group?: { id: string; name: string };
  onClose: () => void;
  onSaved: (group: { id: string; name: string } | null) => void;
}

/** « + Groupe » et « Nom » (023, D4) : un seul champ, le nom. */
export function GroupNameDialog({ button, group, onClose, onSaved }: Props) {
  const titleId = useId();
  const save = useNameGroup(button);
  const [name, setName] = useState(group?.name ?? '');
  const [missing, setMissing] = useState(false);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const trimmed = name.trim();
    setMissing(!trimmed);
    if (!trimmed || save.isPending) return;
    save.mutate({ id: group?.id, name: trimmed }, { onSuccess: (id) => onSaved(id ? { id, name: trimmed } : null) });
  }

  return (
    <Dialog open onClose={onClose} aria-labelledby={titleId} fullWidth maxWidth="xs">
      <Box component="form" noValidate onSubmit={submit}>
        <DialogTitle id={titleId}>{group ? t('Renommer le groupe') : t('Nouveau groupe')}</DialogTitle>
        <DialogContent sx={{ display: 'grid', gap: 2, pt: '8px !important' }}>
          <TextField
            id="groupe-accueil-nom"
            label={t('Nom du groupe')}
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            error={missing}
            helperText={missing ? t('Le nom est obligatoire.') : undefined}
            slotProps={{ htmlInput: { maxLength: 60 } }}
          />
          {save.error && <Alert severity="error">{save.error instanceof ApiError ? save.error.message : t('Enregistrement impossible.')}</Alert>}
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose} sx={{ minHeight: 44 }}>
            {t('Annuler')}
          </Button>
          <Button type="submit" variant="contained" loading={save.isPending} sx={{ minHeight: 44 }}>
            {group ? t('Enregistrer') : t('Créer')}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}
