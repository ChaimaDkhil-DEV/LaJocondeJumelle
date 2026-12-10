import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '../../api/client';
import type { HomeButton, Priority, Role } from '../../api/types';
import type { RoutingMode } from '../requests/types';
import type { AccountsImportReport } from './csvImport';

export interface AdminUser {
  id: string;
  username: string;
  displayName: string;
  jobTitle: string | null;
  role: Role;
  active: boolean;
  mustChangePassword: boolean;
  createdAt: string;
  /** Catégories dont le compte est destinataire (sans catégorie : jamais proposé à l'affectation). */
  recipientCategories: Array<{ id: string; name: string }>;
  /** Affectations : étage de rattachement d'un surveillant (004). */
  floor?: { id: string; name: string } | null;
  /** Groupes actifs du compte (Surveillants, Enseignants…) : section « Surveillance », gardes. */
  groups?: Array<{ id: string; name: string }>;
}

/** Employé de la liste en lecture seule (011) : six informations, sans identifiant de connexion. */
export interface EmployeeListItem {
  id: string;
  displayName: string;
  jobTitle: string | null;
  role: Role;
  active: boolean;
  groups: Array<{ id: string; name: string }>;
  floor: { id: string; name: string } | null;
}

export type Circuit = 'A_DIRECT' | 'B_ADMIN_VALIDATION';
export type { RoutingMode };
export type ClosureMode = 'AUTO' | 'REQUESTER' | 'MANAGER';
export type AssignmentMode = 'MANUAL' | 'AUTO';
/** Demandes de travail ou couverture de classe ; fixé à la création. */
export type CategoryKind = 'WORK' | 'COVERAGE';
export type ProofMode = 'PHOTO' | 'QR' | 'BOTH';

export interface DeadlineRule {
  priority: Priority;
  validationMinutes: number | null;
  takeoverMinutes: number | null;
  completionMinutes: number | null;
  /** Couverture : arrivée en classe après acceptation. */
  arrivalMinutes?: number | null;
}

export interface Member {
  id: string;
  displayName: string;
}

/** Boutons de l'accueil vocal (022, D3 ; TEACHING depuis R20) : type partagé avec l'API. */
export type { HomeButton } from '../../api/types';

export interface AdminCategory {
  id: string;
  name: string;
  active: boolean;
  circuit: Circuit;
  routingMode: RoutingMode;
  creatorRoles: Role[];
  closureMode: ClosureMode;
  autoCloseAfterMinutes: number;
  finalValidation: boolean;
  assignmentMode: AssignmentMode;
  autoAssigneeId: string | null;
  photoRequired: boolean;
  kind: CategoryKind;
  proofMode: ProofMode;
  /** Bouton de l'accueil enseignant relié à la catégorie (022, D3) ; seulement pour une catégorie diffusée. */
  homeButton?: HomeButton | null;
  recipients: Member[];
  managers: Member[];
  deadlineRules: DeadlineRule[];
}

/** Consigne (spec 009) : utilisée pour les propositions automatiques ; `categoryId` null = générale. */
export interface AdminGuideline {
  id: string;
  title: string;
  body: string;
  categoryId: string | null;
  categoryName: string | null;
  active: boolean;
  updatedAt: string;
  updatedBy: Member;
}

export interface GuidelineInput {
  title: string;
  body: string;
  categoryId: string | null;
  active: boolean;
}

export interface AdminSettings {
  voiceMaxSeconds: number;
  voiceMaxBytes: number;
  attachmentMaxBytes: number;
  attachmentMaxPerMessage: number;
  allowedPhotoTypes: string[];
  allowedDocumentTypes: string[];
  draftsEnabled: boolean;
  /** Accueil vocal du personnel (022, D4 ; 023, D5) ; absent d'un serveur qui ne le connaît pas. */
  teacherVoiceHomeEnabled?: boolean;
  deadlineWarnPercent: number;
  sessionIdleMinutes: number;
  sessionMaxHours: number;
  coverageUrgencyThresholdMinutes: number;
  coverageEscalationMinutes: number;
  /** Heure locale du rappel du matin (HH:MM). */
  coverageMorningReminderTime: string;
  coverageCloseReminderMinutes: number;
  coverageCloseEscalationMinutes: number;
  coverageSupportReminderMinutes: number;
  coverageSupportReminderMax: number;
  coverageRetentionMonths: number;
  /** Notifications push (014) : jours d'envoi (MON … SUN), heures de début et de fin (HH:MM), heure de l'école. */
  pushWindowDays: string[];
  pushWindowStart: string;
  pushWindowEnd: string;
  /** Transferts entre administrateurs (018) : délai de réponse à une proposition, en minutes. */
  transferResponseMinutes?: number;
  /** Emplois du temps (020) : arrivée « à l'heure » jusqu'à N minutes après le début ; « non arrivé » après la tolérance. */
  attendanceLateThresholdMinutes?: number;
  attendanceToleranceMinutes?: number;
  /** Emplois du temps (020) : nom de l'établissement, en tête des exports PDF et Word. */
  schoolName?: string;
}

