-- AlterTable
ALTER TABLE "AIGatewayLogs" ADD COLUMN     "apiKeyDescription" TEXT,
ADD COLUMN     "apiKeyId" VARCHAR(64),
ADD COLUMN     "apiKeyPrefix" VARCHAR(32);

-- CreateIndex
CREATE INDEX "AIGatewayLogs_gatewayId_apiKeyId_idx" ON "AIGatewayLogs"("gatewayId", "apiKeyId");
