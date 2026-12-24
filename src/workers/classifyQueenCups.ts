import { logger } from '../logger';
import { askYesNoAboutImage, isJevConfigured, YesNoQuestion } from '../models/jev';
import { resolveThresholdFromPayload } from '../models/detectionSettings';
import frameSideQueenCupsModel from '../models/frameSideQueenCups';
import { generateChannelName, publisher } from '../redisPubSub';
import { retryAsyncFunction, roundToDecimal } from './common/common';
import { downloadS3FileToLocalTmp } from './common/downloadFile';
import { QueenCupPresence } from './types';

const QUEEN_CUP_CLASS = '10';

const QUESTION: YesNoQuestion = {
    instructions: 'Is there at least one honey bee queen cell or queen cup on the comb in `photo`?',
    criteria: {
        true: 'A queen cell or queen cup is visible: a large, peanut-shaped or acorn-shaped wax structure with a dimpled surface that sticks out of the comb or hangs down from its face, side or bottom edge. It can be capped, open or an empty rounded cup.',
        false: 'Only regular comb is visible: worker brood, domed drone brood caps, honey, pollen, empty cells, burr comb or bees, including the queen bee herself.',
    },
};

/**
 * Tells whether a frame photo has a queen cell. There is no location, so the result is
 * a single entry without coordinates, or an empty list when nothing was found.
 */
export async function classifyQueenCups(ref_id, payload) {
    if (!isJevConfigured()) {
        // the key was removed while jobs were still queued
        logger.warn('classifyQueenCups: TYPESAFE_API_KEY is not set, skipping', { fileId: ref_id });
        return;
    }

    const file = await frameSideQueenCupsModel.getQueenCupsByFileId(ref_id);
    if (file == null) {
        throw new Error(`Queen cups entry with file_id ${ref_id} not found`);
    }

    await downloadS3FileToLocalTmp(file);

    const minConfidence = resolveThresholdFromPayload(payload, 'queenCups');
    const probability = await retryAsyncFunction(() => askYesNoAboutImage(file.localFilePath, QUESTION), 3, 5);
    const detections: QueenCupPresence[] = probability >= minConfidence
        ? [{ n: QUEEN_CUP_CLASS, c: roundToDecimal(probability, 2) }]
        : [];

    logger.info('Queen cup classification result', { fileId: file.file_id, probability, minConfidence });

    await frameSideQueenCupsModel.updateDetectedQueenCups(detections, file.file_id, file.frame_side_id);

    publisher().publish(
        generateChannelName(file.user_id, 'frame_side', file.frame_side_id, 'queen_cups_detected'),
        JSON.stringify({ delta: detections, isQueenCupsDetectionComplete: true })
    );
}
