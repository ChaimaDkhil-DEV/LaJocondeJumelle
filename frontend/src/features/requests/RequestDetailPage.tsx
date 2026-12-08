import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { AlignLeft, ArrowLeftRight, Camera, Eye, Hand, Info, Lock, Mic } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';
import { ApiError } from '../../api/client';
import { Countdown } from '../../components/Countdown';
import { ErrorState } from '../../components/ErrorState';
import { formatDateTime } from '../../components/format';
import { LoadingState } from '../../components/LoadingState';
import { PageHeader } from '../../components/PageHeader';
import { PriorityBadge } from '../../components/PriorityBadge';
import { SectionCard } from '../../components/SectionCard';
import { StatusBadge } from '../../components/StatusBadge';
import { Person } from '../../components/UserAvatar';
import { icon } from '../../design/tokens';
import { t } from '../../i18n';
import { ClaimDialog } from '../admin-workspace/ClaimDialog';
import { PendingTransfer } from '../admin-workspace/PendingTransfer';
import { TransferDialog } from '../admin-workspace/TransferDialog';
import type { TransferType } from '../admin-workspace/types';
import { useCurrentUser } from '../auth/useCurrentUser';
import { ThreadPanel } from '../thread/ThreadPanel';
import { VoicePlayer } from '../voice/VoicePlayer';
import { useRequest } from './api';
import { HistoryTimeline } from './HistoryTimeline';
import { isReadOnlyStatus, readOnlyNotice } from './readOnly';
import { RequestActions } from './RequestActions';
import { useMarkReadFromPush } from '../push/useMarkReadFromPush';
import { BroadcastRequestView, broadcastScreen } from '../voice-home/BroadcastRequestView';

const BACK = { to: '/demandes', label: t('Retour aux demandes') };

function InfoRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Box sx={{ display: 'grid', gap: 0.5 }}>
      <Typography component="dt" variant="caption" color="text.secondary">
        {label}
      </Typography>
      <Typography component="dd" variant="body2" sx={{ m: 0, overflowWrap: 'anywhere' }}>
        {children}
      </Typography>
    </Box>
  );
}

