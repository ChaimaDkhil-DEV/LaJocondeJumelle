import { Prisma, type RoutingMode } from '@prisma/client';
import type { PolicyUser } from '../../common/authorization';

/** Demande diffusée (022) : décidé par l'instantané des règles, comme isBroadcast (access-policy). */
export const BROADCAST: Prisma.RequestWhereInput = { rulesSnapshot: { path: ['broadcast'], equals: true } };

/**
 * Demande non diffusée, sûre face à NULL : les anciennes demandes n'ont pas la clé `broadcast`, et le chemin JSON
 * absent vaut NULL en SQL — `NOT (NULL = true)` les écarterait toutes. La clé absente compte donc explicitement.
 */
export const NOT_BROADCAST: Prisma.RequestWhereInput = {
  OR: [{ rulesSnapshot: { path: ['broadcast'], equals: Prisma.AnyNull } }, { NOT: BROADCAST }],
};

/**
 * Message adressé à toute la catégorie (clé `audience` absente : chemin JSON NULL) ou qui vise ce compte (023, D3).
 * Même règle que isBroadcastMember.
 */
const addressedTo = (userId: string): Prisma.RequestWhereInput => ({
  OR: [{ rulesSnapshot: { path: ['audience'], equals: Prisma.AnyNull } }, { rulesSnapshot: { path: ['audience'], array_contains: [userId] } }],
});

/** Modes où l'administration consulte sans agir (isObserver : tout sauf VIA_ADMIN). */
const OBSERVED_MODES: RoutingMode[] = ['DIRECT', 'PEER', 'BROADCAST'];

/**
 * Équivalent SQL (filtre Prisma) de canReadRequest, pour les listes, la recherche et les compteurs :
 * - brouillons : auteur uniquement ;
 * - autres statuts : demandeur, employé affecté actuel, admins de la catégorie ;
 * - demandes diffusées (022) : aussi les membres de la catégorie, ou les seuls comptes visés (023) ;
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
            AND: [BROADCAST, addressedTo(user.id)],
            category: { recipients: { some: { userId: user.id } } },
            requesterId: { not: user.id },
          },
          // Administration seulement : une ligne restée sur un compte rétrogradé ne donne aucun accès.
          // Admins de la catégorie, et consultation en lecture seule hors « via l'administration » — exactement
          // isObserver : catégorie DIRECT, PEER ou BROADCAST (une ancienne demande directe reste consultable si sa
          // catégorie passe en diffusion, FR-009). Jamais une demande diffusée (D5 : un admin non membre n'en voit
          // rien) : l'instantané décide, pas le mode actuel de la catégorie, qui peut avoir changé depuis l'envoi.
          ...(user.role === 'ADMIN'
            ? [
                { AND: [NOT_BROADCAST, { category: { managers: { some: { userId: user.id } } } }] },
                { AND: [NOT_BROADCAST, { category: { routingMode: { in: OBSERVED_MODES } } }] },
              ]
            : []),
        ],
      },
    ],
  };
}
