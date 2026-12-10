-- Retour arrière de 0035_voice_teaching_button (non exécuté par Prisma).
--
-- À faire AVANT ce script : délier la catégorie reliée au bouton « Enseignement », sinon le script s'arrête sans rien
-- changer (le contrôle ci-dessous refuse tant qu'une catégorie utilise la valeur TEACHING) :
--   UPDATE "Category" SET "homeButton" = NULL WHERE "homeButton"::text = 'TEACHING';
-- La catégorie reste (diffusée, sans bouton), avec ses membres et ses demandes : seul le lien au bouton disparaît.
-- Pour la désactiver aussi : UPDATE "Category" SET "active" = false WHERE "name" = 'Enseignement';
--
-- Ordre : roll back 0036 d'abord (sa colonne utilise "HomeButton"), puis 0035, AVANT 0034 (0034 supprime l'énumération "HomeButton").
--
-- PostgreSQL ne sait pas retirer une valeur d'énumération : "HomeButton" est recréée sans TEACHING et la colonne
-- "Category"."homeButton" convertie ; son index unique "Category_homeButton_key" est reconstruit avec elle.
--
-- Usage :
--   npx prisma db execute --file prisma/migrations/0035_voice_teaching_button/down.sql --schema prisma/schema.prisma
-- puis redéployer la version précédente de l'application. **Redémarrez l'API** : ses connexions ouvertes gardent en
-- mémoire l'ancien type "HomeButton", supprimé puis recréé ici. La ligne de suivi Prisma est retirée en fin de script :
-- un `prisma migrate deploy` ultérieur réappliquera la migration.

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "Category" WHERE "homeButton"::text = 'TEACHING') THEN
    RAISE EXCEPTION 'Retour arrière refusé : une catégorie est reliée au bouton TEACHING (Enseignement). Déliez-la d''abord : UPDATE "Category" SET "homeButton" = NULL WHERE "homeButton"::text = ''TEACHING'';';
  END IF;
END
$$;

ALTER TYPE "HomeButton" RENAME TO "HomeButton_0035";
CREATE TYPE "HomeButton" AS ENUM ('ADMINISTRATION', 'SURVEILLANCE', 'CLEANING');
ALTER TABLE "Category"
  ALTER COLUMN "homeButton" TYPE "HomeButton" USING ("homeButton"::text::"HomeButton");
DROP TYPE "HomeButton_0035";

DELETE FROM "_prisma_migrations" WHERE "migration_name" = '0035_voice_teaching_button';

COMMIT;
