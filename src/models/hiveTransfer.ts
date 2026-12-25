import { sql } from "@databases/pg";

import { storage } from "./storage";

export type HiveMediaTransfer = {
    fromUserId: number
    toUserId: number
    hiveId: number
    frameSideIds: number[]
    boxIds: number[]
}

const isId = (value: unknown): value is number => Number.isInteger(value) && (value as number) > 0;
const isIdList = (value: unknown): value is number[] => Array.isArray(value) && value.every(isId);

export function isHiveMediaTransfer(value: any): value is HiveMediaTransfer {
    return Boolean(value)
        && isId(value.fromUserId) && isId(value.toUserId) && isId(value.hiveId)
        && isIdList(value.frameSideIds) && isIdList(value.boxIds);
}

/**
 * Makes another user the owner of hive photos and of everything detected on them.
 * Objects in S3 are not moved. Only rows of the previous owner are touched, so the call can be repeated.
 */
export async function transferHiveMedia({ fromUserId, toUserId, hiveId, frameSideIds, boxIds }: HiveMediaTransfer) {
    await storage().tx(async (db) => {
        // Photos follow the frames and boxes that are in the hive now. Photos made in this hive on frames
        // that were moved to another hive since then stay with the previous owner.
        const rows = await db.query(sql`
            SELECT file_id FROM files_frame_side_rel
            WHERE user_id = ${fromUserId} AND frame_side_id = ANY(${frameSideIds}::int[])
            UNION
            SELECT file_id FROM files_box_rel
            WHERE user_id = ${fromUserId} AND box_id = ANY(${boxIds}::int[])
            UNION
            SELECT h.file_id FROM files_hive_rel h
            WHERE h.user_id = ${fromUserId} AND h.hive_id = ${hiveId}
              AND NOT EXISTS (SELECT 1 FROM files_frame_side_rel f WHERE f.file_id = h.file_id)
              AND NOT EXISTS (SELECT 1 FROM files_box_rel b WHERE b.file_id = h.file_id)`);
        const fileIds = rows.map((row) => row.file_id);

        await db.query(sql`
            UPDATE files SET storage_user_id = COALESCE(storage_user_id, user_id), user_id = ${toUserId}
            WHERE user_id = ${fromUserId} AND id = ANY(${fileIds}::int[])`);

        for (const table of [
            sql`files_hive_rel`,
            sql`files_box_rel`,
            sql`files_frame_side_rel`,
            sql`files_frame_side_cells`,
            sql`files_frame_side_queen_cups`,
            sql`varroa_bottom_detections`,
        ]) {
            await db.query(sql`
                UPDATE ${table} SET user_id = ${toUserId}
                WHERE user_id = ${fromUserId} AND file_id = ANY(${fileIds}::int[])`);
        }

        await db.query(sql`
            UPDATE hive_advice SET user_id = ${toUserId}
            WHERE user_id = ${fromUserId} AND hive_id = ${hiveId}`);
    });
}
