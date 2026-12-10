import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { Link as RouterLink } from 'react-router';
import { ErrorState } from '../../components/ErrorState';
import { formatTime } from '../../components/format';
import { LoadingState } from '../../components/LoadingState';
import { STATUS_LABELS } from '../../components/StatusBadge';
import { font, fontSize } from '../../design/tokens';
import { t } from '../../i18n';
import { useCurrentUser } from '../auth/useCurrentUser';
import { PushInviteCard } from '../push/PushInviteCard';
import { useBroadcastRequestList } from '../requests/api';
import type { RequestSummary } from '../requests/types';
import { isTaken, StatusChip, takenLine } from './BroadcastRequestView';

/**
 * Non prises d'abord (celles qu'un membre peut encore prendre), puis les autres ; chaque groupe garde l'ordre du
 * serveur : du plus récent au plus ancien. Tri stable, sur les pages déjà chargées.
 */
export function sortVoiceRequests(items: readonly RequestSummary[]): RequestSummary[] {
  const open = (r: RequestSummary) => r.status === 'SENT' && r.assignee === null;
  return [...items.filter(open), ...items.filter((r) => !open(r))];
}

const linkSx = { minHeight: 44, justifySelf: 'start', borderRadius: '14px', textTransform: 'none', fontWeight: font.semibold } as const;

function RequestCard({ request, meId, listensToAll }: { request: RequestSummary; meId: string | undefined; listensToAll: boolean }) {
  const agent = request.assignee;
  const taken = agent !== null && isTaken(request);
  const mine = taken && agent.id === meId;
  const open = request.status === 'SENT' && agent === null;
  const sentByMe = request.requester.id === meId;
  const canOpen = mine || sentByMe;
  return (
    <Box
      component="article"
      sx={{ bgcolor: 'background.paper', color: 'text.primary', border: 1, borderColor: 'divider', borderRadius: '20px', p: 2.5, display: 'grid', gap: 1.5 }}
    >
      <Typography component="h2" sx={{ fontSize: '1.375rem', fontWeight: font.semibold, overflowWrap: 'anywhere' }}>
        {request.requester.displayName}
      </Typography>
      <Typography component="p" sx={{ fontSize: fontSize.md, color: 'text.secondary' }}>
        {t('{category} · {time}', { category: request.category.name, time: formatTime(request.createdAt) })}
      </Typography>
      {taken ? (
        <StatusChip tone="taken">
          {mine
            ? request.takenAt
              ? t('Vous l’avez prise en charge à {time}', { time: formatTime(request.takenAt) })
              : t('Vous l’avez prise en charge')
            : takenLine(agent.displayName, request.takenAt)}
        </StatusChip>
      ) : (
        <StatusChip tone="neutral">{open ? t('En attente') : STATUS_LABELS[request.status]}</StatusChip>
      )}
      {taken && request.status === 'CLOSED' && (
        <Typography component="p" sx={{ fontSize: fontSize.md, color: 'text.secondary' }}>
          {t('Discussion clôturée')}
        </Typography>
      )}
      {listensToAll && !canOpen && (
        <Button component={RouterLink} to={`/demandes/${request.id}`} variant={open ? 'contained' : 'outlined'} sx={linkSx}>
          {t('Écouter')}
        </Button>
      )}
      {open && !listensToAll && !canOpen && (
        <Button component={RouterLink} to={`/demandes/${request.id}`} variant="contained" sx={linkSx}>
          {t('Écouter et répondre')}
        </Button>
      )}
      {canOpen && (
        <Button component={RouterLink} to={`/demandes/${request.id}`} variant="outlined" sx={linkSx}>
          {t('Ouvrir')}
        </Button>
      )}
      {!open && !canOpen && !listensToAll && (
        <Typography component="p" sx={{ fontSize: fontSize.md, color: 'text.secondary' }}>
          {t('Aucune action de votre part.')}
        </Typography>
      )}
    </Box>
  );
}

/**
 * « Demandes vocales » (022, D7 écran 6) : les messages vocaux adressés aux catégories diffusées de l'utilisateur.
 * Une demande prise par un collègue n'est plus qu'un résumé (D5), sans vocal ni action, sauf pour le super administrateur
 * qui les écoute toutes (023, D8). La liste est relue à chaque
 * événement temps réel `request:updated` (SocketProvider invalide ['requests', 'list']).
 */
export function VoiceRequestsPage() {
  const me = useCurrentUser();
  const list = useBroadcastRequestList();
  const items = sortVoiceRequests(list.data?.pages.flatMap((page) => page.items) ?? []);
  return (
    <Box sx={{ maxWidth: 560, mx: 'auto', width: '100%', display: 'grid', gap: 2 }}>
      <Typography component="h1" sx={{ fontSize: '1.75rem', fontWeight: font.semibold, lineHeight: 1.2 }}>
        {t('Demandes vocales')}
      </Typography>
      <PushInviteCard />
      {list.isPending && <LoadingState label={t('Chargement des demandes')} />}
      {list.isError && <ErrorState message={t('Impossible de charger les demandes vocales.')} actionLabel={t('Réessayer')} onAction={() => void list.refetch()} />}
      {list.isSuccess && items.length === 0 && (
        <Typography component="p" sx={{ color: 'text.secondary' }}>
          {t('Aucune demande vocale pour le moment.')}
        </Typography>
      )}
      {items.map((request) => (
        <RequestCard key={request.id} request={request} meId={me.data?.id} listensToAll={me.data?.role === 'SUPER_ADMIN'} />
      ))}
      {list.hasNextPage && (
        <Button variant="outlined" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage} sx={{ minHeight: 44 }}>
          {t('Voir plus')}
        </Button>
      )}
    </Box>
  );
}
