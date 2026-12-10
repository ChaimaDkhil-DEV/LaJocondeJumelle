import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import type { Me, RequestStatus } from '../../api/types';
import { formatDateTime, formatTime } from '../../components/format';
import { STATUS_LABELS } from '../../components/StatusBadge';
import { font, fontSize, voiceHome } from '../../design/tokens';
import { t } from '../../i18n';
import { requestKeys } from '../requests/api';
import { RequestActions } from '../requests/RequestActions';
import type { RequestDetail } from '../requests/types';
import { useMessages, type ThreadMessage } from '../thread/api';
import { AttachmentList } from '../thread/AttachmentList';
import { MessageComposer } from '../thread/MessageComposer';
import { formatDuration } from '../voice/recorderFormat';
import { VoicePlayer } from '../voice/VoicePlayer';
import { ReplyAndTakeButton } from './ReplyAndTakeButton';

export type BroadcastScreen = 'REQUESTER' | 'MEMBER' | 'SUMMARY';

/**
 * Écran d'une demande diffusée (022, D7) : « Ma demande » pour son enseignante, « Nouvelle demande » pour le membre
 * qui peut la prendre (« TAKE »), le résumé pour les autres (SUMMARY). `null` : tout autre accès complet (le membre
 * qui l'a prise, le super administrateur qui écoute sans répondre, 023 D8) garde la fiche habituelle, fil et actions compris.
 */
export function broadcastScreen(detail: RequestDetail, me: Me): BroadcastScreen | null {
  if (!detail.broadcastView) return null;
  if (detail.requester.id === me.id) return 'REQUESTER';
  if (detail.broadcastView === 'SUMMARY') return 'SUMMARY';
  if (detail.allowedActions.includes('TAKE')) return 'MEMBER';
  return null;
}

/**
 * Statuts d'une demande diffusée « prise en charge » : « Acceptée » (la réponse la prend sans la clore, 023 D7),
 * « Clôturée » ensuite, et « En cours » pour les plus anciennes. Ailleurs (annulée, refusée, terminée, à corriger…), la demande porte son statut.
 */
const TAKEN: ReadonlySet<RequestStatus> = new Set(['ACCEPTED', 'IN_PROGRESS', 'CLOSED']);

/** Un preneur, et la demande est prise en charge : « Prise en charge » plutôt que son statut. */
export function isTaken(request: { status: RequestStatus; assignee: unknown }): boolean {
  return request.assignee !== null && TAKEN.has(request.status);
}

const cardSx = { bgcolor: 'background.paper', color: 'text.primary', border: 1, borderColor: 'divider', borderRadius: '20px', p: 2.5, display: 'grid', gap: 1.5 } as const;

function Card({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <Box component="section" aria-label={label} sx={cardSx}>
      {children}
    </Box>
  );
}

function Title({ children }: { children: string }) {
  return (
    <Typography component="h1" sx={{ fontSize: '1.75rem', fontWeight: font.semibold, lineHeight: 1.2 }}>
      {children}
    </Typography>
  );
}

function Muted({ children }: { children: ReactNode }) {
  return (
    <Typography component="p" sx={{ fontSize: fontSize.md, color: 'text.secondary' }}>
      {children}
    </Typography>
  );
}

/** Message vocal : durée en clair puis lecteur (la durée vient du serveur, les WebM n'en déclarent pas toujours). */
function VoiceCard({ fileId, durationSeconds }: { fileId: string; durationSeconds: number }) {
  return (
    <Box sx={{ display: 'grid', gap: 1 }}>
      <Typography component="p" sx={{ fontWeight: font.semibold }}>
        {t('Message vocal · {duration}', { duration: formatDuration(durationSeconds) })}
      </Typography>
      <VoicePlayer key={fileId} src={`/api/files/${fileId}`} durationSeconds={durationSeconds} />
    </Box>
  );
}

/** Pastille de l'état de la demande : vert une fois prise en charge, neutre sinon. */
export function StatusChip({ tone, children }: { tone: 'taken' | 'neutral'; children: string }) {
  return (
    <Typography
      component="p"
      sx={{
        fontSize: fontSize.lg,
        fontWeight: font.semibold,
        borderRadius: '16px',
        px: 2,
        py: 1.5,
        ...(tone === 'taken'
          ? { bgcolor: voiceHome.takenLight, color: voiceHome.taken }
          : { bgcolor: 'action.hover', color: 'text.primary' }),
      }}
    >
      {children}
    </Typography>
  );
}

function takenTime(detail: RequestDetail): string | null {
  return detail.timestamps.acceptedAt ?? detail.timestamps.assignedAt;
}

