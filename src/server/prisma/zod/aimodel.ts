import * as z from "zod"
import * as imports from "./schemas/index.js"
import { Decimal } from "decimal.js"
import { CompleteWorkspace, RelatedWorkspaceModelSchema, CompleteAIRouter, RelatedAIRouterModelSchema, CompleteAIModelTarget, RelatedAIModelTargetModelSchema, CompleteAIModelDailyAlert, RelatedAIModelDailyAlertModelSchema } from "./index.js"

// Helper schema for Decimal fields
z
  .instanceof(Decimal)
  .or(z.string())
  .or(z.number())
  .refine((value) => {
    try {
      return new Decimal(value)
    } catch (error) {
      return false
    }
  })
  .transform((value) => new Decimal(value))

export const AIModelModelSchema = z.object({
  workspaceId: z.string(),
  modelId: z.string(),
  name: z.string(),
  published: z.boolean(),
  routerId: z.string().nullish(),
  dailyThreshold: z.number().nullish(),
  notificationId: z.string().nullish(),
  lastAlertDay: z.date().nullish(),
  createdAt: z.date(),
})

export interface CompleteAIModel extends z.infer<typeof AIModelModelSchema> {
  workspace: CompleteWorkspace
  router?: CompleteAIRouter | null
  targets: CompleteAIModelTarget[]
  dailyAlerts: CompleteAIModelDailyAlert[]
}

/**
 * RelatedAIModelModelSchema contains all relations on your model in addition to the scalars
 *
 * NOTE: Lazy required in case of potential circular dependencies within schema
 */
export const RelatedAIModelModelSchema: z.ZodSchema<CompleteAIModel> = z.lazy(() => AIModelModelSchema.extend({
  workspace: RelatedWorkspaceModelSchema,
  router: RelatedAIRouterModelSchema.nullish(),
  targets: RelatedAIModelTargetModelSchema.array(),
  dailyAlerts: RelatedAIModelDailyAlertModelSchema.array(),
}))
