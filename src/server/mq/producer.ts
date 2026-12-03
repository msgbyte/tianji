import { z } from 'zod';
import {
  classifySurveyMQSchema,
  translateSurveyMQSchema,
} from '../model/prompt/survey.js';
import { promMQProduceCounter } from '../utils/prometheus/client.js';
import { mqChannel } from './shared.js';

export async function sendBuildSurveyClassifyMessageQueue(
  options: z.infer<typeof classifySurveyMQSchema>
) {
  promMQProduceCounter.inc({ type: 'surveyClassify' });
  await mqChannel.send(['surveyClassify', JSON.stringify(options)]);
}

export async function sendBuildSurveyTranslationMessageQueue(
  options: z.infer<typeof translateSurveyMQSchema>
) {
  promMQProduceCounter.inc({ type: 'surveyTranslation' });
  await mqChannel.send(['surveyTranslation', JSON.stringify(options)]);
}
