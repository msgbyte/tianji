-- AlterTable
ALTER TABLE "FunctionWorker" ADD COLUMN     "httpPublishedAt" TIMESTAMPTZ(6),
ALTER COLUMN "visibility" SET DEFAULT 'Private';
