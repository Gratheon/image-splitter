import { logger } from '../logger';
import frameConditionsModel from '../models/frameConditions';
import { isJevConfigured } from '../models/jev';
import { retryAsyncFunction } from './common/common';

export async function checkFrameConditions(ref_id) {
    if (!isJevConfigured()) {
        logger.warn('checkFrameConditions: TYPESAFE_API_KEY is not set, skipping', { fileId: ref_id });
        return;
    }

    await retryAsyncFunction(() => frameConditionsModel.checkFile(ref_id), 3, 5);
}