export function RequestDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const request = useRequest(id);
  const me = useCurrentUser();
  // Prise en charge (018) : confirmation avant de devenir responsable de la demande.
  const [claiming, setClaiming] = useState(false);
  // Transfert (018) : délégation par celui qui a la demande à sa charge, demande de reprise par un collègue.
  const [proposing, setProposing] = useState<TransferType | null>(null);
  // Ouverte depuis un push (014) : notification marquée lue après le chargement réussi.
  useMarkReadFromPush(request.isSuccess);

  if (request.isPending) return <LoadingState label={t('Chargement de la demande')} variant="detail" />;
  if (request.error) {
    const notFound = request.error instanceof ApiError && request.error.status === 404;
    return (
      <>
        <PageHeader title={t('Demande')} back={BACK} />
        <ErrorState
          message={notFound ? t('Cette demande est introuvable ou vous n’y avez pas accès.') : t('Impossible de charger la demande.')}
          actionLabel={notFound ? t('Retour aux demandes') : t('Réessayer')}
          onAction={() => (notFound ? navigate('/demandes') : void request.refetch())}
        />
      </>
    );
  }

  const r = request.data;
  // Un brouillon se reprend dans son formulaire (spec 007).
  if (r.status === 'DRAFT') return <Navigate to={`/demandes/${id}/brouillon`} replace />;
  // Demande diffusée (022) : écrans propres à l'enseignante, au membre qui peut la prendre et aux autres membres ;
  // tout autre accès complet garde la fiche ci-dessous. Les autres demandes n'en sont pas touchées.
  if (r.broadcastView) {
    if (me.isPending) return <LoadingState label={t('Chargement de la demande')} variant="detail" />;
    if (me.data && broadcastScreen(r, me.data)) return <BroadcastRequestView detail={r} me={me.data} />;
  }
  const readOnly = isReadOnlyStatus(r.status);
  // Demande prise par un collègue (018) : l'administrateur la consulte sans pouvoir agir.
  const ownedByColleague = me.data?.role === 'ADMIN' && r.adminOwner != null && r.adminOwner.id !== me.data.id && r.allowedActions.length === 0;

  return (
    <>
      <PageHeader back={BACK} eyebrow={r.category.name} title={r.title}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
          <StatusBadge status={r.status} />
          <PriorityBadge priority={r.priority} />
          {!readOnly && <Countdown stage={r.currentStage} dueAt={r.currentDueAt} warnAt={r.warnAt} overdueStage={r.overdueStage} />}
        </Box>
      </PageHeader>

      {readOnly && (
        <Alert severity="info" variant="outlined" icon={<Lock size={icon.md} aria-hidden="true" />} sx={{ mb: 2 }}>
          {readOnlyNotice(r.status)}
        </Alert>
      )}
      {ownedByColleague && r.adminOwner && (
        <Alert severity="info" variant="outlined" icon={<Eye size={icon.md} aria-hidden="true" />} sx={{ mb: 2 }}>
          {t('{name} a pris cette demande en charge : vous la consultez en lecture seule.', { name: r.adminOwner.displayName })}
        </Alert>
      )}
      {r.ownership?.canClaim && (
        <Box sx={{ mb: 2 }}>
          <Button variant="outlined" startIcon={<Hand size={icon.sm} aria-hidden="true" />} onClick={() => setClaiming(true)} sx={{ minHeight: 44 }}>
            {t('Prendre en charge')}
          </Button>
          <ClaimDialog
            request={claiming ? { id: r.id, title: r.title, version: r.version } : null}
            onClose={() => setClaiming(false)}
            onClaimed={() => setClaiming(false)}
          />
        </Box>
      )}
      {r.ownership?.pendingTransferId && <PendingTransfer transferId={r.ownership.pendingTransferId} />}
      {(r.ownership?.canDelegate || r.ownership?.canAskTakeover) && (
        <Box sx={{ mb: 2 }}>
          <Button
            variant="outlined"
            startIcon={<ArrowLeftRight size={icon.sm} aria-hidden="true" />}
            onClick={() => setProposing(r.ownership?.canDelegate ? 'DELEGATION_REQUEST' : 'TAKEOVER_REQUEST')}
            sx={{ minHeight: 44 }}
          >
            {r.ownership.canDelegate ? t('Proposer une délégation') : t('Demander la reprise')}
          </Button>
          <TransferDialog
            open={proposing !== null}
            type={proposing ?? (r.ownership.canDelegate ? 'DELEGATION_REQUEST' : 'TAKEOVER_REQUEST')}
            request={{ id: r.id, title: r.title }}
            onClose={() => setProposing(null)}
          />
        </Box>
      )}
      <Box sx={{ mb: 3 }}>
        <RequestActions request={r} />
      </Box>
      {r.autoCloseAt && r.status === 'DONE' && (
        <Alert severity="info" sx={{ mb: 3 }}>
          {t('Cette demande sera clôturée automatiquement le {date}, sauf si elle est renvoyée à corriger d’ici là.', {
            date: formatDateTime(r.autoCloseAt),
          })}
        </Alert>
      )}

      <Box
        sx={{
          display: 'grid',
          gap: 3,
          alignItems: 'start',
          gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: 'minmax(0, 1fr) 320px' },
          gridTemplateAreas: { xs: '"info" "main" "history"', lg: '"main info" "main history"' },
          gridTemplateRows: { lg: 'auto 1fr' },
        }}
      >
        <Box sx={{ gridArea: 'main', display: 'grid', gap: 3, minWidth: 0 }}>
          {r.rejectionReason && (
            <Alert severity="warning">
              <strong>{t('Motif du refus :')}</strong> {r.rejectionReason}
            </Alert>
          )}

          {r.voice && (
            <SectionCard title={t('Message vocal')} icon={Mic} titleId="titre-vocal">
              <VoicePlayer key={r.voice.fileId} src={`/api/files/${r.voice.fileId}`} durationSeconds={r.voice.durationSeconds} />
            </SectionCard>
          )}

          {r.description && (
            <SectionCard title={t('Description')} icon={AlignLeft} titleId="titre-description">
              <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{r.description}</Typography>
            </SectionCard>
          )}

          {r.proofPhotos.length > 0 && (
            <SectionCard title={t('Photos de preuve')} icon={Camera} titleId="titre-preuves">
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
                {r.proofPhotos.map((photo, index) => (
                  <Box
                    key={photo.fileId}
                    component="a"
                    href={`/api/files/${photo.fileId}`}
                    target="_blank"
                    rel="noopener"
                    aria-label={t('Ouvrir la photo de preuve {n} en grand', { n: index + 1 })}
                    sx={{ display: 'block', borderRadius: 1, overflow: 'hidden', border: 1, borderColor: 'divider' }}
                  >
                    <Box
                      component="img"
                      src={`/api/files/${photo.fileId}`}
                      alt={t('Photo de preuve {n}', { n: index + 1 })}
                      sx={{ width: 140, height: 140, objectFit: 'cover', display: 'block' }}
                    />
                  </Box>
                ))}
              </Box>
            </SectionCard>
          )}

          <ThreadPanel requestId={r.id} requestTitle={r.title} canWrite={r.canWriteInThread} readOnly={readOnly} />
        </Box>

        <Box sx={{ gridArea: 'info', minWidth: 0 }}>
          <SectionCard title={t('Informations')} icon={Info}>
            <Box component="dl" sx={{ m: 0, display: 'grid', gap: 2 }}>
              <InfoRow label={t('Demandeur')}>
                <Person name={r.requester.displayName} id={r.requester.id} />
              </InfoRow>
              <InfoRow label={t('Réalisée par')}>
                {r.assignee ? (
                  <Person name={r.assignee.displayName} id={r.assignee.id} />
                ) : (
                  <Box component="span" sx={{ color: 'text.secondary' }}>
                    {t('En attente d’affectation')}
                  </Box>
                )}
              </InfoRow>
              {(r.adminOwner != null || r.ownership?.canClaim) && (
                <InfoRow label={t('Prise en charge par')}>
                  {r.adminOwner ? (
                    <Person name={r.adminOwner.displayName} id={r.adminOwner.id} />
                  ) : (
                    <Box component="span" sx={{ color: 'text.secondary' }}>
                      {t('Personne pour le moment')}
                    </Box>
                  )}
                </InfoRow>
              )}
              <InfoRow label={t('Créée le')}>
                <time dateTime={r.createdAt}>{formatDateTime(r.createdAt)}</time>
              </InfoRow>
            </Box>
          </SectionCard>
        </Box>

        <Box sx={{ gridArea: 'history', minWidth: 0 }}>
          <HistoryTimeline requestId={r.id} />
        </Box>
      </Box>
    </>
  );
}