/** « Prise en charge par [nom] à [heure] » (maquette 6) ; sans heure connue, le nom seul. */
export function takenLine(name: string, at: string | null | undefined): string {
  return at ? t('Prise en charge par {name} à {time}', { name, time: formatTime(at) }) : t('Prise en charge par {name}', { name });
}

/** Heure seule le jour de la demande, date et heure ensuite : la discussion peut durer plusieurs jours (023, D7). */
function messageTime(createdAt: string, detail: RequestDetail): string {
  return new Date(createdAt).toDateString() === new Date(detail.createdAt).toDateString() ? formatTime(createdAt) : formatDateTime(createdAt);
}

/** Échanges après la prise en charge : vocaux et textes des deux côtés, du plus ancien au plus récent. */
function Replies({ detail, me }: { detail: RequestDetail; me: Me }) {
  const messages = useMessages(detail.id);
  if (messages.isError) {
    return (
      <Card>
        <Muted>{t('Impossible de charger la réponse.')}</Muted>
        <Button variant="outlined" onClick={() => void messages.refetch()} sx={{ minHeight: 44, justifySelf: 'start' }}>
          {t('Réessayer')}
        </Button>
      </Card>
    );
  }
  const replies: ThreadMessage[] = (messages.data?.pages.flatMap((page) => page.items) ?? [])
    .filter((m) => (m.kind === 'VOICE' || m.kind === 'TEXT') && m.author !== null)
    .reverse();
  return (
    <>
      {messages.hasNextPage && (
        <Button variant="outlined" onClick={() => void messages.fetchNextPage()} loading={messages.isFetchingNextPage} sx={{ minHeight: 44, justifySelf: 'center' }}>
          {t('Afficher les messages précédents')}
        </Button>
      )}
      {replies.map((m) => (
        <Card key={m.id}>
          <Muted>
            {m.author?.id === me.id
              ? t('Vous · {time}', { time: messageTime(m.createdAt, detail) })
              : t('Réponse de {name} · {time}', { name: m.author?.displayName ?? '', time: messageTime(m.createdAt, detail) })}
          </Muted>
          {m.voice && <VoiceCard fileId={m.voice.fileId} durationSeconds={m.voice.durationSeconds} />}
          {m.text && <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{m.text}</Typography>}
          <AttachmentList attachments={m.attachments} />
        </Card>
      ))}
    </>
  );
}

/** « Ma demande » (maquette 3) : attendre, écouter, annuler ; une fois prise en charge, continuer l'échange (023, D7). */
function RequesterScreen({ detail, me }: { detail: RequestDetail; me: Me }) {
  const navigate = useNavigate();
  const agent = detail.assignee;
  // Close après un échange (023, D7). Les demandes closes à l'instant même de la prise (022, R18) gardent leur texte.
  const ended = detail.status === 'CLOSED' && detail.timestamps.closedAt !== detail.timestamps.acceptedAt;
  return (
    <>
      <Title>{t('Ma demande')}</Title>
      {agent && isTaken(detail) ? (
        <Box
          component="section"
          aria-label={t('État de la demande')}
          sx={{ bgcolor: voiceHome.taken, color: voiceHome.surface, borderRadius: '20px', p: 2.5, display: 'grid', gap: 0.5 }}
        >
          <Typography component="p" sx={{ fontSize: '1.5rem', fontWeight: font.semibold }}>
            {ended ? t('Discussion clôturée') : t('Prise en charge')}
          </Typography>
          <Typography component="p" sx={{ fontSize: fontSize.lg }}>
            {ended
              ? takenLine(agent.displayName, takenTime(detail))
              : detail.assigneeUnavailable
                ? t('{name} n’est plus disponible. Clôturez cette discussion et envoyez un nouveau message.', { name: agent.displayName })
                : t('{name} s’occupe de votre demande.', { name: agent.displayName })}
          </Typography>
        </Box>
      ) : (
        <Card label={t('État de la demande')}>
          <Typography component="p" sx={{ fontSize: '1.5rem', fontWeight: font.semibold }}>
            {detail.status === 'SENT' ? t('En attente') : STATUS_LABELS[detail.status]}
          </Typography>
        </Card>
      )}
      {detail.voice && (
        <Card>
          <Muted>{t('Vous → {category} · {time}', { category: detail.category.name, time: formatTime(detail.createdAt) })}</Muted>
          <VoiceCard fileId={detail.voice.fileId} durationSeconds={detail.voice.durationSeconds} />
        </Card>
      )}
      {agent && <Replies detail={detail} me={me} />}
      {agent && detail.canWriteInThread && !detail.assigneeUnavailable && (
        <Card label={t('Répondre')}>
          <MessageComposer requestId={detail.id} requestTitle={detail.title} />
        </Card>
      )}
      {/* Toutes les actions que le serveur permet à l'enseignante (annuler, clôturer, corriger…) : jamais bloquée. */}
      {detail.allowedActions.length > 0 && <RequestActions request={detail} hideFrozen />}
      <Box sx={{ flex: 1 }} />
      <Button
        fullWidth
        variant="contained"
        onClick={() => navigate('/')}
        sx={{ minHeight: 56, borderRadius: '20px', fontSize: fontSize.lg, fontWeight: font.semibold, textTransform: 'none' }}
      >
        {t('Retour à l’accueil')}
      </Button>
    </>
  );
}

