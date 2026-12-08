-- AlterTable
ALTER TABLE "UserApiKey" ADD COLUMN     "role" VARCHAR(50),
ADD COLUMN     "workspaceId" VARCHAR(30);

-- CreateIndex
CREATE INDEX "UserApiKey_userId_idx" ON "UserApiKey"("userId");

-- CreateIndex
CREATE INDEX "UserApiKey_workspaceId_idx" ON "UserApiKey"("workspaceId");

-- AddForeignKey
ALTER TABLE "UserApiKey" ADD CONSTRAINT "UserApiKey_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
