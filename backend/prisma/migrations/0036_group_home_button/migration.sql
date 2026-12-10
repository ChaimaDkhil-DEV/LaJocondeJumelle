-- Groupe d'employés relié à une catégorie de l'accueil vocal (023, D1). Aucun groupe existant n'est relié.
-- AlterTable
ALTER TABLE "EmployeeGroup" ADD COLUMN     "homeButton" "HomeButton";

-- CreateIndex
CREATE INDEX "EmployeeGroup_homeButton_idx" ON "EmployeeGroup"("homeButton");
