-- Retour arrière de 0034_voice_broadcast (non exécuté par Prisma).
--
-- À faire AVANT ce script, sinon la conversion des colonnes échoue (valeur d'énumération inconnue) :
--   DELETE FROM "Notification" WHERE "type"::text IN ('VOICE_REQUEST_NEW', 'VOICE_REQUEST_TAKEN');
--   UPDATE "Category" SET "routingMode" = 'DIRECT' WHERE "routingMode"::text = 'BROADCAST';
-- (les demandes déjà créées dans une catégorie diffusée restent en base ; seule la catégorie change de mode).
--
-- ATTENTION — confidentialité des demandes diffusées. Après ce script et le retour à l'application d'avant 022, une
-- demande diffusée d'une catégorie repassée en DIRECT devient lisible par TOUT compte ADMIN (vocal compris) : la
-- consultation pré-022 (isObserver) ouvre en lecture les demandes DIRECT et PEER à l'administration et ignore la clé
-- "broadcast" de l'instantané. Avant de lancer ce script, au choix :
--   - repasser ces catégories en VIA_ADMIN plutôt qu'en DIRECT (exposition réduite, pas nulle : leurs admins de
--     catégorie et le super administrateur les lisent alors en entier, vocal compris, et peuvent y agir) :
--       UPDATE "Category" SET "routingMode" = 'VIA_ADMIN', "circuit" = 'B_ADMIN_VALIDATION' WHERE "routingMode"::text = 'BROADCAST';
--     (à la place du UPDATE … 'DIRECT' ci-dessus) ;
--   - ou traiter d'abord ces demandes (clôture, anonymisation ou suppression selon la décision de l'établissement) :
--       SELECT "id", "status" FROM "Request" WHERE "rulesSnapshot" @> '{"broadcast": true}';
-- Une demande diffusée prise est déjà « Clôturée » (décision R18 : la prise clôt la demande) : l'application d'avant
-- 022 n'a pas à la clore. Restent ouvertes les demandes diffusées « Envoyée » sans preneur et, en base de
-- développement, celles prises avant R18 (« Acceptée » ou « En cours »).
-- Roll back en dernier : 0034 est la dernière migration.
--
-- La migration ajoute BROADCAST à "RoutingMode", VOICE_REQUEST_NEW et VOICE_REQUEST_TAKEN à "NotificationType",
-- crée l'énumération "HomeButton" avec la colonne unique "Category"."homeButton", et la colonne
-- "NotificationPreference"."voiceRequests". PostgreSQL ne sait pas retirer une valeur d'énumération : les deux types
-- sont recréés sans elle. Les bascules de préférence « demandes vocales » sont perdues avec la colonne.
--
-- Usage :
--   npx prisma db execute --file prisma/migrations/0034_voice_broadcast/down.sql --schema prisma/schema.prisma
-- puis redéployer la version précédente de l'application. **Redémarrez l'API** : ses connexions ouvertes gardent en
-- mémoire les anciens types "RoutingMode" et "NotificationType", supprimés puis recréés ici. La ligne de suivi Prisma
-- est retirée en fin de script : un `prisma migrate deploy` ultérieur réappliquera la migration.

BEGIN;

DROP INDEX "Category_homeButton_key";
ALTER TABLE "Category" DROP COLUMN "homeButton";
DROP TYPE "HomeButton";

ALTER TABLE "NotificationPreference" DROP COLUMN "voiceRequests";

ALTER TABLE "Category" ALTER COLUMN "routingMode" DROP DEFAULT;
ALTER TYPE "RoutingMode" RENAME TO "RoutingMode_0034";
CREATE TYPE "RoutingMode" AS ENUM ('VIA_ADMIN', 'DIRECT', 'PEER');
ALTER TABLE "Category"
  ALTER COLUMN "routingMode" TYPE "RoutingMode" USING ("routingMode"::text::"RoutingMode"),
  ALTER COLUMN "routingMode" SET DEFAULT 'DIRECT';
DROP TYPE "RoutingMode_0034";

ALTER TYPE "NotificationType" RENAME TO "NotificationType_0034";
CREATE TYPE "NotificationType" AS ENUM (
  'REQUEST_NEW', 'MESSAGE_NEW', 'ASSIGNED', 'STATUS_CHANGED', 'URGENT', 'TO_CORRECT', 'REJECTED', 'CANCELLED',
  'OVERDUE', 'CLOSED', 'COVERAGE_NEW', 'COVERAGE_TAKEN', 'COVERAGE_ACCEPTED', 'COVERAGE_PRESENCE',
  'COVERAGE_RELEASED', 'COVERAGE_RELIEF_REQUESTED', 'COVERAGE_LATE', 'COVERAGE_UNFILLED', 'COVERAGE_EXTENDED',
  'COVERAGE_RELIEVED', 'UNASSIGNED', 'COVERAGE_REQUESTED', 'COVERAGE_EMPTY_CLASS', 'COVERAGE_TAKEOVER_EXPIRED',
  'COVERAGE_ESCALATED', 'COVERAGE_MORNING_REMINDER', 'COVERAGE_CLOSE_REMINDER', 'COVERAGE_DUPLICATE',
  'COVERAGE_SUPPORT_REMINDER', 'COVERAGE_DOUBLE_ASSIGNMENT', 'COVERAGE_LIFTED', 'COVERAGE_UPDATED',
  'COVERAGE_TEACHER_ARRIVED', 'COVERAGE_ATTENDANCE_ANOMALY', 'PARENT_COMM_TO_VALIDATE', 'PARENT_COMM_RETURNED',
  'PARENT_COMM_APPROVED', 'PARENT_COMM_REJECTED', 'PARENT_MESSAGE_NEW', 'TEACHER_MESSAGE_NEW',
  'COMM_INTERNAL_NEW', 'COMM_ADMIN_REPLY', 'COMM_PARENT_NEW', 'TRANSFER_TAKEOVER_REQUESTED',
  'TRANSFER_DELEGATION_REQUESTED', 'TRANSFER_ACCEPTED', 'TRANSFER_REJECTED', 'TRANSFER_CANCELLED',
  'TRANSFER_EXPIRED', 'ADMIN_OWNER_REASSIGNED'
);
ALTER TABLE "Notification"
  ALTER COLUMN "type" TYPE "NotificationType" USING ("type"::text::"NotificationType");
DROP TYPE "NotificationType_0034";

DELETE FROM "_prisma_migrations" WHERE "migration_name" = '0034_voice_broadcast';

COMMIT;
