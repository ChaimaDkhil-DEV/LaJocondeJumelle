import Alert from '@mui/material/Alert';
import Autocomplete from '@mui/material/Autocomplete';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import ListSubheader from '@mui/material/ListSubheader';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { Square, SquareCheckBig } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { ApiError } from '../../api/client';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { t } from '../../i18n';
import { useAdminUsers } from '../admin/api';
import { useGroupMembers, useSaveHomeGroup, type GroupHomeButton } from './api';
import { HOME_BUTTON_FACES } from './buttonLabels';

interface Person {
  id: string;
  displayName: string;
}

interface PeopleFieldProps {
  button: GroupHomeButton;
  categoryId: string;
  value: Person[];
  onChange: (people: Person[]) => void;
}

/** Personnes d'un groupe, parmi tout le personnel actif : celles de la catégorie d'abord. */
function PeopleField({ button, categoryId, value, onChange }: PeopleFieldProps) {
  const users = useAdminUsers();
  const category = HOME_BUTTON_FACES[button].label();
  const staff = (users.data ?? [])
    .filter((u) => u.active)
    .map((u) => ({ id: u.id, displayName: u.displayName, jobTitle: u.jobTitle, listed: u.recipientCategories.some((c) => c.id === categoryId) }))
    .sort((a, b) => Number(b.listed) - Number(a.listed) || a.displayName.localeCompare(b.displayName, 'fr'));
  const chosen = new Set(value.map((p) => p.id));
  const joining = staff.filter((p) => chosen.has(p.id) && !p.listed);
  if (users.error && !users.data) {
    return (
      <Alert severity="warning" action={<Button color="inherit" onClick={() => void users.refetch()}>{t('Réessayer')}</Button>}>
        {t('Impossible de charger le personnel.')}
      </Alert>
    );
  }
  return (
    <>
      <Autocomplete
        multiple
        disableCloseOnSelect
        id="groupe-accueil-personnes"
        options={staff}
        value={staff.filter((p) => chosen.has(p.id))}
        // Ordre du choix conservé ; une personne absente de la liste (compte non chargé) n'est pas perdue.
        onChange={(_event, next) => {
          const kept = value.filter((p) => next.some((n) => n.id === p.id) || !staff.some((s) => s.id === p.id));
          onChange([...kept, ...next.filter((n) => !chosen.has(n.id)).map(({ id, displayName }) => ({ id, displayName }))]);
        }}
        getOptionLabel={(p) => p.displayName}
        getOptionKey={(p) => p.id}
        groupBy={(p) => (p.listed ? t('Dans la catégorie {category}', { category }) : t('Reste du personnel'))}
        // Sections nommées pour les lecteurs d'écran (MUI n'affiche qu'un titre).
        renderGroup={({ key, group, children }) => (
          <Box component="li" key={key} role="group" aria-label={group}>
            <ListSubheader component="div" aria-hidden="true" sx={{ top: -8 }}>
              {group}
            </ListSubheader>
            <Box component="ul" role="presentation" sx={{ p: 0 }}>
              {children}
            </Box>
          </Box>
        )}
        isOptionEqualToValue={(a, b) => a.id === b.id}
        loading={users.isPending}
        noOptionsText={t('Aucun employé')}
        renderOption={({ key, ...props }, option, { selected }) => (
          <Box component="li" key={key} {...props} sx={{ minHeight: 48, gap: 1 }}>
            {/* Simple image : l'option dit déjà si elle est choisie (aria-selected). */}
            {selected ? <SquareCheckBig size={20} aria-hidden="true" style={{ flex: 'none' }} /> : <Square size={20} aria-hidden="true" style={{ flex: 'none' }} />}
            <Box sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
              {option.displayName}
              {option.jobTitle && (
                <Typography component="span" variant="body2" color="text.secondary" sx={{ display: 'block' }}>
                  {option.jobTitle}
                </Typography>
              )}
            </Box>
          </Box>
        )}
        renderInput={(params) => <TextField {...params} label={t('Personnes du groupe')} />}
      />
      {joining.length > 0 && (
        <Alert severity="info">
          {t('Personnes ajoutées aussi dans la catégorie {category} : {names}. Elles recevront également les messages envoyés à « Tous ».', {
            category,
            names: joining.map((p) => p.displayName).join(', '),
          })}
          {button === 'ADMINISTRATION' && ` ${t('Elles auront aussi le bouton « Enseignement ».')}`}
        </Alert>
      )}
    </>
  );
}

