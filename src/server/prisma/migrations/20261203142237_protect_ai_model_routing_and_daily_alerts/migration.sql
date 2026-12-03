-- DropForeignKey
ALTER TABLE "AIModel" DROP CONSTRAINT "AIModel_workspaceId_routerId_fkey";

-- CreateTable
CREATE TABLE "AIModelDailyAlert" (
    "workspaceId" VARCHAR(30) NOT NULL,
    "modelId" VARCHAR(100) NOT NULL,
    "day" DATE NOT NULL,

    CONSTRAINT "AIModelDailyAlert_pkey" PRIMARY KEY ("workspaceId","modelId","day")
);

-- AddForeignKey
ALTER TABLE "AIModel" ADD CONSTRAINT "AIModel_workspaceId_routerId_fkey" FOREIGN KEY ("workspaceId", "routerId") REFERENCES "AIRouter"("workspaceId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AIModelDailyAlert" ADD CONSTRAINT "AIModelDailyAlert_workspaceId_modelId_fkey" FOREIGN KEY ("workspaceId", "modelId") REFERENCES "AIModel"("workspaceId", "modelId") ON DELETE CASCADE ON UPDATE CASCADE;
