-- DropForeignKey
ALTER TABLE "Website" DROP CONSTRAINT "Website_monitorId_fkey";

-- AddForeignKey
ALTER TABLE "Website" ADD CONSTRAINT "Website_monitorId_fkey" FOREIGN KEY ("monitorId") REFERENCES "Monitor"("id") ON DELETE SET NULL ON UPDATE CASCADE;
