import * as z from "zod"
import * as imports from "./schemas/index.js"
import { CompleteWorkspace, RelatedWorkspaceModelSchema, CompleteAIModel, RelatedAIModelModelSchema, CompleteAIGateway, RelatedAIGatewayModelSchema } from "./index.js"

export const AIModelTargetModelSchema = z.object({
  workspaceId: z.string(),
  modelId: z.string(),
  gatewayId: z.string(),
  provider: z.string(),
  upstreamModel: z.string(),
  fallback: z.boolean(),
  tier: z.number().int(),
  order: z.number().int(),
  weight: z.number().int(),
})

export interface CompleteAIModelTarget extends z.infer<typeof AIModelTargetModelSchema> {
  workspace: CompleteWorkspace
  model: CompleteAIModel
  gateway: CompleteAIGateway
}

/**
 * RelatedAIModelTargetModelSchema contains all relations on your model in addition to the scalars
 *
 * NOTE: Lazy required in case of potential circular dependencies within schema
 */
export const RelatedAIModelTargetModelSchema: z.ZodSchema<CompleteAIModelTarget> = z.lazy(() => AIModelTargetModelSchema.extend({
  workspace: RelatedWorkspaceModelSchema,
  model: RelatedAIModelModelSchema,
  gateway: RelatedAIGatewayModelSchema,
}))
