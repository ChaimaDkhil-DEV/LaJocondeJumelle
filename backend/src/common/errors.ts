import { HttpException } from '@nestjs/common';

/**
 * Codes d'erreur métier — contracts/rest-api.md §Règles communes.
 * Chaque code a un statut HTTP et un message français lisible par l'utilisateur.
 */
export const ERROR_CATALOG = {
  VALIDATION_ERROR: { status: 400, message: 'Certaines informations sont manquantes ou invalides.' },
  UNAUTHENTICATED: { status: 401, message: 'Votre session a expiré. Veuillez vous reconnecter.' },
  INVALID_CREDENTIALS: { status: 401, message: 'Identifiant ou mot de passe incorrect.' },
  FORBIDDEN: { status: 403, message: 'Vous n’avez pas le droit d’effectuer cette action.' },
  PASSWORD_CHANGE_REQUIRED: {
    status: 403,
    message: 'Vous devez changer votre mot de passe avant de continuer.',
  },
  NOT_FOUND: { status: 404, message: 'Élément introuvable.' },
  CONFLICT: { status: 409, message: 'Cet élément existe déjà.' },
  INVALID_TRANSITION: {
    status: 409,
    message: 'Cette action n’est pas possible dans le statut actuel de la demande.',
  },
  STATE_CHANGED: {
    status: 409,
    message: 'La demande a été modifiée entre-temps. Elle a été rechargée.',
  },
  FILE_TOO_LARGE: { status: 413, message: 'Le fichier est trop volumineux.' },
  FILE_TYPE_NOT_ALLOWED: { status: 415, message: 'Ce type de fichier n’est pas accepté.' },
  RECIPIENT_NOT_ALLOWED: {
    status: 422,
    message: 'Ce destinataire ne peut pas recevoir les demandes de cette catégorie.',
  },
  ASSIGNEE_REQUIRED: { status: 422, message: 'Choisissez l’employé qui réalisera la demande.' },
  AUTO_ASSIGNEE_UNAVAILABLE: {
    status: 422,
    message: 'La personne désignée pour cette catégorie n’est plus disponible. Choisissez l’employé qui réalisera la demande.',
  },
  PHOTO_REQUIRED: {
    status: 422,
    message: 'Une photo de preuve est obligatoire pour terminer cette demande.',
  },
  REASON_REQUIRED: { status: 422, message: 'Un motif ou un commentaire est obligatoire.' },
  CONTENT_REQUIRED: { status: 422, message: 'Ajoutez un message vocal ou une description écrite.' },
  VOICE_TOO_LONG: {
    status: 422,
    message: 'Le message vocal dépasse la durée maximale autorisée.',
  },
  VOICE_TOO_SHORT: { status: 422, message: 'Le message vocal est trop court.' },
  // Conversions de vocaux saturées (ConversionLimiter) : refus temporaire, le client garde le vocal et réessaie.
  VOICE_BUSY: {
    status: 503,
    message: 'Beaucoup de messages vocaux arrivent en même temps. Réessayez dans quelques secondes.',
  },
  ALREADY_TAKEN: { status: 409, message: 'Cette garde a déjà été prise.' },
  NOT_AVAILABLE: {
    status: 409,
    message: 'Cet employé n’est pas disponible : il a déjà une garde en cours sur ce créneau ou est indisponible.',
  },
  PROOF_REQUIRED: { status: 422, message: 'La preuve de présence demandée est manquante (photo ou QR code de la classe).' },
  QR_INVALID: { status: 422, message: 'Ce QR code n’est pas valide ou a été révoqué. Demandez le QR code à jour.' },
  QR_CLASS_MISMATCH: { status: 422, message: 'Ce QR code correspond à une autre classe que celle de votre garde.' },
  INVALID_DURATION: { status: 422, message: 'Durée invalide.' },
  // Affectations des surveillants (004).
  UNKNOWN_ACTION: { status: 400, message: 'Cette action n’existe pas pour une affectation.' },
  SYSTEM_GROUP: {
    status: 409,
    message: 'Ce groupe est utilisé par le module des affectations : il ne peut être ni supprimé ni désactivé.',
  },
  NOT_PENDING: {
    status: 409,
    message: 'La demande a déjà été prise en charge : elle ne peut plus être modifiée ni retirée.',
  },
  INVALID_DATE: { status: 400, message: 'La date doit être aujourd’hui ou demain.' },
  INVALID_RANGE: { status: 400, message: 'Le créneau est invalide : la fin doit suivre le début et ne pas être déjà passée.' },
  ATTENDANCE_EXISTS: {
    status: 409,
    message: 'Une présence est déjà enregistrée pour cet enseignant, cette classe et ce jour.',
  },
  ATTENDANCE_NOT_PRESENT: {
    status: 409,
    message: 'Aucune arrivée n’est enregistrée aujourd’hui pour cet enseignant : un départ suppose une arrivée.',
  },
  DEPARTURE_EXISTS: { status: 409, message: 'Le départ de cet enseignant est déjà enregistré.' },
  DEPARTURE_ALREADY_CLOSED: { status: 409, message: 'Ce départ est déjà clos : l’enseignant est noté de retour.' },
  // Emplois du temps (020)
  TIMETABLE_CONFLICT: {
    status: 409,
    message: 'Cet horaire chevauche une autre séance du même enseignant ou de la même classe : changez l’horaire ou annulez l’autre séance.',
  },
  SESSION_LOCKED: {
    status: 409,
    message: 'Cette séance a commencé ou est annulée : elle ne peut plus être modifiée.',
  },
  CLASS_INACTIVE: { status: 400, message: 'Cette classe est introuvable ou désactivée.' },
  RATE_LIMITED: {
    status: 429,
    message: 'Trop de tentatives. Patientez une minute avant de réessayer.',
  },
  // CAPTCHA de la connexion (Cloudflare Turnstile).
  CAPTCHA_REQUIRED: { status: 403, message: 'La vérification anti-robot est obligatoire. Rechargez la page puis réessayez.' },
  CAPTCHA_INVALID: { status: 403, message: 'La vérification anti-robot a échoué. Réessayez.' },
  CAPTCHA_EXPIRED: { status: 403, message: 'La vérification anti-robot a expiré. Réessayez.' },
  CAPTCHA_UNAVAILABLE: {
    status: 503,
    message: 'La vérification anti-robot est momentanément indisponible. Réessayez dans quelques minutes.',
  },
  // Assistance IA (009).
  ASSIST_DISABLED: { status: 404, message: 'Les propositions automatiques ne sont pas disponibles.' },
  ASSIST_UNAVAILABLE: {
    status: 503,
    message: 'Les propositions ne sont pas disponibles pour le moment. Vous pouvez remplir la demande vous-même.',
  },
  ASSIST_RATE_LIMITED: {
    status: 429,
    message: 'Vous avez demandé beaucoup de propositions. Patientez quelques minutes avant de réessayer.',
  },
  TRANSCRIPTION_EMPTY: { status: 422, message: 'Aucune parole n’a été reconnue dans le message vocal.' },
  // Notifications push (014).
  PUSH_DISABLED: { status: 409, message: 'Les notifications push ne sont pas activées par l’établissement.' },
  PUSH_DEVICE_LIMIT: {
    status: 409,
    message: 'Vous avez déjà 10 appareils abonnés. Retirez-en un pour activer celui-ci.',
  },
  // Communication enseignant / parents (015).
  PARENT_COMM_NOT_EDITABLE: { status: 409, message: 'Cette communication ne peut plus être modifiée dans son statut actuel.' },
  PARENT_COMM_INCOMPLETE: { status: 422, message: 'Écrivez un message ou enregistrez un message vocal avant d’envoyer.' },
  PARENT_COMM_ALREADY_DECIDED: { status: 409, message: 'Cette communication a déjà été traitée ou a changé entre-temps. Elle a été rechargée.' },
  PARENT_COMM_SELF_DECISION:{ status: 403, message: 'Vous ne pouvez pas valider votre propre communication.' },
  PARENT_COMM_REVISION_CHANGED: {
    status: 409,
    message: 'La communication a changé depuis votre examen. Relisez la nouvelle version avant de décider.',
  },
  PARENT_COMM_RECIPIENT_INVALID: {
    status: 422,
    message:
      'Ce destinataire n’est plus possible : choisissez un élève de vos classes, ou un représentant lié à l’élève et ayant un compte parent actif.',
  },
  // Communications centrées sur l'administration (017).
  PARENT_COMM_CLOSED: {
    status: 409,
    message: 'Cette conversation est clôturée. L’administration peut la rouvrir ; vous pouvez aussi en commencer une nouvelle.',
  },
  PARENT_COMM_ARCHIVED: {
    status: 409,
    message: 'Cette conversation est une archive en lecture seule : commencez une nouvelle conversation.',
  },
  PARENT_COMM_SEND_FORBIDDEN: {
    status: 403,
    message: 'Vous n’avez pas le droit d’écrire aux parents. Demandez au super administrateur la permission d’envoyer ou de soumettre.',
  },
  PARENT_COMM_RESPONSIBLE_INVALID: { status: 422, message: 'Choisissez un membre actif de l’administration.' },
  PARENT_COMM_LINK_INVALID: {
    status: 422,
    message: 'La conversation liée doit être une conversation interne au sujet du même élève.',
  },
  PARENT_COMM_VOICE_INVALID: { status: 422, message: 'Ce message vocal est introuvable ou ne vous appartient pas.' },
  // Responsable administratif et transferts entre administrateurs (018).
  REQUEST_ALREADY_CLAIMED: { status: 409, message: 'Un collègue vient de prendre cette demande en charge.' },
  TRANSFER_NOT_POSSIBLE: {
    status: 409,
    message: 'Cette demande ne peut pas être transférée : personne ne l’a prise en charge ou elle est terminée.',
  },
  TRANSFER_PENDING_EXISTS: { status: 409, message: 'Une proposition de transfert est déjà en attente pour cette demande.' },
  TRANSFER_ALREADY_ANSWERED: { status: 409, message: 'Cette proposition a déjà reçu une réponse, a été annulée ou a expiré.' },
  TRANSFER_OWNER_CHANGED: {
    status: 409,
    message: 'La demande a changé de mains depuis la proposition : celle-ci a été annulée.',
  },
  TRANSFER_RECIPIENT_INVALID: {
    status: 422,
    message: 'Choisissez un autre administrateur, actif et admin de la catégorie de la demande.',
  },
  INTEGRATION_UNAUTHORIZED: { status: 401, message: 'Appel d’intégration non autorisé.' },
  CHANNEL_DISABLED: { status: 422, message: 'Ce canal de notification externe n’est pas activé.' },
  GUARDIAN_STUDENT_INVALID: { status: 422, message: 'Un des élèves choisis est introuvable ou désactivé.' },
  TEACHER_REQUIRED: { status: 422, message: 'Ce compte n’est pas un membre actif du groupe Enseignants.' },
  INTERNAL_ERROR: {
    status: 500,
    message: 'Une erreur inattendue est survenue. Réessayez plus tard.',
  },
} as const satisfies Record<string, { status: number; message: string }>;

export type ErrorCode = keyof typeof ERROR_CATALOG;

export class AppException extends HttpException {
  constructor(
    readonly code: ErrorCode,
    readonly details?: Record<string, unknown>,
    message?: string,
  ) {
    const entry = ERROR_CATALOG[code];
    super({ code, message: message ?? entry.message, details }, entry.status);
  }

  get userMessage(): string {
    return (this.getResponse() as { message: string }).message;
  }
}
