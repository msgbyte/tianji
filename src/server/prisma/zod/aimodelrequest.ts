import * as z from "zod"
import * as imports from "./schemas/index.js"
import { CompleteWorkspace, RelatedWorkspaceModelSchema, CompleteAIModelAttempt, RelatedAIModelAttemptModelSchema } from "./index.js"

export const AIModelRequestModelSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  modelId: z.string(),
  routerId: z.string().nullish(),
  routerLogId: z.string().nullish(),
  status: z.string(),
  duration: z.number().int().nullish(),
  stream: z.boolean(),
  createdAt: z.date(),
})

export interface CompleteAIModelRequest extends z.infer<typeof AIModelRequestModelSchema> {
  workspace: CompleteWorkspace
  attempts: CompleteAIModelAttempt[]
}

/**
 * RelatedAIModelRequestModelSchema contains all relations on your model in addition to the scalars
 *
 * NOTE: Lazy required in case of potential circular dependencies within schema
 */
export const RelatedAIModelRequestModelSchema: z.ZodSchema<CompleteAIModelRequest> = z.lazy(() => AIModelRequestModelSchema.extend({
  workspace: RelatedWorkspaceModelSchema,
  attempts: RelatedAIModelAttemptModelSchema.array(),
}))
