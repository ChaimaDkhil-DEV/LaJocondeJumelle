-- AlterEnum
-- Bouton « Enseignement » de l'accueil vocal (022, R20) : la nouvelle valeur n'est pas utilisée dans cette migration
-- (PostgreSQL l'interdit dans la même transaction).
ALTER TYPE "HomeButton" ADD VALUE 'TEACHING';
