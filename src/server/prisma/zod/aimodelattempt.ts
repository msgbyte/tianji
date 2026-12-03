import * as z from "zod"
import * as imports from "./schemas/index.js"
import { Decimal } from "decimal.js"
import { CompleteAIModelRequest, RelatedAIModelRequestModelSchema } from "./index.js"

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

export const AIModelAttemptModelSchema = z.object({
  id: z.string(),
  requestId: z.string(),
  position: z.number().int(),
  gatewayId: z.string(),
  gatewayLogId: z.string().nullish(),
  provider: z.string(),
  upstreamModel: z.string(),
  actualModel: z.string().nullish(),
  fallback: z.boolean(),
  status: z.string(),
  statusCode: z.number().int().nullish(),
  duration: z.number().int().nullish(),
  inputToken: z.number().int().nullish(),
  outputToken: z.number().int().nullish(),
  price: z.number().nullish(),
  priceSource: z.string().nullish(),
})

export interface CompleteAIModelAttempt extends z.infer<typeof AIModelAttemptModelSchema> {
  request: CompleteAIModelRequest
}

/**
 * RelatedAIModelAttemptModelSchema contains all relations on your model in addition to the scalars
 *
 * NOTE: Lazy required in case of potential circular dependencies within schema
 */
export const RelatedAIModelAttemptModelSchema: z.ZodSchema<CompleteAIModelAttempt> = z.lazy(() => AIModelAttemptModelSchema.extend({
  request: RelatedAIModelRequestModelSchema,
}))
