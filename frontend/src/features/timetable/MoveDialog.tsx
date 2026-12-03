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
import Typography from '@mui/material/Typography';
import { useId, useState } from 'react';
import { t } from '../../i18n';
import { dateLabel } from './labels';
import type { EditScope, TimetableSession } from './types';
import type { SessionMove } from './WeekGrid';

interface Props {
  session: TimetableSession;
  to: SessionMove;
  onClose: () => void;
  onConfirm: (scope: EditScope) => void;
}

/** Séance d'une série déposée ailleurs : même question de portée que la modification (étape 1). */
export function MoveDialog({ session, to, onClose, onConfirm }: Props) {
  const titleId = useId();
  const [scope, setScope] = useState<EditScope>('one');
  return (
    <Dialog open onClose={onClose} aria-labelledby={titleId} fullWidth maxWidth="xs">
      <DialogTitle id={titleId}>{t('Déplacer la séance')}</DialogTitle>
      <DialogContent sx={{ display: 'grid', gap: 2 }}>
        <Typography>
          {t('{class} : {from} → {to}', {
            class: session.class.name,
            from: t('{day}, {start} – {end}', { day: dateLabel(session.date), start: session.startTime, end: session.endTime }),
            to: t('{day}, {start} – {end}', { day: dateLabel(to.date), start: to.startTime, end: to.endTime }),
          })}
        </Typography>
        <FormControl>
          <FormLabel id={`${titleId}-scope`}>{t('Appliquer à')}</FormLabel>
          <RadioGroup aria-labelledby={`${titleId}-scope`} value={scope} onChange={(e) => setScope(e.target.value as EditScope)}>
            <FormControlLabel value="one" control={<Radio />} label={t('Cette séance uniquement')} />
            <FormControlLabel value="following" control={<Radio />} label={t('Cette séance et les suivantes')} />
            <FormControlLabel value="all" control={<Radio />} label={t('Toute la série')} />
          </RadioGroup>
        </FormControl>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('Annuler')}</Button>
        <Button variant="contained" onClick={() => onConfirm(scope)}>
          {t('Déplacer')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
