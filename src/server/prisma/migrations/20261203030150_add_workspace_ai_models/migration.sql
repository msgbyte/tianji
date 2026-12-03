-- CreateTable
CREATE TABLE "AIProviderConnection" (
    "gatewayId" VARCHAR(30) NOT NULL,
    "provider" TEXT NOT NULL,

    CONSTRAINT "AIProviderConnection_pkey" PRIMARY KEY ("gatewayId")
);

-- CreateTable
CREATE TABLE "AIModel" (
    "workspaceId" VARCHAR(30) NOT NULL,
    "modelId" VARCHAR(100) NOT NULL,
    "name" TEXT NOT NULL,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "routerId" VARCHAR(30),
    "dailyThreshold" DECIMAL(30,13),
    "notificationId" VARCHAR(30),
    "lastAlertDay" DATE,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AIModel_pkey" PRIMARY KEY ("workspaceId","modelId")
);

-- CreateTable
CREATE TABLE "AIModelTarget" (
    "workspaceId" VARCHAR(30) NOT NULL,
    "modelId" VARCHAR(100) NOT NULL,
    "gatewayId" VARCHAR(30) NOT NULL,
    "provider" TEXT NOT NULL,
    "upstreamModel" TEXT NOT NULL,
    "fallback" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "AIModelTarget_pkey" PRIMARY KEY ("workspaceId","modelId","gatewayId","provider","upstreamModel")
);

-- CreateTable
CREATE TABLE "AIModelRequest" (
    "id" VARCHAR(30) NOT NULL,
    "workspaceId" VARCHAR(30) NOT NULL,
    "modelId" VARCHAR(100) NOT NULL,
    "routerId" VARCHAR(30),
    "routerLogId" VARCHAR(30),
    "status" TEXT NOT NULL DEFAULT 'Pending',
    "duration" INTEGER,
    "stream" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AIModelRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AIModelAttempt" (
    "id" VARCHAR(30) NOT NULL,
    "requestId" VARCHAR(30) NOT NULL,
    "position" INTEGER NOT NULL,
    "gatewayId" VARCHAR(30) NOT NULL,
    "gatewayLogId" VARCHAR(30),
    "provider" TEXT NOT NULL,
    "upstreamModel" TEXT NOT NULL,
    "actualModel" TEXT,
    "fallback" BOOLEAN NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'Pending',
    "statusCode" INTEGER,
    "duration" INTEGER,
    "inputToken" INTEGER,
    "outputToken" INTEGER,
    "price" DECIMAL(30,13),
    "priceSource" TEXT,

    CONSTRAINT "AIModelAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AIModel_routerId_idx" ON "AIModel"("routerId");

-- CreateIndex
CREATE INDEX "AIModelTarget_gatewayId_idx" ON "AIModelTarget"("gatewayId");

-- CreateIndex
CREATE INDEX "AIModelRequest_workspaceId_modelId_createdAt_idx" ON "AIModelRequest"("workspaceId", "modelId", "createdAt");

-- CreateIndex
CREATE INDEX "AIModelRequest_workspaceId_routerLogId_idx" ON "AIModelRequest"("workspaceId", "routerLogId");

-- CreateIndex
CREATE UNIQUE INDEX "AIModelAttempt_requestId_position_key" ON "AIModelAttempt"("requestId", "position");

-- AddForeignKey
ALTER TABLE "AIProviderConnection" ADD CONSTRAINT "AIProviderConnection_gatewayId_fkey" FOREIGN KEY ("gatewayId") REFERENCES "AIGateway"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AIModel" ADD CONSTRAINT "AIModel_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AIModel" ADD CONSTRAINT "AIModel_workspaceId_routerId_fkey" FOREIGN KEY ("workspaceId", "routerId") REFERENCES "AIRouter"("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AIModelTarget" ADD CONSTRAINT "AIModelTarget_workspaceId_modelId_fkey" FOREIGN KEY ("workspaceId", "modelId") REFERENCES "AIModel"("workspaceId", "modelId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AIModelTarget" ADD CONSTRAINT "AIModelTarget_gatewayId_fkey" FOREIGN KEY ("gatewayId") REFERENCES "AIGateway"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AIModelRequest" ADD CONSTRAINT "AIModelRequest_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AIModelAttempt" ADD CONSTRAINT "AIModelAttempt_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "AIModelRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
