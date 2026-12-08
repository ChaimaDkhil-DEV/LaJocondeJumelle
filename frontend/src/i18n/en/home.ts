/** Teacher home page (016): quick actions and request tracking. */
export const home: Record<string, string> = {
  'Vos actions rapides et le suivi de vos demandes.': 'Your quick actions and the follow-up of your requests.',
  'Scanner un QR code': 'Scan a QR code',
  'La caméra s’ouvre : visez le QR code affiché dans la classe.': 'The camera opens: point it at the QR code displayed in the classroom.',
  'La caméra s’ouvre : visez le QR code de la classe pour la déclarer vide, ou confirmer votre présence en garde.':
    'The camera opens: point it at the class QR code to report the class empty, or confirm your presence on guard duty.',
  'Demande normale': 'Normal request',
  'Demande urgente': 'Urgent request',
  'Suivi de mes demandes': 'Tracking my requests',
  'Impossible de charger le nombre de vos demandes.': 'Unable to load the number of your requests.',
  'nombre en cours de chargement': 'number loading',
  'nombre indisponible': 'number unavailable',
  'En attente': 'Pending',
  'Demandes envoyées qui attendent une validation ou sont en cours de traitement.': 'Sent requests awaiting validation or being processed.',
  'Aucune demande en attente pour le moment.': 'No pending requests for now.',
  'Validées / traitées': 'Validated / handled',
  'Demandes réalisées par la personne chargée.': 'Requests completed by the person in charge.',
  'Aucune demande validée ou traitée pour le moment.': 'No validated or handled requests for now.',
  'Archives': 'Archives',
  'Historique des demandes clôturées, refusées ou annulées.': 'History of closed, refused or cancelled requests.',
  'Aucune demande archivée pour le moment.': 'No archived requests for now.',
  'Retour à l’accueil': 'Back to home',
  'Priorité :': 'Priority:',
  // Teacher voice home (022).
  'Bonjour': 'Hello',
  'De qui avez-vous besoin ?': 'Who do you need?',
  'Touchez un bouton pour envoyer un message vocal': 'Tap a button to send a voice message',
  'Pas encore disponible': 'Not available yet',
  'Impossible de charger vos boutons.': 'Unable to load your buttons.',
  // Voice recording screen (022).
  'Message vocal pour': 'Voice message for',
  'Message vocal — {category}': 'Voice message — {category}',
  'Enregistrement… {elapsed}': 'Recording… {elapsed}',
  'Envoyer': 'Send',
  'Envoi en cours…': 'Sending…',
  'Enregistrement interrompu (durée {duration}). Envoyez-le tel quel ou refaites-le avec « Réessayer ».':
    'Recording interrupted (length {duration}). Send it as it is or redo it with “Try again”.',
  'Autorisez le micro pour commencer l’enregistrement.': 'Allow the microphone to start recording.',
  'Le micro est bloqué': 'The microphone is blocked',
  'Pour envoyer un message vocal, autorisez le micro pour ce site :': 'To send a voice message, allow the microphone for this site:',
  'iPhone (Safari) : touchez « aA » dans la barre d’adresse, puis « Réglages du site web », « Micro » et « Autoriser ».':
    'iPhone (Safari): tap “aA” in the address bar, then “Website Settings”, “Microphone” and “Allow”.',
  'Android (Chrome) : touchez l’icône à gauche de l’adresse, puis « Autorisations », « Micro » et « Autoriser ».':
    'Android (Chrome): tap the icon to the left of the address, then “Permissions”, “Microphone” and “Allow”.',
  'Revenez ensuite ici et touchez « Réessayer ».': 'Then come back here and tap “Try again”.',
  'Votre navigateur ne permet pas d’enregistrer un message vocal. Essayez avec Chrome (Android) ou Safari (iPhone).':
    'Your browser cannot record a voice message. Try Chrome (Android) or Safari (iPhone).',
  'Impossible d’accéder au micro. Vérifiez qu’il est branché et disponible, puis touchez « Réessayer ».':
    'Unable to access the microphone. Check that it is plugged in and available, then tap “Try again”.',
  'Personne n’est disponible dans cette catégorie pour le moment. Votre message n’a pas été envoyé.':
    'Nobody is available in this category right now. Your message was not sent.',
  'Le message vocal a été refusé (trop long ou illisible). Il n’a pas été envoyé.':
    'The voice message was refused (too long or unreadable). It was not sent.',
  'Votre message n’a pas pu être envoyé pour le moment. Il est conservé dans la boîte d’envoi de l’accueil : vous pourrez le renvoyer plus tard.':
    'Your message could not be sent for now. It is kept in the outbox on the home page: you can send it again later.',
  'Votre message n’a pas pu être envoyé pour le moment. Réessayez.': 'Your message could not be sent for now. Try again.',
  // Broadcast request screens (022): "Ma demande", "Nouvelle demande", summary, voice reply.
  'Ma demande': 'My request',
  'Nouvelle demande': 'New request',
  'Demandes': 'Requests',
  'État de la demande': 'Request status',
  'Prise en charge': 'Taken over',
  '{name} s’occupe de votre demande.': '{name} is taking care of your request.',
  'Message vocal · {duration}': 'Voice message · {duration}',
  'Vous → {category} · {time}': 'You → {category} · {time}',
  'Réponse de {name} · {time}': 'Reply from {name} · {time}',
  '{category} · {time}': '{category} · {time}',
  'Impossible de charger la réponse.': 'Unable to load the reply.',
  'En répondant, vous prenez cette demande en charge.': 'By replying, you take this request over.',
  'Répondre en vocal': 'Reply by voice',
  'Prise en charge par {name} à {time}': 'Taken over by {name} at {time}',
  'Prise en charge par {name}': 'Taken over by {name}',
  'Aucune action de votre part.': 'Nothing for you to do.',
  'Déjà prise en charge par {name} à {time}': 'Already taken over by {name} at {time}',
  'Déjà prise en charge par {name}': 'Already taken over by {name}',
  'Déjà prise en charge par un collègue.': 'Already taken over by a colleague.',
  'Cette demande n’est plus disponible.': 'This request is no longer available.',
  'Votre réponse a été refusée (trop longue ou illisible). Enregistrez-la de nouveau.':
    'Your reply was refused (too long or unreadable). Record it again.',
  'Votre réponse n’a pas pu être envoyée. Touchez « Réessayer » : le message est conservé.':
    'Your reply could not be sent. Tap “Try again”: the message is kept.',
  // "Demandes vocales" list and push invitation (022, Task 11).
  'Impossible de charger les demandes vocales.': 'Unable to load voice requests.',
  'Aucune demande vocale pour le moment.': 'No voice requests for now.',
  'Écouter et répondre': 'Listen and reply',
  'Voir plus': 'Show more',
  'Vous l’avez prise en charge à {time}': 'You took it over at {time}',
  'Vous l’avez prise en charge': 'You took it over',
  'Recevoir les demandes sur ce téléphone': 'Receive requests on this phone',
  'Soyez prévenu dès qu’un message vocal arrive, même quand l’application est fermée.':
    'Get notified as soon as a voice message arrives, even when the app is closed.',
  'Activer les notifications': 'Turn on notifications',
  'Plus tard': 'Later',
};
