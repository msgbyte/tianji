-- DropForeignKey
ALTER TABLE "AIModelTarget" DROP CONSTRAINT "AIModelTarget_gatewayId_fkey";

-- AddForeignKey
ALTER TABLE "AIModelTarget" ADD CONSTRAINT "AIModelTarget_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AIModelTarget" ADD CONSTRAINT "AIModelTarget_gatewayId_fkey" FOREIGN KEY ("gatewayId") REFERENCES "AIGateway"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
