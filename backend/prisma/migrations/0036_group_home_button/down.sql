-- Retour arrière de 0036_group_home_button (non exécuté par Prisma).
--
-- Les groupes et leurs membres restent ; seul leur lien avec une catégorie de l'accueil vocal est perdu.
-- Attention : la version précédente de l'application ignore les destinataires d'un message adressé à un groupe ou à une
-- personne (clé "audience" de "Request"."rulesSnapshot") : elle le montrerait à toute la catégorie, vocal compris. Le
-- script refuse donc tant qu'un tel message existe. Les lister :
--   SELECT "id", "reference", "status" FROM "Request" WHERE "rulesSnapshot" ? 'audience';
-- 1. Faire répondre ou annuler dans l'application ceux qui sont encore « Envoyée » (SENT).
-- 2. Avec l'accord de la direction, retirer la clé des autres : les membres de la catégorie n'en verront que le résumé
--    (demandeur, titre, preneur), ni le vocal ni la discussion :
--   UPDATE "Request" SET "rulesSnapshot" = "rulesSnapshot" - 'audience' WHERE "rulesSnapshot" ? 'audience' AND "status" <> 'SENT';
--
-- Ordre : roll back 0036 AVANT 0035 (0035 recrée l'énumération "HomeButton", utilisée par cette colonne).
--
-- Usage :
--   npx prisma db execute --file prisma/migrations/0036_group_home_button/down.sql --schema prisma/schema.prisma
-- puis redéployer la version précédente de l'application. La ligne de suivi Prisma est retirée en fin de script : un
-- `prisma migrate deploy` ultérieur réappliquera la migration.

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "Request" WHERE "rulesSnapshot" ? 'audience') THEN
    RAISE EXCEPTION 'Retour arrière refusé : des messages sont adressés à un groupe ou à une personne ; la version précédente les montrerait à toute la catégorie. Voir l''en-tête de down.sql.';
  END IF;
END
$$;

DROP INDEX "EmployeeGroup_homeButton_idx";
ALTER TABLE "EmployeeGroup" DROP COLUMN "homeButton";

DELETE FROM "_prisma_migrations" WHERE "migration_name" = '0036_group_home_button';

COMMIT;
