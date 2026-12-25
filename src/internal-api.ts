import jwt from "jsonwebtoken";

import config from "./config/index";
import { logger } from "./logger";
import { isHiveMediaTransfer, transferHiveMedia } from "./models/hiveTransfer";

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

export function registerInternalApi(app) {
    // 5 MB: the token lists every frame side of the hive
    app.post("/internal/transfer-hive-media", { bodyLimit: 5 * 1024 * 1024 }, async (request, reply) => {
        const payload = verifyServiceToken(request.body?.token, "transfer-hive-media");
        if (!payload) {
            return reply.code(403).send({ code: "FORBIDDEN" });
        }
        if (!isHiveMediaTransfer(payload)) {
            return reply.code(400).send({ code: "BAD_REQUEST" });
        }
        try {
            await transferHiveMedia(payload);
        } catch (error) {
            logger.error("Failed to transfer hive media", { error, hiveId: payload.hiveId });
            return reply.code(500).send({ code: "INTERNAL_ERROR" });
        }
        logger.info("Transferred hive media", { hiveId: payload.hiveId });
        return { ok: true };
    });
}
