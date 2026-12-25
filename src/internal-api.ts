import jwt from "jsonwebtoken";

import config from "./config/index";
import { logger } from "./logger";
import {
    copyInspectionMedia, isFramePhotoMove, isHiveMediaTransfer, isInspectionMediaCopy, moveFramePhotos, transferHiveMedia,
} from "./models/hiveTransfer";

/**
 * Returns the payload of a call signed by another service, or null.
 * WHY not the router signature: this service is public and that signature is not a secret.
 */
export function verifyServiceToken(token: unknown, action: string): any | null {
    if (typeof token !== "string") return null;
    try {
        const claims = jwt.verify(token, config.jwt.privateKey, {
            algorithms: ["HS256"],
            audience: `image-splitter/${action}`,
        }) as { exp?: number, payload?: unknown };
        return claims.exp ? claims.payload ?? null : null;
    } catch {
        return null;
    }
}

const actions = {
    "transfer-hive-media": { isValid: isHiveMediaTransfer, run: transferHiveMedia },
    "copy-inspection-media": { isValid: isInspectionMediaCopy, run: copyInspectionMedia },
    "move-frame-photos": { isValid: isFramePhotoMove, run: moveFramePhotos },
};

export function registerInternalApi(app) {
    for (const [action, { isValid, run }] of Object.entries(actions)) {
        // 5 MB: the token lists every frame side of the hive
        app.post(`/internal/${action}`, { bodyLimit: 5 * 1024 * 1024 }, async (request, reply) => {
            const payload = verifyServiceToken(request.body?.token, action);
            if (!payload) {
                return reply.code(403).send({ code: "FORBIDDEN" });
            }
            if (!isValid(payload)) {
                return reply.code(400).send({ code: "BAD_REQUEST" });
            }
            try {
                await (run as (payload: unknown) => Promise<void>)(payload);
            } catch (error) {
                logger.error("Failed to hand over media", { action, error, hiveId: payload.hiveId });
                return reply.code(500).send({ code: "INTERNAL_ERROR" });
            }
            logger.info("Handed over media", { action, hiveId: payload.hiveId });
            return { ok: true };
        });
    }
}
