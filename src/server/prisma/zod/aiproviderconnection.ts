import * as z from "zod"
import * as imports from "./schemas/index.js"
import { CompleteAIGateway, RelatedAIGatewayModelSchema } from "./index.js"

export const AIProviderConnectionModelSchema = z.object({
  gatewayId: z.string(),
  provider: z.string(),
})

export interface CompleteAIProviderConnection extends z.infer<typeof AIProviderConnectionModelSchema> {
  gateway: CompleteAIGateway
}

/**
 * RelatedAIProviderConnectionModelSchema contains all relations on your model in addition to the scalars
 *
 * NOTE: Lazy required in case of potential circular dependencies within schema
 */
export const RelatedAIProviderConnectionModelSchema: z.ZodSchema<CompleteAIProviderConnection> = z.lazy(() => AIProviderConnectionModelSchema.extend({
  gateway: RelatedAIGatewayModelSchema,
}))
