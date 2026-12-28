import {parseResolveInfo, simplifyParsedResolveInfoFragmentWithType} from 'graphql-parse-resolve-info';
import GraphQLUpload from 'graphql-upload/GraphQLUpload.mjs';

import {logger} from '../logger';

import fileModel from '../models/file';
import fileResizeModel from '../models/fileResize';
import frameSideModel from '../models/frameSide';
import frameSideCellsModel from '../models/frameSideCells';
import frameSideQueenCupsModel from '../models/frameSideQueenCups';
import frameConditionsModel from '../models/frameConditions';
import boxFileModel from '../models/boxFile';
import beekeeper from '../models/ai-beekeeper';
import detectionSettingsModel from '../models/detectionSettings';
import { isJevConfigured } from '../models/jev';
import { sendPopulationMetrics } from '../models/telemetryClient';

import uploadFrameSide, { uploadApiaryPhoto } from "./upload-frame-side";
import uploadVoiceNote from "./upload-voice-note";
import jobs, {TYPE_BEES, TYPE_DRONES, TYPE_CELLS, TYPE_QUEENS, TYPE_CUPS, TYPE_CONDITIONS, TYPE_VARROA, TYPE_VARROA_BOTTOM} from "../models/jobs";
import { wrapGraphqlResolversWithMetrics } from "../metrics";

const OWNER_LOOKUP_RETRY_DELAYS_MS = [0, 100, 250, 500, 1000];

