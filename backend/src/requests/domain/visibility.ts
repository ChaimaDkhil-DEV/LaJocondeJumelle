import type { Prisma, RoutingMode } from '@prisma/client';
import type { PolicyUser } from '../../common/authorization';

/**
 * Équivalent SQL (filtre Prisma) de canReadRequest, pour les listes, la recherche et les compteurs :
 * - brouillons : auteur uniquement ;
 * - autres statuts : demandeur, employé affecté actuel, admins de la catégorie ;
 * - demandes diffusées (022) : aussi les membres de la catégorie ;
 * - super administrateur : toutes les demandes hors brouillons des autres.
 * Un compte désactivé ne voit rien. Les couvertures de classe (kind = COVERAGE) sont exclues :
 * elles ont leurs propres écrans et leur propre politique (coverage/).
 */
export function visibleRequestsWhere(user: Pick<PolicyUser, 'id' | 'role' | 'active'>): Prisma.RequestWhereInput {
  if (!user.active) return { id: { in: [] } };

  const notOthersDrafts: Prisma.RequestWhereInput = {
    OR: [{ status: { not: 'DRAFT' } }, { requesterId: user.id }],
  };

  if (user.role === 'SUPER_ADMIN') return { AND: [{ kind: 'WORK' }, notOthersDrafts] };

  return {
    AND: [
      { kind: 'WORK' },
      notOthersDrafts,
      {
        OR: [
          { requesterId: user.id },
          { assigneeId: user.id },
          // Diffusion (022, D5), pour tout rôle : membres de la catégorie, sauf sur leurs propres demandes.
          // Diffusée = instantané des règles (chemin JSON), comme canReadRequest ; le détail distingue
          // ensuite vue complète et résumé.
          {
            rulesSnapshot: { path: ['broadcast'], equals: true },
            category: { recipients: { some: { userId: user.id } } },
            requesterId: { not: user.id },
          },
          // Administration seulement : une ligne restée sur un compte rétrogradé ne donne aucun accès.
          // Consultation des demandes directes et entre enseignants en lecture seule. Admin de la catégorie :
          // jamais pour une catégorie diffusée (D5 : un admin non membre ne voit rien). Le mode de la
          // catégorie sert ici de filtre : une négation sur le chemin JSON risquerait d'écarter aussi les
          // anciennes demandes, dont l'instantané n'a pas la clé (comparaison à NULL en SQL).
          ...(user.role === 'ADMIN'
            ? [
                { category: { managers: { some: { userId: user.id } }, routingMode: { not: 'BROADCAST' as RoutingMode } } },
                { category: { routingMode: { in: ['DIRECT', 'PEER'] as RoutingMode[] } } },
              ]
            : []),
        ],
      },
    ],
  };
}
