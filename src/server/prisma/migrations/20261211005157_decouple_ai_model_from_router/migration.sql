/*
  Warnings:

  - You are about to drop the column `routerId` on the `AIModel` table. All the data in the column will be lost.
  - You are about to drop the column `routerId` on the `AIModelRequest` table. All the data in the column will be lost.
  - You are about to drop the column `routerLogId` on the `AIModelRequest` table. All the data in the column will be lost.

*/
-- DropForeignKey
ALTER TABLE "AIModel" DROP CONSTRAINT "AIModel_workspaceId_routerId_fkey";

-- DropIndex
DROP INDEX "AIModel_routerId_idx";

-- DropIndex
DROP INDEX "AIModelRequest_workspaceId_routerLogId_idx";

-- AlterTable
ALTER TABLE "AIModel" DROP COLUMN "routerId";

-- AlterTable
ALTER TABLE "AIModelRequest" DROP COLUMN "routerId",
DROP COLUMN "routerLogId";

-- AlterTable
ALTER TABLE "AIModelTarget" ADD COLUMN     "order" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "tier" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "weight" INTEGER NOT NULL DEFAULT 100;