export type GroupDialogMode = 'create' | 'rename' | 'people';

interface Props {
  mode: GroupDialogMode;
  button: GroupHomeButton;
  categoryId: string;
  /** Groupe à modifier ; absent : création. */
  group?: { id: string; name: string };
  onClose: () => void;
  onSaved: (group: { id: string; name: string } | null) => void;
}

function GroupForm({ mode, button, categoryId, group, members, onClose, onSaved }: Props & { members: Person[] }) {
  const save = useSaveHomeGroup(button);
  const [name, setName] = useState(group?.name ?? '');
  const [people, setPeople] = useState(members);
  const [missing, setMissing] = useState(false);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const trimmed = name.trim();
    setMissing(!trimmed);
    if (!trimmed || save.isPending) return;
    save.mutate(
      { id: group?.id, name: trimmed, memberIds: mode === 'rename' ? undefined : people.map((p) => p.id) },
      { onSuccess: (id) => onSaved(id ? { id, name: trimmed } : null) },
    );
  }

  return (
    <Box component="form" noValidate onSubmit={submit}>
      <DialogContent sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 2, pt: '8px !important' }}>
        {mode !== 'people' && (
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
        )}
        {mode !== 'rename' && <PeopleField button={button} categoryId={categoryId} value={people} onChange={setPeople} />}
        {mode === 'people' && (
          <Typography variant="body2" color="text.secondary">
            {t('Retirer une personne du groupe la laisse dans la catégorie.')}
          </Typography>
        )}
        {save.error && <Alert severity="error">{save.error instanceof ApiError ? save.error.message : t('Enregistrement impossible.')}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} sx={{ minHeight: 44 }}>
          {t('Annuler')}
        </Button>
        <Button type="submit" variant="contained" loading={save.isPending} sx={{ minHeight: 44 }}>
          {mode === 'create' ? t('Créer') : t('Enregistrer')}
        </Button>
      </DialogActions>
    </Box>
  );
}

/** Formulaire ouvert une fois les vrais membres lus : la page ne montre ni l'appelant, ni les membres hors catégorie. */
function PeopleForm(props: Props & { group: { id: string; name: string } }) {
  const { members, failed, refetch } = useGroupMembers(props.group.id);
  // Lus une fois : une relecture en arrière-plan, même ratée, ne doit pas effacer les choix en cours.
  const [initial, setInitial] = useState<Person[]>();
  if (members && !initial) setInitial(members);
  if (initial) return <GroupForm {...props} members={initial} />;
  return (
    <DialogContent>
      {failed ? <ErrorState message={t('Impossible de charger les personnes du groupe.')} actionLabel={t('Réessayer')} onAction={refetch} /> : <LoadingState />}
    </DialogContent>
  );
}

/** « + Groupe » (nom et personnes), « Nom » (renommer) et « Choisir les personnes » (023, D4) : super administrateur. */
export function GroupDialog(props: Props) {
  const titleId = useId();
  const { mode, group, onClose } = props;
  return (
    <Dialog open onClose={onClose} aria-labelledby={titleId} fullWidth maxWidth="xs">
      <DialogTitle id={titleId} sx={{ overflowWrap: 'anywhere' }}>
        {mode === 'create' ? t('Nouveau groupe') : mode === 'rename' ? t('Renommer le groupe') : t('Personnes du groupe {name}', { name: group?.name ?? '' })}
      </DialogTitle>
      {mode === 'people' && group ? <PeopleForm {...props} group={group} /> : <GroupForm {...props} members={[]} />}
    </Dialog>
  );
}
