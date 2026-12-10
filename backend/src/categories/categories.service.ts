import { Injectable } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/auth.types';
import { AppException } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { hasGroupsPage, voiceHomeButtonsOf } from '../common/voice-home';
import { isCoverageAdmin } from '../coverage/domain/coverage-policy';
import { canCreateInCategory } from '../requests/domain/access-policy';
import { RequestPolicyLoader, toPolicyCategory } from '../requests/request-policy.loader';
import type { CategoryOption, HomeButtonOption, HomeDirectory, RecipientOption } from './categories.controller';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class CategoriesService {
  constructor(
    private readonly policies: RequestPolicyLoader,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Catégories actives proposées dans « Nouvelle demande ». Travail : création possible
   * (canCreateInCategory). Garde : capacité de création du module Gardes (isCoverageAdmin, celle de
   * POST /api/coverage), indépendante de REQUEST_CREATE et des rôles créateurs ; le formulaire n'y crée
   * rien, il renvoie vers « Nouvelle affectation ». Catégorie diffusée (022) : jamais proposée, elle ne reçoit que
   * des demandes vocales sans destinataire, créées depuis l'accueil vocal (GET /categories/home-buttons).
   */
  async creatableCategories(user: AuthenticatedUser): Promise<CategoryOption[]> {
    const categories = await this.policies.categories({ active: true, routingMode: { not: 'BROADCAST' } });
    return categories
      .filter((category) =>
        category.kind === 'COVERAGE' ? isCoverageAdmin(user) : canCreateInCategory(user, toPolicyCategory(category)),
      )
      .map((c) => ({ id: c.id, name: c.name, circuit: c.circuit, routingMode: c.routingMode, photoRequired: c.photoRequired, kind: c.kind }));
  }

  async recipients(user: AuthenticatedUser, categoryId: string): Promise<RecipientOption[]> {
    const category = UUID.test(categoryId) ? await this.policies.category(categoryId) : null;
    if (!category || category.kind !== 'WORK' || !canCreateInCategory(user, toPolicyCategory(category))) {
      throw new AppException('NOT_FOUND');
    }
    // Entre enseignants : on n'écrit pas à soi-même (règle portée par le chargeur).
    return this.policies.recipients(category, user.id);
  }

  /**
   * Les boutons de l'accueil vocal de l'appelant (022, D3 ; R20 : seulement ceux de son public, dans l'ordre
   * d'affichage, liste vide sans accueil vocal). Un bouton est disponible si sa catégorie existe, est active,
   * diffusée, si l'appelant peut y créer une demande (canCreateInCategory : rôle créateur, droit de création) et si
   * elle compte au moins un membre actif autre que lui : qui est seul membre ne peut pas s'écrire à lui-même.
   */
  async homeButtons(user: AuthenticatedUser): Promise<HomeButtonOption[]> {
    const audience = await voiceHomeButtonsOf(this.prisma, user);
    if (audience.length === 0) return [];
    const rows = await this.policies.categories({ homeButton: { in: audience } });
    return Promise.all(
      audience.map(async (button): Promise<HomeButtonOption> => {
        const row = rows.find((r) => r.homeButton === button);
        if (!row) return { button, categoryId: null, available: false };
        const eligible = row.kind === 'WORK' && row.routingMode === 'BROADCAST' && canCreateInCategory(user, toPolicyCategory(row));
        // Super administrateur (023, D5) : il ouvre la page d'une catégorie encore vide pour préparer ses groupes.
        const preparesGroups = user.role === 'SUPER_ADMIN' && hasGroupsPage(button);
        const available = eligible && (preparesGroups || (await this.policies.broadcastMemberIds(row.id, user.id)).length > 0);
        return { button, categoryId: row.id, available };
      }),
    );
  }

  async homeDirectory(user: AuthenticatedUser, param: string): Promise<HomeDirectory> {
    const button = (await voiceHomeButtonsOf(this.prisma, user)).find((b) => b === param) ?? null;
    if (!hasGroupsPage(button)) throw new AppException('NOT_FOUND');
    const [category] = await this.policies.categories({ homeButton: button, active: true, kind: 'WORK', routingMode: 'BROADCAST' });
    if (!category || !canCreateInCategory(user, toPolicyCategory(category))) throw new AppException('NOT_FOUND');
    const [profiles, groups] = await Promise.all([
      this.prisma.user.findMany({
        where: { id: { in: await this.policies.broadcastMemberIds(category.id, user.id) } },
        select: { id: true, displayName: true, jobTitle: true },
        orderBy: [{ displayName: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.employeeGroup.findMany({
        where: { homeButton: button, active: true },
        select: { id: true, name: true, members: { select: { userId: true } } },
        orderBy: [{ createdAt: 'asc' }, { name: 'asc' }],
      }),
    ]);
    // Être dans un groupe ne fait entrer personne dans la catégorie : seuls ses destinataires comptent.
    const listed = new Set(profiles.map((p) => p.id));
    return {
      categoryId: category.id,
      groups: groups.map((g) => ({ id: g.id, name: g.name, memberIds: g.members.map((m) => m.userId).filter((id) => listed.has(id)) })),
      profiles: profiles.map((p) => ({ ...p, jobTitle: p.jobTitle?.trim() || null })),
    };
  }
}