/** « Nouvelle demande » (maquette 5) : le membre écoute, puis répond en vocal, ce qui prend la demande en charge. */
function MemberScreen({ detail, unavailable, onUnavailable }: { detail: RequestDetail; unavailable: boolean; onUnavailable: (notice: string) => void }) {
  return (
    <>
      <Title>{t('Nouvelle demande')}</Title>
      <Card>
        <Typography component="p" sx={{ fontSize: '1.375rem', fontWeight: font.semibold, overflowWrap: 'anywhere' }}>
          {detail.requester.displayName}
        </Typography>
        <Muted>{t('{category} · {time}', { category: detail.category.name, time: formatTime(detail.createdAt) })}</Muted>
        {detail.voice && <VoiceCard fileId={detail.voice.fileId} durationSeconds={detail.voice.durationSeconds} />}
        {detail.description && <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{detail.description}</Typography>}
      </Card>
      <Box sx={{ flex: 1 }} />
      {!unavailable && (
        <Box sx={{ display: 'grid', gap: 1.5 }}>
          <Typography component="p" sx={{ textAlign: 'center', fontSize: fontSize.md }}>
            {t('En répondant, vous prenez cette demande en charge.')}
          </Typography>
          <ReplyAndTakeButton requestId={detail.id} onUnavailable={onUnavailable} />
        </Box>
      )}
    </>
  );
}

/** Résumé (maquette 6) : qui l'a prise et à quelle heure ; ni vocal, ni fil, rien à faire. */
function SummaryScreen({ detail }: { detail: RequestDetail }) {
  const agent = detail.assignee;
  const at = takenTime(detail);
  return (
    <>
      <Title>{t('Demandes')}</Title>
      <Card>
        <Typography component="p" sx={{ fontSize: '1.375rem', fontWeight: font.semibold, overflowWrap: 'anywhere' }}>
          {detail.requester.displayName}
        </Typography>
        <Muted>{t('{category} · {time}', { category: detail.category.name, time: formatTime(detail.createdAt) })}</Muted>
        {agent && isTaken(detail) ? (
          <StatusChip tone="taken">
            {takenLine(agent.displayName, at)}
          </StatusChip>
        ) : (
          <StatusChip tone="neutral">{detail.status === 'SENT' ? t('En attente') : STATUS_LABELS[detail.status]}</StatusChip>
        )}
        <Muted>{t('Aucune action de votre part.')}</Muted>
      </Card>
    </>
  );
}

/**
 * Détail d'une demande diffusée (022) : l'écran dépend de qui regarde (voir `broadcastScreen`). L'avis « déjà prise »
 * est tenu ici : la relecture de la demande change d'écran et ferait disparaître le message avec la vue du membre.
 */
export function BroadcastRequestView({ detail, me }: { detail: RequestDetail; me: Me }) {
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState<string | null>(null);
  const screen = broadcastScreen(detail, me);

  const onUnavailable = useCallback(
    (message: string) => {
      setNotice(message);
      void queryClient.invalidateQueries({ queryKey: requestKeys.detail(detail.id) });
    },
    [detail.id, queryClient],
  );

  return (
    <Box sx={{ maxWidth: 560, mx: 'auto', width: '100%', minHeight: 'calc(100dvh - 160px)', display: 'flex', flexDirection: 'column', gap: 2 }}>
      {notice && (
        <Alert severity="info" role="status">
          {notice}
        </Alert>
      )}
      {screen === 'REQUESTER' && <RequesterScreen detail={detail} me={me} />}
      {screen === 'MEMBER' && <MemberScreen detail={detail} unavailable={notice !== null} onUnavailable={onUnavailable} />}
      {screen === 'SUMMARY' && <SummaryScreen detail={detail} />}
    </Box>
  );
}
