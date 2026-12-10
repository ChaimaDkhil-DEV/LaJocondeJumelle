import Alert from '@mui/material/Alert';
import Autocomplete from '@mui/material/Autocomplete';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControl from '@mui/material/FormControl';
import FormControlLabel from '@mui/material/FormControlLabel';
import FormGroup from '@mui/material/FormGroup';
import FormHelperText from '@mui/material/FormHelperText';
import FormLabel from '@mui/material/FormLabel';
import MenuItem from '@mui/material/MenuItem';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import TextField from '@mui/material/TextField';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import { ApiError, apiFetch, fieldErrors } from '../../api/client';
import type { Role } from '../../api/types';
import { t } from '../../i18n';
import {
  adminKeys,
  useAdminUsers,
  type AdminCategory,
  type AssignmentMode,
  type CategoryKind,
  type Circuit,
  type ClosureMode,
  type HomeButton,
  type Member,
  type ProofMode,
  type RoutingMode,
} from './api';
import { ASSIGNMENT_LABELS, CLOSURE_LABELS, formatMinutes, HOME_BUTTON_LABELS, KIND_LABELS, PROOF_MODE_LABELS, ROLE_LABELS, ROUTING_HINTS, STAFF_ROLES, ROUTING_LABELS } from './labels';

interface Values {
  name: string;
  active: boolean;
  kind: CategoryKind;
  proofMode: ProofMode;
  circuit: Circuit;
  routingMode: RoutingMode;
  creatorRoles: Role[];
  closureMode: ClosureMode;
  autoCloseAfterMinutes: string;
  finalValidation: boolean;
  assignmentMode: AssignmentMode;
  autoAssigneeId: string;
  photoRequired: boolean;
  /** Bouton de l'accueil enseignant (022) ; vide = aucun. */
  homeButton: HomeButton | '';
  recipients: Member[];
  managers: Member[];
}

function initialValues(category: AdminCategory | null | undefined): Values {
  return {
    name: category?.name ?? '',
    active: category?.active ?? true,
    kind: category?.kind ?? 'WORK',
    proofMode: category?.proofMode ?? 'BOTH',
    circuit: category?.circuit ?? 'A_DIRECT',
    routingMode: category?.routingMode ?? 'DIRECT',
    creatorRoles: category?.creatorRoles ?? ['EMPLOYEE', 'ADMIN'],
    closureMode: category?.closureMode ?? 'REQUESTER',
    autoCloseAfterMinutes: String(category?.autoCloseAfterMinutes ?? 1440),
    finalValidation: category?.finalValidation ?? false,
    assignmentMode: category?.assignmentMode ?? 'MANUAL',
    autoAssigneeId: category?.autoAssigneeId ?? '',
    photoRequired: category?.photoRequired ?? false,
    homeButton: category?.homeButton ?? '',
    recipients: category?.recipients ?? [],
    managers: category?.managers ?? [],
  };
}

function validate(v: Values): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!v.name.trim()) errors.name = t('Le nom est obligatoire.');
  if (v.kind === 'COVERAGE') return errors;
  if (v.creatorRoles.length === 0) errors.creatorRoles = t('Choisissez au moins un rôle.');
  if (v.closureMode === 'AUTO' && !/^\d+$/.test(v.autoCloseAfterMinutes.trim()))
    errors.autoCloseAfterMinutes = t('Nombre entier de minutes attendu (0 = immédiat).');
  if (v.circuit === 'B_ADMIN_VALIDATION' && v.assignmentMode === 'AUTO') {
    if (!v.autoAssigneeId) errors.autoAssigneeId = t('Choisissez l’employé désigné.');
    else if (!v.recipients.some((r) => r.id === v.autoAssigneeId))
      errors.autoAssigneeId = t('L’employé désigné doit faire partie des destinataires.');
  }
  return errors;
}

const ids = (members: Member[]) => members.map((m) => m.id).sort();
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Enregistre la catégorie puis ses destinataires et ses admins (routes séparées, contracts/rest-api.md).
 * L'affectation automatique exige que l'employé désigné soit déjà destinataire : l'ordre des appels en tient compte.
 */