export type ConfigurableRole = 'EMPLOYEE' | 'ADMIN';
export type RolePermissions = Record<ConfigurableRole, string[]>;

export interface AuditEntry {
  id: string;
  action: string;
  actor: Member | null;
  targetType: string | null;
  targetId: string | null;
  details: Record<string, unknown> | null;
  ip: string | null;
  createdAt: string;
}

export interface AuditFilters {
  actorId: string;
  action: string;
  from: string;
  to: string;
}

export const adminKeys = {
  all: ['admin'] as const,
  users: ['admin', 'users'] as const,
  employees: ['admin', 'employees'] as const,
  categories: ['admin', 'categories'] as const,
  guidelines: ['admin', 'guidelines'] as const,
  settings: ['admin', 'settings'] as const,
  rolePermissions: ['admin', 'role-permissions'] as const,
  audit: (filters: AuditFilters) => ['admin', 'audit', filters] as const,
};

/** Import de comptes depuis un fichier CSV : `dryRun` vrai vérifie sans rien créer. Rafraîchit les listes si tout est créé. */
export function useImportAccounts() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ csv, dryRun }: { csv: string; dryRun: boolean }) =>
      apiFetch<AccountsImportReport>('/api/admin/users/import', { method: 'POST', body: { csv, dryRun } }),
    onSuccess: (report) => {
      if (!report.created) return;
      void queryClient.invalidateQueries({ queryKey: adminKeys.users });
      void queryClient.invalidateQueries({ queryKey: ['coverage'] });
    },
  });
}

interface UsersPage {
  items: AdminUser[];
  nextCursor: string | null;
}

const USERS_PAGE_SIZE = 100;

/** L'API pagine par curseur (100 comptes au plus par appel) ; les écrans ont besoin de la liste entière. */
async function fetchAllUsers(): Promise<AdminUser[]> {
  const users: AdminUser[] = [];
  let cursor: string | null = null;
  do {
    const params = new URLSearchParams({ limit: String(USERS_PAGE_SIZE) });
    if (cursor) params.set('cursor', cursor);
    const page: UsersPage = await apiFetch<UsersPage>(`/api/admin/users?${params.toString()}`);
    users.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return users;
}

export function useAdminUsers() {
  return useQuery({
    queryKey: adminKeys.users,
    queryFn: fetchAllUsers,
  });
}

/** Liste des employés en lecture seule (admin et super administrateur, 011). */
export function useEmployees() {
  return useQuery({
    queryKey: adminKeys.employees,
    queryFn: () => apiFetch<EmployeeListItem[]>('/api/admin/employees'),
  });
}

export function useAdminCategories() {
  return useQuery({
    queryKey: adminKeys.categories,
    queryFn: () => apiFetch<AdminCategory[]>('/api/admin/categories'),
  });
}

export function useAdminGuidelines() {
  return useQuery({
    queryKey: adminKeys.guidelines,
    queryFn: () => apiFetch<AdminGuideline[]>('/api/admin/guidelines'),
  });
}

export function saveGuideline(id: string | null, input: Partial<GuidelineInput>): Promise<AdminGuideline> {
  return id
    ? apiFetch<AdminGuideline>(`/api/admin/guidelines/${id}`, { method: 'PATCH', body: input })
    : apiFetch<AdminGuideline>('/api/admin/guidelines', { method: 'POST', body: input });
}

export function deleteGuideline(id: string): Promise<void> {
  return apiFetch<void>(`/api/admin/guidelines/${id}`, { method: 'DELETE' });
}

export function useAdminSettings() {
  return useQuery({
    queryKey: adminKeys.settings,
    queryFn: () => apiFetch<AdminSettings>('/api/admin/settings'),
  });
}

export function useRolePermissions() {
  return useQuery({
    queryKey: adminKeys.rolePermissions,
    queryFn: () => apiFetch<RolePermissions>('/api/admin/role-permissions'),
  });
}

export function useAuditLog(filters: AuditFilters) {
  return useInfiniteQuery({
    queryKey: adminKeys.audit(filters),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
      if (pageParam) params.set('cursor', pageParam);
      const query = params.toString();
      return apiFetch<{ items: AuditEntry[]; nextCursor: string | null }>(
        `/api/admin/audit${query ? `?${query}` : ''}`,
      );
    },
    getNextPageParam: (last) => last.nextCursor,
  });
}
