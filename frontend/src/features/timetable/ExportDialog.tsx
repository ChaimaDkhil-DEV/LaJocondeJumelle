import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControl from '@mui/material/FormControl';
import FormControlLabel from '@mui/material/FormControlLabel';
import FormLabel from '@mui/material/FormLabel';
import MenuItem from '@mui/material/MenuItem';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import TextField from '@mui/material/TextField';
import { useId, useState, type FormEvent } from 'react';
import { apiDownload } from '../../api/client';
import { useToast } from '../../components/Toast';
import { t } from '../../i18n';
import { addDays, dateLabel } from './labels';

type Format = 'pdf' | 'docx';
type Scope = 'current' | 'class' | 'teachers' | 'classes';
type Period = 'week' | 'template';

interface Props {
  /** Ce que la page affiche : un enseignant ou une classe (absent : rien de choisi). */
  shown: { kind: 'teacher' | 'class'; id: string; name: string } | null;
  classes: Array<{ id: string; name: string }>;
  /** Lundi de la semaine affichée. */
  week: string;
  onClose: () => void;
}

/** Enregistre un fichier reçu sous le nom donné. */
function saveFile(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * Export d'un emploi du temps en PDF ou en Word : l'enseignant (ou la classe) affiché, une classe choisie, ou tous
 * les enseignants / toutes les classes (une page chacun) ; la semaine affichée ou la trame (séries seulement, sans
 * exceptions) ; matière et salle en option. Le serveur produit le fichier et vérifie les droits.
 */
export function ExportDialog({ shown, classes, week, onClose }: Props) {
  const titleId = useId();
  const toast = useToast();
  const [format, setFormat] = useState<Format>('pdf');
  const [scope, setScope] = useState<Scope>(shown ? 'current' : 'teachers');
  const [classId, setClassId] = useState('');
  const [period, setPeriod] = useState<Period>('week');
  const [details, setDetails] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const target =
    scope === 'current' && shown
      ? { scope: shown.kind, id: shown.id }
      : scope === 'class'
        ? classId
          ? { scope: 'class', id: classId }
          : null
        : { scope };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!target) return;
    const params = new URLSearchParams({ format, scope: target.scope, ...('id' in target ? { id: target.id } : {}), period, week, details: String(details) });
    setPending(true);
    setError(null);
    try {
      const { blob, fileName } = await apiDownload(`/api/timetable/export?${params.toString()}`);
      const name = fileName ?? `emploi-du-temps_${week}.${format}`;
      saveFile(blob, name);
      toast.success(t('Export enregistré : {file}', { file: name }));
      onClose();
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : t('L’export a échoué. Réessayez.'));
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open onClose={onClose} aria-labelledby={titleId} fullWidth maxWidth="sm">
      <Box component="form" onSubmit={submit} noValidate>
        <DialogTitle id={titleId}>{t('Exporter l’emploi du temps')}</DialogTitle>
        <DialogContent sx={{ display: 'grid', gap: 2, pt: '8px !important' }}>
          {error && <Alert severity="error">{error}</Alert>}
          <FormControl>
            <FormLabel id={`${titleId}-format`}>{t('Format')}</FormLabel>
            <RadioGroup row aria-labelledby={`${titleId}-format`} value={format} onChange={(e) => setFormat(e.target.value as Format)}>
              <FormControlLabel value="pdf" control={<Radio />} label={t('PDF')} />
              <FormControlLabel value="docx" control={<Radio />} label={t('Word (.docx)')} />
            </RadioGroup>
          </FormControl>

          <FormControl>
            <FormLabel id={`${titleId}-scope`}>{t('Contenu')}</FormLabel>
            <RadioGroup aria-labelledby={`${titleId}-scope`} value={scope} onChange={(e) => setScope(e.target.value as Scope)}>
              {shown && (
                <FormControlLabel
                  value="current"
                  control={<Radio />}
                  label={shown.kind === 'teacher' ? t('L’enseignant affiché : {name}', { name: shown.name }) : t('La classe affichée : {name}', { name: shown.name })}
                />
              )}
              <FormControlLabel value="class" control={<Radio />} label={t('Une classe')} />
              <FormControlLabel value="teachers" control={<Radio />} label={t('Tous les enseignants (une page chacun)')} />
              <FormControlLabel value="classes" control={<Radio />} label={t('Toutes les classes (une page chacune)')} />
            </RadioGroup>
          </FormControl>
          {scope === 'class' && (
            <TextField select label={t('Classe')} value={classId} onChange={(e) => setClassId(e.target.value)}>
              {classes.map((c) => (
                <MenuItem key={c.id} value={c.id}>
                  {c.name}
                </MenuItem>
              ))}
            </TextField>
          )}

          <FormControl>
            <FormLabel id={`${titleId}-period`}>{t('Période')}</FormLabel>
            <RadioGroup aria-labelledby={`${titleId}-period`} value={period} onChange={(e) => setPeriod(e.target.value as Period)}>
              <FormControlLabel
                value="week"
                control={<Radio />}
                label={t('Semaine affichée (du {from} au {to})', { from: dateLabel(week), to: dateLabel(addDays(week, 6)) })}
              />
              <FormControlLabel value="template" control={<Radio />} label={t('Trame : les séries seulement, sans les exceptions')} />
            </RadioGroup>
          </FormControl>

          <FormControlLabel control={<Checkbox checked={details} onChange={(e) => setDetails(e.target.checked)} />} label={t('Inclure la matière et la salle')} />
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose}>{t('Annuler')}</Button>
          <Button type="submit" variant="contained" disabled={!target} loading={pending}>
            {t('Exporter')}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}