async function saveCategory(current: AdminCategory | null, v: Values): Promise<AdminCategory> {
  if (v.kind === 'COVERAGE') return saveCoverageCategory(current, v);
  const circuitB = v.circuit === 'B_ADMIN_VALIDATION';
  const auto = circuitB && v.assignmentMode === 'AUTO';
  const fields = {
    name: v.name.trim(),
    routingMode: v.routingMode,
    circuit: v.circuit,
    creatorRoles: v.creatorRoles,
    closureMode: v.closureMode,
    autoCloseAfterMinutes: v.closureMode === 'AUTO' ? Number(v.autoCloseAfterMinutes) : (current?.autoCloseAfterMinutes ?? 1440),
    finalValidation: circuitB && v.finalValidation,
    photoRequired: v.photoRequired,
    // Réservé aux catégories diffusées : quitter la diffusion retire le bouton dans la même requête.
    homeButton: v.routingMode === 'BROADCAST' && v.homeButton ? v.homeButton : null,
  };
  const recipientIds = ids(v.recipients);
  const managerIds = ids(v.managers);
  const put = (id: string, kind: 'recipients' | 'managers', userIds: string[]) =>
    apiFetch<AdminCategory>(`/api/admin/categories/${id}/${kind}`, { method: 'PUT', body: { userIds } });

  if (!current) {
    let saved = await apiFetch<AdminCategory>('/api/admin/categories', {
      method: 'POST',
      body: { ...fields, assignmentMode: 'MANUAL', autoAssigneeId: null },
    });
    if (recipientIds.length > 0) saved = await put(saved.id, 'recipients', recipientIds);
    if (managerIds.length > 0) saved = await put(saved.id, 'managers', managerIds);
    if (auto) {
      saved = await apiFetch<AdminCategory>(`/api/admin/categories/${saved.id}`, {
        method: 'PATCH',
        body: { assignmentMode: 'AUTO', autoAssigneeId: v.autoAssigneeId },
      });
    }
    return saved;
  }

  const patch = {
    ...fields,
    active: v.active,
    assignmentMode: auto ? 'AUTO' : 'MANUAL',
    autoAssigneeId: auto ? v.autoAssigneeId : null,
  };
  const currentRecipients = ids(current.recipients);
  let saved: AdminCategory;
  if (auto) {
    // Destinataires d'abord (en gardant provisoirement l'ancien employé désigné), puis l'affectation.
    const keep = current.assignmentMode === 'AUTO' && current.autoAssigneeId ? [current.autoAssigneeId] : [];
    const interim = [...new Set([...recipientIds, ...keep])].sort();
    if (!same(interim, currentRecipients)) await put(current.id, 'recipients', interim);
    saved = await apiFetch<AdminCategory>(`/api/admin/categories/${current.id}`, { method: 'PATCH', body: patch });
    if (!same(interim, recipientIds)) saved = await put(current.id, 'recipients', recipientIds);
  } else {
    saved = await apiFetch<AdminCategory>(`/api/admin/categories/${current.id}`, { method: 'PATCH', body: patch });
    if (!same(recipientIds, currentRecipients)) saved = await put(current.id, 'recipients', recipientIds);
  }
  if (!same(managerIds, ids(current.managers))) saved = await put(current.id, 'managers', managerIds);
  return saved;
}

/**
 * Catégorie de garde : support technique des affectations (pas de destinataires), preuve de présence
 * et validation finale configurables. Le type ne change plus ensuite.
 */
async function saveCoverageCategory(current: AdminCategory | null, v: Values): Promise<AdminCategory> {
  const fields = {
    name: v.name.trim(),
    circuit: 'A_DIRECT' as const,
    creatorRoles: ['ADMIN'] as Role[],
    closureMode: 'MANAGER' as const,
    autoCloseAfterMinutes: 0,
    finalValidation: v.finalValidation,
    photoRequired: false,
    proofMode: v.proofMode,
  };
  const managerIds = ids(v.managers);
  const putManagers = (id: string) =>
    apiFetch<AdminCategory>(`/api/admin/categories/${id}/managers`, { method: 'PUT', body: { userIds: managerIds } });
  if (!current) {
    let saved = await apiFetch<AdminCategory>('/api/admin/categories', { method: 'POST', body: { ...fields, kind: 'COVERAGE' } });
    if (managerIds.length > 0) saved = await putManagers(saved.id);
    return saved;
  }
  let saved = await apiFetch<AdminCategory>(`/api/admin/categories/${current.id}`, { method: 'PATCH', body: { ...fields, active: v.active } });
  if (!same(managerIds, ids(current.managers))) saved = await putManagers(current.id);
  return saved;
}

interface CategoryFormDialogProps {
  open: boolean;
  category?: AdminCategory | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}

