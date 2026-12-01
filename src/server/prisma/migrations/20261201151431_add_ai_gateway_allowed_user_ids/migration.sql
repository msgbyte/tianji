-- AlterTable
ALTER TABLE "AIGateway" ADD COLUMN     "allowedUserIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
