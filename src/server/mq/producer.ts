import zmq from 'zeromq';
import { zmqUrl } from './shared.js';
import { logger } from '../utils/logger.js';
import { z } from 'zod';
import {
  classifySurveyMQSchema,
  translateSurveyMQSchema,
} from '../model/prompt/survey.js';
import { promMQProduceCounter } from '../utils/prometheus/client.js';

const sock = new zmq.Push();

sock.bind(zmqUrl).then(() => {
  logger.info('Producer bound to:', zmqUrl);
});

export async function sendBuildSurveyClassifyMessageQueue(
  options: z.infer<typeof classifySurveyMQSchema>
) {
  promMQProduceCounter.inc({ type: 'surveyClassify' });
  await sock.send(['surveyClassify', JSON.stringify(options)]);
}

export async function sendBuildSurveyTranslationMessageQueue(
  options: z.infer<typeof translateSurveyMQSchema>
) {
  promMQProduceCounter.inc({ type: 'surveyTranslation' });
  await sock.send(['surveyTranslation', JSON.stringify(options)]);
}
