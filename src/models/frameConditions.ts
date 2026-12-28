import { sql } from '@databases/pg';

import { logger } from '../logger';
import { downloadS3FileToLocalTmp } from '../workers/common/downloadFile';
import { roundToDecimal } from '../workers/common/common';
import fileModel from './file';
import * as imageModel from './image';
import jobs, { TYPE_CONDITIONS } from './jobs';
import { askYesNoQuestionsAboutImage, isJevConfigured, YesNoQuestion } from './jev';
import { storage } from './storage';

type StoredCondition = {
    type: string;
    probability: number;
    // the beekeeper looked at the frame and disagreed
    dismissed?: boolean;
};
export type FrameCondition = Required<StoredCondition> & { detected: boolean };

type ConditionDefinition = {
    // Tuned on a small set of public photos, separately for every condition
    threshold: number;
    question: YesNoQuestion;
};

/**
 * Chilled brood, laying workers and low food stores were tried as well,
 * but their scores did not separate good photos from bad ones.
 * Ants were recognised on close-ups only, never tested on a comb.
 */
export const FRAME_CONDITIONS: Record<string, ConditionDefinition> = {
    waxMoth: {
        threshold: 0.7,
        question: {
            instructions: 'Are there signs of wax moth on the comb in `photo`?',
            criteria: {
                true: 'Silk webbing or tunnels across the comb, wax moth larvae or cocoons, moths, or dark droppings and comb destroyed by larvae.',
                false: 'Comb is free of webbing, moth larvae and cocoons.',
            },
        },
    },
    spottyBrood: {
        threshold: 0.8,
        question: {
            instructions: 'Does the comb in `photo` have a spotty (shotgun) brood pattern?',
            criteria: {
                true: 'Capped brood cells are scattered, with many empty or open cells mixed in between them across the brood area.',
                false: 'Capped brood forms a solid, mostly continuous area with few gaps, or there is no capped brood.',
            },
        },
    },
    droneBrood: {
        threshold: 0.6,
        question: {
            instructions: 'Is there capped drone brood on the comb in `photo`?',
            criteria: {
                true: 'A group of capped cells is clearly larger and has high, dome-shaped, bullet-like caps, compared to flat or slightly convex worker brood caps.',
                false: 'Only flat worker brood caps, honey caps, open cells or bees are visible, or no comb at all.',
            },
        },
    },
};

// The verdict is not stored, so changed thresholds also apply to photos checked earlier
function withVerdict(stored: StoredCondition[] | null): FrameCondition[] | null {
    if (!stored) return null;
    return stored
        .filter(({ type }) => FRAME_CONDITIONS[type])
        .map(({ type, probability, dismissed }) => ({
            type,
            probability,
            dismissed: Boolean(dismissed),
            detected: probability >= FRAME_CONDITIONS[type].threshold,
        }));
}

async function getCurrentFile(frameSideId: number, uid: number) {
    const rows = await storage().query(
        sql`SELECT t1.user_id, t1.file_id, t1.conditions,
                   t2.filename, t2.width, t2.height, t2.hash, t2.url_version, t2.ext, COALESCE(t2.storage_user_id, t2.user_id) AS storage_user_id
            FROM files_frame_side_rel t1
                     INNER JOIN files t2 ON t1.file_id = t2.id
            WHERE t1.frame_side_id = ${frameSideId}
              AND t1.user_id = ${uid}
              AND t1.inspection_id IS NULL
            ORDER BY t1.added_time DESC
            LIMIT 1`
    );
    return rows[0] || null;
}

async function save(conditions: StoredCondition[], fileId: number, frameSideId: number, uid: number) {
    await storage().query(
        sql`UPDATE files_frame_side_rel
            SET conditions = ${JSON.stringify(conditions)}
            WHERE file_id = ${fileId}
              AND frame_side_id = ${frameSideId}
              AND user_id = ${uid}`
    );
}

async function askAboutFile(file): Promise<StoredCondition[]> {
    file.url = fileModel.getUrl(file);
    file.localFilePath = imageModel.getOriginalFileLocalPath(file.user_id, file.filename, file.hash);
    await downloadS3FileToLocalTmp(file);

    const questions = Object.fromEntries(
        Object.entries(FRAME_CONDITIONS).map(([type, { question }]) => [type, question])
    );
    const probabilities = await askYesNoQuestionsAboutImage(file.localFilePath, questions);
    const conditions = Object.entries(probabilities).map(([type, probability]) => ({
        type,
        probability: roundToDecimal(probability, 2),
    }));
    logger.info('Frame conditions checked', { fileId: file.file_id, conditions });

    return conditions;
}

export default {
    getByFrameSideId: async function (frameSideId: number, uid: number): Promise<FrameCondition[] | null> {
        return withVerdict((await getCurrentFile(frameSideId, uid))?.conditions ?? null);
    },

    /** Conditions of a photo are requested from the paid external API only once, later calls return the stored result */
    analyze: async function (frameSideId: number, uid: number): Promise<FrameCondition[]> {
        const file = await getCurrentFile(frameSideId, uid);
        if (!file) {
            throw new Error('Frame side has no photo');
        }
        if (file.conditions) {
            return withVerdict(file.conditions)!;
        }
        if (!isJevConfigured()) {
            throw new Error('Photo check is not available');
        }

        const conditions = await askAboutFile(file);
        await save(conditions, file.file_id, frameSideId, uid);

        return withVerdict(conditions)!;
    },

    isCheckPending: async function (frameSideId: number, uid: number): Promise<boolean> {
        const file = await getCurrentFile(frameSideId, uid);
        return file ? jobs.isPending(TYPE_CONDITIONS, file.file_id) : false;
    },

    checkFile: async function (fileId: number): Promise<void> {
        const [file] = await storage().query(
            sql`SELECT t1.user_id, t1.file_id,
                       t2.filename, t2.width, t2.height, t2.hash, t2.url_version, t2.ext, COALESCE(t2.storage_user_id, t2.user_id) AS storage_user_id
                FROM files_frame_side_rel t1
                         INNER JOIN files t2 ON t1.file_id = t2.id
                WHERE t1.file_id = ${fileId}
                  AND t1.conditions IS NULL
                LIMIT 1`
        );
        if (!file) return;

        const conditions = await askAboutFile(file);
        await storage().query(
            sql`UPDATE files_frame_side_rel
                SET conditions = ${JSON.stringify(conditions)}
                WHERE file_id = ${fileId}
                  AND conditions IS NULL`
        );
    },

    /** Keeps the probability, so that wrong answers can be used to tune thresholds */
    setDismissed: async function (
        frameSideId: number,
        type: string,
        dismissed: boolean,
        uid: number
    ): Promise<FrameCondition[] | null> {
        const file = await getCurrentFile(frameSideId, uid);
        if (!file?.conditions) return null;

        const conditions = file.conditions.map((condition: StoredCondition) =>
            condition.type === type ? { ...condition, dismissed } : condition
        );
        await save(conditions, file.file_id, frameSideId, uid);

        return withVerdict(conditions);
    },
};