/** Création ou modification d'une catégorie : circuit, modes, photo, destinataires et admins de la catégorie. */
export function CategoryFormDialog({ open, category, onClose, onSaved }: CategoryFormDialogProps) {
  const titleId = useId();
  const queryClient = useQueryClient();
  const users = useAdminUsers();
  const [values, setValues] = useState<Values>(() => initialValues(category));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (patch: Partial<Values>) => setValues((v) => ({ ...v, ...patch }));

  const active = (users.data ?? []).filter((u) => u.active);
  const recipientOptions: Member[] = active.map((u) => ({ id: u.id, displayName: u.displayName }));
  const managerOptions: Member[] = active
    .filter((u) => u.role === 'ADMIN' || u.role === 'SUPER_ADMIN')
    .map((u) => ({ id: u.id, displayName: u.displayName }));

  const mutation = useMutation({
    mutationFn: (v: Values) => saveCategory(category ?? null, v),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: adminKeys.categories }),
        queryClient.invalidateQueries({ queryKey: adminKeys.users }),
        queryClient.invalidateQueries({ queryKey: ['categories'] }),
        queryClient.invalidateQueries({ queryKey: ['requests', 'detail'] }),
      ]);
      onSaved(category ? t('Catégorie enregistrée.') : t('Catégorie créée.'));
    },
    onError: async (error) => {
      setErrors(fieldErrors(error));
      // Une partie a pu être enregistrée (catégorie créée, destinataires non) : on recharge les listes,
      // y compris celle du formulaire « Nouvelle demande ».
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: adminKeys.categories }),
        queryClient.invalidateQueries({ queryKey: ['categories'] }),
      ]);
    },
  });

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const found = validate(values);
    setErrors(found);
    if (Object.keys(found).length === 0) mutation.mutate(values);
  }

  const generalError =
    mutation.error instanceof ApiError ? mutation.error.message : mutation.error ? t('Enregistrement impossible.') : null;
  const circuitB = values.circuit === 'B_ADMIN_VALIDATION';
  const coverage = values.kind === 'COVERAGE';

  return (
    <Dialog
      open={open}
      onClose={onClose}
      aria-labelledby={titleId}
      fullWidth
      maxWidth="sm"
      slotProps={{
        transition: {
          onEnter: () => {
            setValues(initialValues(category));
            setErrors({});
            mutation.reset();
          },
        },
      }}
    >
      <Box component="form" noValidate onSubmit={submit}>
        <DialogTitle id={titleId}>{category ? t('Modifier : {name}', { name: category.name }) : t('Nouvelle catégorie')}</DialogTitle>
        <DialogContent sx={{ display: 'grid', gap: 2.5, pt: '8px !important' }}>
          <Alert severity="info">{t('Les modifications s’appliquent uniquement aux nouvelles demandes.')}</Alert>
          <TextField
            id="categorie-nom"
            label={t('Nom de la catégorie')}
            required
            value={values.name}
            onChange={(e) => set({ name: e.target.value })}
            error={Boolean(errors.name)}
            helperText={errors.name}
            slotProps={{ htmlInput: { maxLength: 60 } }}
          />
          {category && (
            <FormControlLabel
              control={<Checkbox checked={values.active} onChange={(e) => set({ active: e.target.checked })} />}
              label={t('Catégorie active (proposée à la création des demandes)')}
            />
          )}

          {category ? (
            <FormHelperText sx={{ mt: -1 }}>{t('Type : {kind} (non modifiable)', { kind: KIND_LABELS[values.kind] })}</FormHelperText>
          ) : (
            <FormControl component="fieldset">
              <FormLabel component="legend">{t('Type de catégorie')}</FormLabel>
              <RadioGroup value={values.kind} onChange={(e) => set({ kind: e.target.value as CategoryKind })}>
                {(Object.keys(KIND_LABELS) as CategoryKind[]).map((k) => (
                  <FormControlLabel key={k} value={k} control={<Radio />} label={KIND_LABELS[k]} />
                ))}
              </RadioGroup>
              <FormHelperText>{t('Le type ne pourra plus être modifié après la création.')}</FormHelperText>
            </FormControl>
          )}

          {coverage && (
            <>
              <FormControl component="fieldset">
                <FormLabel component="legend">{t('Preuve de présence exigée')}</FormLabel>
                <RadioGroup value={values.proofMode} onChange={(e) => set({ proofMode: e.target.value as ProofMode })}>
                  {(Object.keys(PROOF_MODE_LABELS) as ProofMode[]).map((p) => (
                    <FormControlLabel key={p} value={p} control={<Radio />} label={PROOF_MODE_LABELS[p]} />
                  ))}
                </RadioGroup>
              </FormControl>
              <FormControlLabel
                control={<Checkbox checked={values.finalValidation} onChange={(e) => set({ finalValidation: e.target.checked })} />}
                label={t('Validation finale de la garde par l’administration')}
              />
            </>
          )}

          {!coverage && (
            <>
              <FormControl component="fieldset">
                <FormLabel component="legend">{t('Mode de routage')}</FormLabel>
                <RadioGroup
                  value={values.routingMode}
                  onChange={(e) => {
                    const routingMode = e.target.value as RoutingMode;
                    // Le circuit découle du mode ; hors validation, la clôture ne revient pas à l'administration.
                    set({
                      routingMode,
                      circuit: routingMode === 'VIA_ADMIN' ? 'B_ADMIN_VALIDATION' : 'A_DIRECT',
                      ...(routingMode !== 'VIA_ADMIN' && values.closureMode === 'MANAGER' ? { closureMode: 'REQUESTER' as const } : {}),
                    });
                  }}
                >
                  {(Object.keys(ROUTING_LABELS) as RoutingMode[]).map((m) => (
                    <FormControlLabel key={m} value={m} control={<Radio />} label={ROUTING_LABELS[m]} />
                  ))}
                </RadioGroup>
                <FormHelperText>{ROUTING_HINTS[values.routingMode]}</FormHelperText>
              </FormControl>

              {values.routingMode === 'BROADCAST' && (
                <TextField
                  select
                  id="categorie-bouton-accueil"
                  label={t('Bouton de l’accueil enseignant')}
                  value={values.homeButton}
                  onChange={(e) => set({ homeButton: e.target.value as HomeButton | '' })}
                  error={Boolean(errors.homeButton)}
                  helperText={errors.homeButton ?? t('Le bouton de l’accueil vocal qui envoie un vocal à cette catégorie ; un bouton ne mène qu’à une catégorie. « Enseignement » est le bouton des membres de la catégorie Administration.')}
                  slotProps={{ select: { displayEmpty: true } }}
                >
                  <MenuItem value="">{t('Aucun')}</MenuItem>
                  {(Object.keys(HOME_BUTTON_LABELS) as HomeButton[]).map((b) => (
                    <MenuItem key={b} value={b}>
                      {HOME_BUTTON_LABELS[b]}
                    </MenuItem>
                  ))}
                </TextField>
              )}

              {circuitB && (
                <>
                  <FormControlLabel
                    control={<Checkbox checked={values.finalValidation} onChange={(e) => set({ finalValidation: e.target.checked })} />}
                    label={t('Validation finale par un admin')}
                  />
                  <FormControl component="fieldset">
                    <FormLabel component="legend">{t('Affectation après approbation')}</FormLabel>
                    <RadioGroup value={values.assignmentMode} onChange={(e) => set({ assignmentMode: e.target.value as AssignmentMode })}>
                      {(Object.keys(ASSIGNMENT_LABELS) as AssignmentMode[]).map((m) => (
                        <FormControlLabel key={m} value={m} control={<Radio />} label={ASSIGNMENT_LABELS[m]} />
                      ))}
                    </RadioGroup>
                  </FormControl>
                </>
              )}

              <FormControl component="fieldset" error={Boolean(errors.creatorRoles)}>
                <FormLabel component="legend">{t('Qui peut créer une demande')}</FormLabel>
                <FormGroup>
                  {STAFF_ROLES.map((role) => (
                    <FormControlLabel
                      key={role}
                      label={ROLE_LABELS[role]}
                      control={
                        <Checkbox
                          checked={values.creatorRoles.includes(role)}
                          onChange={(e) =>
                            set({ creatorRoles: e.target.checked ? [...values.creatorRoles, role] : values.creatorRoles.filter((r) => r !== role) })
                          }
                        />
                      }
                    />
                  ))}
                </FormGroup>
                {errors.creatorRoles && <FormHelperText>{errors.creatorRoles}</FormHelperText>}
              </FormControl>

              <TextField
                select
                id="categorie-cloture"
                label={t('Clôture')}
                value={values.closureMode}
                onChange={(e) => set({ closureMode: e.target.value as ClosureMode })}
              >
                {(Object.keys(CLOSURE_LABELS) as ClosureMode[]).map((m) => (
                  <MenuItem key={m} value={m} disabled={m === 'MANAGER' && values.routingMode !== 'VIA_ADMIN'}>
                    {CLOSURE_LABELS[m]}
                  </MenuItem>
                ))}
              </TextField>
              {values.closureMode === 'AUTO' && (
                <TextField
                  id="categorie-delai-cloture"
                  label={t('Délai avant clôture automatique (minutes)')}
                  value={values.autoCloseAfterMinutes}
                  onChange={(e) => set({ autoCloseAfterMinutes: e.target.value })}
                  error={Boolean(errors.autoCloseAfterMinutes)}
                  helperText={
                    errors.autoCloseAfterMinutes ??
                    (/^\d+$/.test(values.autoCloseAfterMinutes) ? t('Le demandeur peut contester pendant {duration}.', { duration: formatMinutes(Number(values.autoCloseAfterMinutes)) }) : ' ')
                  }
                  slotProps={{ htmlInput: { inputMode: 'numeric', pattern: '[0-9]*' } }}
                />
              )}
              {values.routingMode === 'BROADCAST' && (
                // Diffusion (023, D7) : la réponse ne clôt pas la demande ; la règle de clôture reste saisie mais ne s'applique pas.
                <FormHelperText sx={{ mt: -1 }}>{t('Sans effet : une demande vocale reste ouverte après la réponse. L’expéditeur ou la personne qui l’a prise en charge peut la clôturer.')}</FormHelperText>
              )}

              <FormControlLabel
                control={<Checkbox checked={values.photoRequired} onChange={(e) => set({ photoRequired: e.target.checked })} />}
                label={t('Photo de preuve obligatoire')}
              />

              <Autocomplete
                multiple
                id="categorie-destinataires"
                options={recipientOptions}
                value={values.recipients}
                onChange={(_e, recipients) => set({ recipients })}
                getOptionLabel={(o) => o.displayName}
                isOptionEqualToValue={(a, b) => a.id === b.id}
                loading={users.isPending}
                noOptionsText={t('Aucun compte')}
                renderInput={(params) => (
                  <TextField
                    {...params}
                    label={t('Destinataires')}
                    helperText={
                      values.routingMode === 'VIA_ADMIN'
                        ? t('Employés qui peuvent réaliser les demandes après approbation.')
                        : values.routingMode === 'PEER'
                          ? t('Enseignants à qui un collègue peut écrire.')
                          : values.routingMode === 'BROADCAST'
                            ? t('Membres qui reçoivent chaque demande ; le premier qui répond en vocal la prend en charge.')
                            : t('Service qui reçoit les demandes (un seul destinataire : choisi automatiquement).')
                    }
                  />
                )}
              />
              {values.routingMode === 'BROADCAST' && values.recipients.length === 0 && (
                <Alert severity="warning">{t('Aucun membre : personne ne pourra envoyer de demande à cette catégorie.')}</Alert>
              )}
              {circuitB && values.assignmentMode === 'AUTO' && (
                <TextField
                  select
                  id="categorie-employe-designe"
                  label={t('Employé désigné')}
                  value={values.autoAssigneeId}
                  onChange={(e) => set({ autoAssigneeId: e.target.value })}
                  error={Boolean(errors.autoAssigneeId)}
                  helperText={errors.autoAssigneeId ?? t('Choisi parmi les destinataires.')}
                >
                  {values.recipients.map((r) => (
                    <MenuItem key={r.id} value={r.id}>
                      {r.displayName}
                    </MenuItem>
                  ))}
                </TextField>
              )}
            </>
          )}
          <Autocomplete
            multiple
            id="categorie-admins"
            options={managerOptions}
            value={values.managers}
            onChange={(_e, managers) => set({ managers })}
            getOptionLabel={(o) => o.displayName}
            isOptionEqualToValue={(a, b) => a.id === b.id}
            loading={users.isPending}
            noOptionsText={t('Aucun admin')}
            renderInput={(params) => (
              <TextField {...params} label={t('Admins de la catégorie')} helperText={t('Admins et super administrateurs uniquement.')} />
            )}
          />

          {generalError && (
            <Alert severity="error" role="alert">
              {generalError}
            </Alert>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose}>{t('Annuler')}</Button>
          <Button type="submit" variant="contained" loading={mutation.isPending}>
            {t('Enregistrer la catégorie')}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}
