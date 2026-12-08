import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import type { SxProps, Theme } from '@mui/material/styles';
import { QrCode } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { t } from '../../i18n';
import { QrScannerDialog } from '../attendance/QrScannerDialog';
import { useCurrentUser } from '../auth/useCurrentUser';
import { presenceUrl, scansAsSupervisor } from '../home/scan';

/**
 * Icône de l'en-tête de l'accueil vocal (022, D4) : le scan du QR code de la classe, avec la même règle (`scansAsSupervisor`) que le
 * grand bouton de l'ancien accueil (caméra ouverte dès le clic, puis page de confirmation de présence).
 */
export function HeaderQrScan({ sx }: { sx?: SxProps<Theme> }) {
  const navigate = useNavigate();
  const asSupervisor = scansAsSupervisor(useCurrentUser().data);
  const [scanning, setScanning] = useState(false);
  return (
    <>
      <Tooltip title={t('Scanner un QR code')}>
        <IconButton aria-label={t('Scanner un QR code')} aria-haspopup="dialog" onClick={() => setScanning(true)} sx={sx}>
          <QrCode size={24} strokeWidth={1.75} aria-hidden="true" />
        </IconButton>
      </Tooltip>
      {scanning && (
        <QrScannerDialog
          onClose={() => setScanning(false)}
          onToken={(token) => {
            setScanning(false);
            navigate(presenceUrl(token, asSupervisor));
          }}
        />
      )}
    </>
  );
}
