-- CreateEnum
CREATE TYPE "HomeButton" AS ENUM ('ADMINISTRATION', 'SURVEILLANCE', 'CLEANING');

-- AlterEnum
-- Les nouvelles valeurs ne sont pas utilisées dans cette migration (PostgreSQL l'interdit dans la même transaction).
ALTER TYPE "NotificationType" ADD VALUE 'VOICE_REQUEST_NEW';
ALTER TYPE "NotificationType" ADD VALUE 'VOICE_REQUEST_TAKEN';

-- AlterEnum
ALTER TYPE "RoutingMode" ADD VALUE 'BROADCAST';

-- AlterTable
ALTER TABLE "Category" ADD COLUMN     "homeButton" "HomeButton";

-- AlterTable
ALTER TABLE "NotificationPreference" ADD COLUMN     "voiceRequests" BOOLEAN NOT NULL DEFAULT true;

-- CreateIndex
CREATE UNIQUE INDEX "Category_homeButton_key" ON "Category"("homeButton");
