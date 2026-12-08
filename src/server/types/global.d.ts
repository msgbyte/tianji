import type { JWTPayload } from '../middleware/auth.ts';
import type {
  MonitorStatusPageListSchema,
  SurveyPayloadSchema,
  StatusPageIncidentPayloadSchema,
  FunctionWorkerExecutionLogsSchema,
} from '../prisma/zod/schemas/index.ts';

declare global {
  namespace Express {
    interface User extends JWTPayload {
      apiKeyRole?: string | null;
      apiKeyWorkspaceId?: string | null;
    }

    interface Request {
      rawBody: unknown;
      rawBodyLength?: number;
      user?: User;
    }
  }

  namespace PrismaJson {
    type CommonPayload = Record<string, any>;
    type Nullable<T> = T | null | undefined;
    type DashboardLayout = {
      layouts: Record<string, any[]>;
      items: any[];
    } | null;
    type MonitorStatusPageList = z.infer<typeof MonitorStatusPageListSchema>;
    type SurveyPayload = z.infer<typeof SurveyPayloadSchema>;
    type StatusPageIncidentPayload = z.infer<
      typeof StatusPageIncidentPayloadSchema
    >;
    type FunctionWorkerExecutionLogs = (string | number)[][];
  }
}
