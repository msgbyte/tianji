-- AlterTable
ALTER TABLE "AIGateway" ALTER COLUMN "customModelStrategy" SET DATA TYPE JSON;

-- AlterTable
ALTER TABLE "AIRouterLogs" ALTER COLUMN "attemptErrors" SET DATA TYPE JSON;

-- AlterTable
ALTER TABLE "AIRouterNode" ADD COLUMN     "circuitCooldownMs" INTEGER NOT NULL DEFAULT 60000,
ADD COLUMN     "circuitFailureThreshold" INTEGER NOT NULL DEFAULT 3;

-- RenameIndex
ALTER INDEX "FunctionWorkerRevisionModuleBinding_workerRevisionId_importAlia" RENAME TO "FunctionWorkerRevisionModuleBinding_workerRevisionId_import_key";
