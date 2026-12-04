-- CreateIndex
CREATE INDEX "SurveyResult_surveyId_id_idx" ON "SurveyResult"("surveyId", "id");

-- CreateIndex
CREATE INDEX "SurveyResult_surveyId_createdAt_idx" ON "SurveyResult"("surveyId", "createdAt");