function sleep(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseGraphQLId(rawId: unknown): number | null {
    if (typeof rawId === 'number' && Number.isFinite(rawId)) {
        return Math.trunc(rawId);
    }

    if (typeof rawId !== 'string') {
        return null;
    }

    const trimmed = rawId.trim();
    if (!trimmed) {
        return null;
    }

    if (/^\d+$/.test(trimmed)) {
        return Number(trimmed);
    }

    const suffixMatch = trimmed.match(/(?:^|:)(\d+)$/);
    if (suffixMatch) {
        return Number(suffixMatch[1]);
    }

    try {
        const decoded = Buffer.from(trimmed, 'base64').toString('utf8');
        const decodedSuffixMatch = decoded.match(/(?:^|:)(\d+)$/);
        if (decodedSuffixMatch) {
            return Number(decodedSuffixMatch[1]);
        }
    } catch {
        // not a base64 id, ignore
    }

    return null;
}

async function resolveFileOwnerUid(fileId: unknown): Promise<string | null> {
    const normalizedFileId = parseGraphQLId(fileId);
    const candidateIds: Array<string | number> = [];

    if (normalizedFileId !== null) {
        candidateIds.push(normalizedFileId);
    }
    if (typeof fileId === 'string' && fileId.trim() && !candidateIds.includes(fileId.trim())) {
        candidateIds.push(fileId.trim());
    } else if (typeof fileId === 'number' && !candidateIds.includes(fileId)) {
        candidateIds.push(fileId);
    }

    for (const candidateId of candidateIds) {
        for (let i = 0; i < OWNER_LOOKUP_RETRY_DELAYS_MS.length; i++) {
            const delayMs = OWNER_LOOKUP_RETRY_DELAYS_MS[i];
            if (delayMs > 0) {
                await sleep(delayMs);
            }

            const ownerId = await fileModel.getOwnerIdByFileId(candidateId);
            if (ownerId) {
                return ownerId;
            }
        }
    }

    return null;
}

const baseResolvers = {
    Query: {
        hello_image_splitter: () => 'hi',
        file: async (_, {id}, {uid}) => {
            return await fileModel.getById(id, uid)
        },
        detectionSettings: async (_, __, {uid}) => {
            if (!uid) {
                throw new Error('Authentication required');
            }
            return await detectionSettingsModel.getByUserId(+uid);
        },
        hiveFiles: async (_, {hiveId}, {uid}) => {
            return fileModel.getByHiveId(hiveId, uid)
        },
        varroaBottomDetections: async (_, {boxId, inspectionId}, {uid}) => {
            return await boxFileModel.getVarroaDetections(boxId, uid, inspectionId);
        },
        boxFiles: async (_, {boxId, inspectionId}, {uid}) => {
            const files = await boxFileModel.getBoxFiles(boxId, uid, inspectionId);
            return files.map(f => ({
                file: {
                    id: f.file_id,
                    url: f.url
                },
                boxId: f.box_id,
                hiveId: f.hive_id,
                addedTime: f.added_time
            }));
        },
        getExistingHiveAdvice: (_, {hiveID}, {uid}) => {
            return beekeeper.getAdvice(hiveID, uid)
        },
        hiveFrameSideFile: async (_, {frameSideId}, {uid}) => {
            return frameSideModel.getLastestByFrameSideId(frameSideId, uid)
        },
        frameConditions: async (_, {frameSideId}, {uid}) => {
            return frameConditionsModel.getByFrameSideId(frameSideId, uid)
        },
        isFrameConditionsCheckPending: async (_, {frameSideId}, {uid}) => {
            return frameConditionsModel.isCheckPending(frameSideId, uid)
        },
        hiveFrameSideCells: async (_, {frameSideId}, {uid}, info) => {
            return frameSideCellsModel.getByFrameSideId(frameSideId, uid, getRequestedParams(info))
        },
        // Loads all frame sides for a particular past inspection
        frameSidesInspections: async (_, {frameSideIds, inspectionId}, {uid}) => {
            if (!uid) {
                logger.error('Attempt to access frameSidesInspections without uid', {frameSideIds, inspectionId})
                return []
            }
            return frameSideModel.getFrameSides(frameSideIds, inspectionId, uid)
        },
        hiveStatistics: async (_, {hiveId}, {uid}) => {
            if (!uid) {
                logger.warn('Attempt to access hiveStatistics without uid', {hiveId})
                return { workerBeeCount: 0, droneCount: 0, varroaCount: 0 }
            }
            return fileModel.getHiveStatistics(hiveId, uid)
        }
    },
    Hive: {
        files: async (hive, _, {uid}) => {
            return fileModel.getByHiveId(hive.id, uid);
        },
        beeCount: async (hive, _, {uid}) => {
            return fileModel.countAllBees(hive.id, uid);
        }
    },
    File: {
        __resolveReference: async ({id}, {uid}) => {
            return fileModel.getById(id, uid)
        },
        resizes: async ({id}, __, {uid}) => {
            return await fileResizeModel.getResizes(id, uid)
        }
    },
    FrameSide: {
        __resolveReference: async ({id}, {uid}) => {
            const isConfirmed = await frameSideModel.getQueenConfirmation(id, uid);
            return {
                __typename: 'FrameSide',
                id,
                frameSideId: id,
                isQueenConfirmed: isConfirmed ?? false
            };
        },
        
        isQueenConfirmed: async (parent, _, {uid}) => {
            const confirmationStatus = await frameSideModel.getQueenConfirmation(parent.id, uid);
            return confirmationStatus ?? false;
        },

        file: async ({id}, __, {uid}) => {
            return await fileModel.getByFrameSideId(id, uid)
        },
        cells: async (parent, __, context, info) => {
            const {uid, loaders} = context;
            let frameSideId = parent.frameSideId ? parent.frameSideId : parent.id;

            if (loaders && loaders.frameSideCellsLoader) {
                return await loaders.frameSideCellsLoader.load(String(frameSideId));
            }

            return await frameSideCellsModel.getByFrameSideId(frameSideId, uid, getRequestedParams(info));
        },

        frameSideFile: async ({id}, __, {uid}) => {
            const latestFileRel = await frameSideModel.getLastestByFrameSideId(id, uid);
            return ({
                __typename: 'FrameSideFile',
                frameSideId: id,
                fileId: latestFileRel?.file?.id
            })
        }
    },
    FrameSideInspection: {
        file: async ({frameSideId, inspectionId}, __, {uid}) => {
            return await fileModel.getByFrameSideAndInspectionId(frameSideId, inspectionId, uid)
        },
        cells: async ({frameSideId, inspectionId}, __, {uid}) => {
            return await frameSideCellsModel.getByFrameSideAndInspectionId(frameSideId, inspectionId, uid)
        },
        frameSideFile: async ({frameSideId}, __, {uid}) => {
            return ({frameSideId})
        }
    },
    FrameSideFile: {
        _resolveFileIdForCompletion: async (parent, uid) => {
            const directFileId = Number(parent?.fileId ?? parent?.file?.id);
            if (Number.isFinite(directFileId) && directFileId > 0) {
                return directFileId;
            }
            if (!uid || !parent?.frameSideId) {
                return null;
            }
            const latestFileRel = await frameSideModel.getLastestByFrameSideId(parent.frameSideId, uid);
            const fallbackFileId = Number(latestFileRel?.file?.id);
            if (Number.isFinite(fallbackFileId) && fallbackFileId > 0) {
                return fallbackFileId;
            }
            return null;
        },
        queenDetected: async (parent, _, {uid}) => {
            const presence = await frameSideModel.getQueenPresence(parent.frameSideId, uid);
            return presence === true;
        },
        isBeeDetectionComplete: async (parent, _, {uid}) => {
            const fileId = await resolvers.FrameSideFile._resolveFileIdForCompletion(parent, uid);
            if (!fileId) {
                 return false;
            }
            return jobs.isComplete(TYPE_BEES, fileId)
        },
        isCellsDetectionComplete: async (parent, _, {uid}) => {
            const fileId = await resolvers.FrameSideFile._resolveFileIdForCompletion(parent, uid);
            if (!fileId) {
                 return false;
            }
            return jobs.isComplete(TYPE_CELLS, fileId)
        },
        isQueenCupsDetectionComplete: async (parent, _, {uid}) => {
            const fileId = await resolvers.FrameSideFile._resolveFileIdForCompletion(parent, uid);
            if (!fileId) {
                 return false;
            }
            return !(await jobs.isPending(TYPE_CUPS, fileId))
        },
        isQueenDetectionComplete: async (parent, _, {uid}) => {
            const fileId = await resolvers.FrameSideFile._resolveFileIdForCompletion(parent, uid);
            if (!fileId) {
                 return false;
            }
            const isCompleteResult = await jobs.isComplete(TYPE_QUEENS, fileId);
            return isCompleteResult;
        },

        // todo add caching or dedicated column around this
        detectedBees: async (parent, _, {uid}) => {
            return frameSideModel.getDetectedBeesAndQueensFromLatestFile(parent.frameSideId, uid)
        },
        detectedVarroa: async (parent, _, {uid}) => {
            return frameSideModel.getDetectedVarroa(parent.frameSideId, uid)
        },
        detectedCells: async (parent, _, {uid}) => {
            return frameSideModel.getDetectedCells(parent.frameSideId, uid)
        },
        detectedQueenCount: async (parent, _, {uid}) => {
            return frameSideModel.getQueenCount(parent.frameSideId, uid)
        },
        varroaCount: async (parent, _, {uid}) => {
            return frameSideModel.getVarroaCount(parent.frameSideId, uid)
        },
        isVarroaDetectionComplete: async (parent, _, {uid}) => {
            const fileId = await resolvers.FrameSideFile._resolveFileIdForCompletion(parent, uid);
            if (!fileId) {
                return false;
            }
            return jobs.isComplete(TYPE_VARROA, fileId)
        },
        detectedWorkerBeeCount: async (parent, _, {uid}) => {
            return frameSideModel.getWorkerBeeCount(parent.frameSideId, uid)
        },
        detectedDroneCount: async (parent, _, {uid}) => {
            return frameSideModel.getDroneCount(parent.frameSideId, uid)
        },
        detectedDrones: async (parent, _, {uid}) => {
            return frameSideModel.getDetectedDrones(parent.frameSideId, uid)
        },
        isDroneDetectionComplete: async (parent, _, {uid}) => {
            const fileId = await resolvers.FrameSideFile._resolveFileIdForCompletion(parent, uid);
            if (!fileId) {
                 return false;
            }
            return jobs.isComplete(TYPE_DRONES, fileId)
        },
    },
    Mutation: {
        cloneFramesForInspection: async (_, {frameSideIDs, inspectionId}, {uid}) => {
            await frameSideModel.cloneFramesForInspection(frameSideIDs, inspectionId, uid);
            await frameSideCellsModel.cloneFramesForInspection(frameSideIDs, inspectionId, uid);
            await frameSideQueenCupsModel.cloneFramesForInspection(frameSideIDs, inspectionId, uid);

            const hiveId = await frameSideModel.getHiveIdFromFrameSides(frameSideIDs, uid);

            if (hiveId) {
                try {
                    const stats = await fileModel.getHiveStatistics(hiveId, uid);

                    await sendPopulationMetrics(
                        uid,
                        hiveId,
                        stats.workerBeeCount || 0,
                        stats.droneCount || 0,
                        stats.varroaCount || 0,
                        String(inspectionId)
                    );
                } catch (error) {
                    logger.error('Failed to send population metrics', { error, hiveId, inspectionId });
                }
            }

            return true
        },
        generateHiveAdvice: async (_, {hiveID, adviceContext, langCode = 'en'}, {uid, billingPlan}) => {
            const currentPlan = String(billingPlan || '').toLowerCase();
            const allowedPlans = new Set(['starter', 'professional', 'enterprise']);

            if (!allowedPlans.has(currentPlan)) {
                logger.warn('generateHiveAdvice denied by billing plan', { uid, hiveID, billingPlan: currentPlan });
                return `<p>AI Advisor is available on Starter plan and above.</p><p>Please upgrade in Billing to generate hive advice.</p>`;
            }

            langCode = langCode.substring(0, 2)
            const question = beekeeper.generatePrompt(langCode, adviceContext)
            const answer = await beekeeper.generateHiveAdvice(question)
            await beekeeper.insert(uid, hiveID, question, answer)
            return answer
        },
        setDetectionConfidencePercents: async (_, {confidencePercents}, {uid}) => {
            if (!uid) {
                throw new Error('Authentication required');
            }
            return await detectionSettingsModel.setConfidencePercents(+uid, confidencePercents);
        },
        addFileToFrameSide: async (_, {frameSideId, fileId, hiveId}, {uid}) => {
            const normalizedFrameSideId = parseGraphQLId(frameSideId);
            const normalizedFileId = parseGraphQLId(fileId);
            const normalizedHiveId = parseGraphQLId(hiveId);

            if (normalizedFrameSideId === null || normalizedFileId === null || normalizedHiveId === null) {
                logger.error("Invalid IDs passed to addFileToFrameSide", {frameSideId, fileId, hiveId});
                throw new Error("Invalid frame side, file, or hive id");
            }

            let effectiveUid = uid ? String(uid) : null;

            if (!effectiveUid) {
                effectiveUid = await resolveFileOwnerUid(fileId);
                logger.warn("addFileToFrameSide called without uid in context; falling back to file owner", {
                    fileId,
                    normalizedFileId,
                    frameSideId: normalizedFrameSideId,
                    effectiveUid
                });
            }

            if (!effectiveUid) {
                logger.error("Unable to resolve user for addFileToFrameSide", {
                    fileId,
                    normalizedFileId,
                    frameSideId: normalizedFrameSideId
                });
                throw new Error(`Unable to resolve user for file ${fileId}`);
            }

            const effectiveUidNumber = Number(effectiveUid);
            if (!Number.isFinite(effectiveUidNumber)) {
                throw new Error(`Unable to resolve numeric user for file ${fileId}`);
            }

            await fileModel.addFrameRelation(normalizedFileId, normalizedFrameSideId, effectiveUidNumber);
            await frameSideCellsModel.addFrameCells(normalizedFileId, normalizedFrameSideId, effectiveUidNumber);

            await fileModel.addHiveRelation(normalizedFileId, normalizedHiveId, effectiveUidNumber);
            const detectionPayload = await detectionSettingsModel.getJobPayloadForUser(effectiveUidNumber);

            // Add frame-side processing jobs with priorities
            // Medium priority (3) for local AI processing
            // Low priority (5) for expensive external API calls
            await Promise.all([
                jobs.addJob(TYPE_BEES, normalizedFileId, detectionPayload, 3),
                jobs.addJob(TYPE_DRONES, normalizedFileId, detectionPayload, 3),
                jobs.addJob(TYPE_CELLS, normalizedFileId, detectionPayload, 3),
                jobs.addJob(TYPE_QUEENS, normalizedFileId, detectionPayload, 5)
            ]);

            if (isJevConfigured()) {
                await frameSideQueenCupsModel.addFrameCups(normalizedFileId, normalizedFrameSideId, effectiveUidNumber);
                await jobs.addJob(TYPE_CUPS, normalizedFileId, detectionPayload, 5);
                await jobs.addJob(TYPE_CONDITIONS, normalizedFileId, {}, 5);
            }

            return true
        },

        removeFileFromFrameSide: async (_, {frameSideId, fileId}, {uid}) => {
            if (!uid) {
                throw new Error('Authentication required');
            }

            const normalizedFrameSideId = parseGraphQLId(frameSideId);
            const normalizedFileId = parseGraphQLId(fileId);

            if (normalizedFrameSideId === null || normalizedFileId === null) {
                logger.error("Invalid IDs passed to removeFileFromFrameSide", {frameSideId, fileId});
                throw new Error("Invalid frame side or file id");
            }

            return await frameSideModel.removeFile(normalizedFrameSideId, normalizedFileId, Number(uid));
        },

        addFileToBox: async (_, {boxId, fileId, hiveId, boxType}, {uid}) => {
            await boxFileModel.addBoxRelation(fileId, boxId, uid);
            await fileModel.addHiveRelation(fileId, hiveId, uid);
            const detectionPayload = await detectionSettingsModel.getJobPayloadForUser(+uid);

            if (boxType === 'BOTTOM') {
                await jobs.addJob(TYPE_VARROA_BOTTOM, fileId, detectionPayload, 5); // Low priority for external API
            }

            return true
        },

        uploadFrameSide,
        uploadApiaryPhoto,
        uploadVoiceNote,

        filesStrokeEditMutation: async (_, {files}, {uid}) => {
            return await frameSideModel.updateStrokes(files, uid);
        },

        analyzeFrameConditions: async (_, {frameSideId}, {uid}) => {
            return frameConditionsModel.analyze(frameSideId, uid)
        },

        dismissFrameCondition: async (_, {frameSideId, type, dismissed}, {uid}) => {
            return frameConditionsModel.setDismissed(frameSideId, type, dismissed, uid)
        },

        confirmFrameSideQueen: async (_, {frameSideId, isConfirmed}, {uid}) => {
            // Call the model function which returns true on success
            const success = await frameSideModel.updateQueenConfirmation(frameSideId, isConfirmed, uid);
            // Return the boolean result, matching the updated schema
            return success;
        },

        updateFrameSideCells: async (_, {cells}, {uid}) => {
            await frameSideCellsModel.updateRelativeCells(cells, uid, cells.id);
            return true
        }
    },
    Upload: GraphQLUpload,
}

export const resolvers = wrapGraphqlResolversWithMetrics(baseResolvers);

function getRequestedParams(info: any): string[] {
    const {fields} = simplifyParsedResolveInfoFragmentWithType(
        //@ts-ignore
        parseResolveInfo(info),
        info.returnType
    );

    // collect field names
    let fieldsRequested = [];
    for (let field in fields) {
        if (field !== '__typename') {
            //@ts-ignore
            fieldsRequested.push(field?.name);
        }
    }
    return fieldsRequested;
}
