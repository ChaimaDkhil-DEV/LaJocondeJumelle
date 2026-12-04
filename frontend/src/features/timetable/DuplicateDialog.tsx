import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControl from '@mui/material/FormControl';
import FormControlLabel from '@mui/material/FormControlLabel';
import FormLabel from '@mui/material/FormLabel';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import { useId, useState, type FormEvent } from 'react';
import { fieldErrors } from '../../api/client';
import { t } from '../../i18n';
import { conflictsOf, useDuplicatePreview, useDuplicateSession, type DuplicateInput, type DuplicateResult } from './api';
import { ConflictList } from './ConflictList';
import { dateLabel, isoWeekday } from './labels';
import type { TimetableSession } from './types';

/** Jours proposés : lundi à samedi (ISO 1 à 6). */
const days = (): Array<{ weekday: number; label: string }> => [
  { weekday: 1, label: t('Lun') },
  { weekday: 2, label: t('Mar') },
  { weekday: 3, label: t('Mer') },
  { weekday: 4, label: t('Jeu') },
  { weekday: 5, label: t('Ven') },
  { weekday: 6, label: t('Sam') },
];

interface Props {
  session: TimetableSession;
  onClose: () => void;
  /** Duplication enregistrée : la page affiche la notification et propose « Annuler ». */
  onDone: (result: DuplicateResult) => void;
}

/**
 * Dupliquer une séance vers d'autres jours, sans ressaisie : la copie reprend classe, horaires, matière et salle et
 * reste indépendante de l'originale. Aperçu en direct (séances créées, jours ignorés pour conflit), puis un seul envoi :
 * le serveur crée tout en une transaction.
 */
export function DuplicateDialog({ session, onClose, onDone }: Props) {
  const titleId = useId();
  const sourceWeekday = isoWeekday(session.date);
  const [weekdays, setWeekdays] = useState<number[]>([]);
  const [mode, setMode] = useState<'week' | 'period'>('week');
  const [period, setPeriod] = useState<{ from: string; to: string } | null>(null);
  const duplicate = useDuplicateSession();

  const input: DuplicateInput = { weekdays: [...weekdays].sort((a, b) => a - b), mode, ...(mode === 'period' && period ? period : {}) };
  const preview = useDuplicatePreview(session.id, input, weekdays.length > 0);
  // Toute la période : Du / Au proposés par le serveur (la période de la série), puis modifiables.
  const suggested = mode === 'period' && !period && preview.data ? preview.data.period : null;
  if (suggested) setPeriod(suggested);

  const errors = fieldErrors(duplicate.error ?? preview.error);
  const conflicts = conflictsOf(duplicate.error);
  const count = preview.data?.created ?? 0;
  const skipped = preview.data?.skipped.length ?? 0;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (weekdays.length === 0) return;
    duplicate.mutate(
      { id: session.id, ...input },
      {
        onSuccess: (result) => {
          onDone(result);
          onClose();
        },
      },
    );
  }

  return (
    <Dialog open onClose={onClose} aria-labelledby={titleId} fullWidth maxWidth="sm">
      <Box component="form" onSubmit={submit} noValidate>
        <DialogTitle id={titleId}>{t('Dupliquer la séance')}</DialogTitle>
        <DialogContent sx={{ display: 'grid', gap: 2, pt: '8px !important' }}>
          {conflicts && <ConflictList conflicts={conflicts} />}
          <Box sx={{ p: 1.5, borderRadius: 1, bgcolor: 'action.hover' }}>
            <Typography sx={{ fontWeight: 600 }}>{session.class.name}</Typography>
            <Typography variant="body2">
              {t('{day}, {start} – {end}', { day: dateLabel(session.date), start: session.startTime, end: session.endTime })}
            </Typography>
            {(session.subject || session.room) && (
              <Typography variant="body2" color="text.secondary">
                {[session.subject, session.room].filter(Boolean).join(' · ')}
              </Typography>
            )}
          </Box>

          <FormControl>
            <FormLabel id={`${titleId}-days`}>{t('Vers les jours')}</FormLabel>
            <ToggleButtonGroup
              aria-labelledby={`${titleId}-days`}
              value={weekdays}
              onChange={(_e, value: number[]) => setWeekdays(value)}
              size="small"
              sx={{ mt: 1, flexWrap: 'wrap' }}
            >
              {days().map((d) => (
                <ToggleButton key={d.weekday} value={d.weekday} disabled={d.weekday === sourceWeekday} sx={{ minWidth: 52 }}>
                  {d.label}
                </ToggleButton>
              ))}
            </ToggleButtonGroup>
          </FormControl>

          <FormControl>
            <RadioGroup aria-label={t('Période')} value={mode} onChange={(e) => setMode(e.target.value as 'week' | 'period')}>
              <FormControlLabel value="week" control={<Radio />} label={t('Cette semaine seulement')} />
              <FormControlLabel value="period" control={<Radio />} label={session.seriesId ? t('Toute la période de la série') : t('Sur une période')} />
            </RadioGroup>
          </FormControl>
          {mode === 'period' && period && (
            <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' } }}>
              <TextField
                type="date"
                label={t('Du')}
                value={period.from}
                onChange={(e) => setPeriod({ ...period, from: e.target.value })}
                slotProps={{ inputLabel: { shrink: true } }}
                error={Boolean(errors.from)}
                helperText={errors.from}
              />
              <TextField
                type="date"
                label={t('Au')}
                value={period.to}
                onChange={(e) => setPeriod({ ...period, to: e.target.value })}
                slotProps={{ inputLabel: { shrink: true } }}
                error={Boolean(errors.to)}
                helperText={errors.to}
              />
            </Box>
          )}

          <Box aria-live="polite" sx={{ display: 'grid', gap: 1 }}>
            {weekdays.length > 0 && preview.data && (
              <Typography>{count === 1 ? t('1 séance sera créée.') : t('{count} séances seront créées.', { count })}</Typography>
            )}
            {skipped > 0 && (
              <Alert severity="warning">
                {skipped === 1 ? t('1 jour ignoré : créneau déjà occupé.') : t('{count} jours ignorés : créneaux déjà occupés.', { count: skipped })}
              </Alert>
            )}
            {errors.weekdays && <Alert severity="error">{errors.weekdays}</Alert>}
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose}>{t('Annuler')}</Button>
          <Button type="submit" variant="contained" disabled={weekdays.length === 0 || count === 0} loading={duplicate.isPending}>
            {t('Dupliquer')}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}
