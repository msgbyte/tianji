import * as z from "zod"
import * as imports from "./schemas/index.js"
import { CompleteAIModel, RelatedAIModelModelSchema } from "./index.js"

export const AIModelDailyAlertModelSchema = z.object({
  workspaceId: z.string(),
  modelId: z.string(),
  day: z.date(),
})

export interface CompleteAIModelDailyAlert extends z.infer<typeof AIModelDailyAlertModelSchema> {
  model: CompleteAIModel
}

/**
 * RelatedAIModelDailyAlertModelSchema contains all relations on your model in addition to the scalars
 *
 * NOTE: Lazy required in case of potential circular dependencies within schema
 */
export const RelatedAIModelDailyAlertModelSchema: z.ZodSchema<CompleteAIModelDailyAlert> = z.lazy(() => AIModelDailyAlertModelSchema.extend({
  model: RelatedAIModelModelSchema,
}))
