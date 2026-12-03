-- Retour arrière de 0033_teaching_session_retracted (non exécuté par Prisma).
--
-- Rien à annuler avant : 0033 est la dernière migration. La migration ajoute la valeur RETRACTED à l'énumération
-- "TeachingSessionStatus" (séance créée par la grille puis reprise par « Annuler »). PostgreSQL ne sait pas retirer
-- une valeur d'énumération : le type est recréé sans elle. Les séances retirées ne sont pas supprimées (la table
-- refuse toute suppression) : elles redeviennent des séances annulées, motif « Retirée », et réapparaissent donc
-- barrées dans la grille. Les contraintes qui portent sur la colonne sont retirées puis recréées à l'identique (0031).
--
-- Usage :
--   npx prisma db execute --file prisma/migrations/0033_teaching_session_retracted/down.sql --schema prisma/schema.prisma
-- puis redéployer la version précédente de l'application. **Redémarrez l'API** : ses connexions ouvertes gardent en
-- mémoire l'ancien type "TeachingSessionStatus", supprimé puis recréé ici. La ligne de suivi Prisma est retirée en
-- fin de script : un `prisma migrate deploy` ultérieur réappliquera la migration.

BEGIN;

UPDATE "TeachingSession"
SET "status" = 'CANCELLED',
    "cancelReason" = COALESCE("cancelReason", 'Retirée'),
    "cancelledAt" = COALESCE("cancelledAt", "updatedAt")
WHERE "status" = 'RETRACTED';

ALTER TABLE "TeachingSession"
  DROP CONSTRAINT "TeachingSession_teacher_no_overlap",
  DROP CONSTRAINT "TeachingSession_class_no_overlap",
  DROP CONSTRAINT "TeachingSession_cancel_reason",
  ALTER COLUMN "status" DROP DEFAULT;

ALTER TYPE "TeachingSessionStatus" RENAME TO "TeachingSessionStatus_0033";
CREATE TYPE "TeachingSessionStatus" AS ENUM ('SCHEDULED', 'CANCELLED');

ALTER TABLE "TeachingSession"
  ALTER COLUMN "status" TYPE "TeachingSessionStatus" USING ("status"::text::"TeachingSessionStatus"),
  ALTER COLUMN "status" SET DEFAULT 'SCHEDULED';

DROP TYPE "TeachingSessionStatus_0033";

ALTER TABLE "TeachingSession"
  ADD CONSTRAINT "TeachingSession_cancel_reason" CHECK ("status" <> 'CANCELLED' OR "cancelReason" IS NOT NULL),
  ADD CONSTRAINT "TeachingSession_teacher_no_overlap"
    EXCLUDE USING gist ("teacherId" WITH =, tstzrange("startAt", "endAt", '[)') WITH &&) WHERE ("status" = 'SCHEDULED'),
  ADD CONSTRAINT "TeachingSession_class_no_overlap"
    EXCLUDE USING gist ("classId" WITH =, tstzrange("startAt", "endAt", '[)') WITH &&) WHERE ("status" = 'SCHEDULED');

DELETE FROM "_prisma_migrations" WHERE "migration_name" = '0033_teaching_session_retracted';

COMMIT;
