/**
 * Mots de l'établissement que la transcription doit savoir écrire (audit QA du 2026-12-04, m5) : Whisper déformait
 * « rez-de-chaussée » en « Red Chaucer ». S'y ajoutent, pour chaque demande, les noms des destinataires et des
 * catégories que l'utilisateur peut choisir (assist.service.ts). Envoyés au seul serveur Whisper de l'école.
 */
export const SCHOOL_VOCABULARY: readonly string[] = ['rez-de-chaussée', 'CDI', 'salle des professeurs'];
