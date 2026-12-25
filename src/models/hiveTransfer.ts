import { sql } from "@databases/pg";

import { storage } from "./storage";

export type HiveMediaTransfer = {
    fromUserId: number
    toUserId: number
    hiveId: number
    frameSideIds: number[]
    boxIds: number[]
    /** Absent in transfers accepted before this field was added */
    inspectionIds?: number[]
}

export type InspectionMediaCopy = {
    fromUserId: number
    toUserId: number
    /** New hive of the new owner */
    hiveId: number
    inspectionCopies: { fromId: number, toId: number }[]
}

export type FramePhotoMove = {
    userId: number
    /** Hive where the frames are now */
    hiveId: number
    frameSideIds: number[]
}

// First key of the advisory lock, the second one is the hive. Not used elsewhere in this database.
const COPY_LOCK = 1671;

const isId = (value: unknown): value is number => Number.isInteger(value) && (value as number) > 0;
const isIdList = (value: unknown): value is number[] => Array.isArray(value) && value.every(isId);

export function isHiveMediaTransfer(value: any): value is HiveMediaTransfer {
    return Boolean(value)
        && isId(value.fromUserId) && isId(value.toUserId) && isId(value.hiveId)
        && isIdList(value.frameSideIds) && isIdList(value.boxIds)
        && (value.inspectionIds === undefined || isIdList(value.inspectionIds));
}

export function isInspectionMediaCopy(value: any): value is InspectionMediaCopy {
    return Boolean(value)
        && isId(value.fromUserId) && isId(value.toUserId) && isId(value.hiveId)
        && Array.isArray(value.inspectionCopies)
        && value.inspectionCopies.every((copy) => isId(copy?.fromId) && isId(copy?.toId));
}

export function isFramePhotoMove(value: any): value is FramePhotoMove {
    return Boolean(value) && isId(value.userId) && isId(value.hiveId) && isIdList(value.frameSideIds);
}

/**
 * Moves current photos of frames to the hive where the frames are now, so bees on them are counted there.
 * Photos of past inspections stay in the hive that was inspected. The call can be repeated.
 */
export async function moveFramePhotos({ userId, hiveId, frameSideIds }: FramePhotoMove) {
    await storage().tx(async (db) => {
        const rows = await db.query(sql`
            SELECT DISTINCT file_id FROM files_frame_side_rel
            WHERE user_id = ${userId} AND inspection_id IS NULL AND frame_side_id = ANY(${frameSideIds}::int[])`);
        const fileIds = rows.map((row) => row.file_id);

        await db.query(sql`
            INSERT INTO files_hive_rel (hive_id, file_id, user_id)
            SELECT ${hiveId}::int, file_id, ${userId}::int FROM unnest(${fileIds}::int[]) AS f(file_id)
            ON CONFLICT DO NOTHING`);
        await db.query(sql`
            DELETE FROM files_hive_rel
            WHERE user_id = ${userId} AND hive_id <> ${hiveId} AND file_id = ANY(${fileIds}::int[])`);
    });
}

/**
 * Makes another user the owner of hive photos and of everything detected on them.
 * Objects in S3 are not moved. Only rows of the previous owner are touched, so the call can be repeated.
 */
export async function transferHiveMedia({ fromUserId, toUserId, hiveId, frameSideIds, boxIds, inspectionIds = [] }: HiveMediaTransfer) {
    await storage().tx(async (db) => {
        // Photos follow the frames and boxes that are in the hive now. Photos made in this hive on frames
        // that were moved to another hive since then stay with the previous owner, unless they belong to
        // an inspection of this hive. Copied inspections always refer to frames of another hive.
        const rows = await db.query(sql`
            SELECT file_id FROM files_frame_side_rel
            WHERE user_id = ${fromUserId} AND frame_side_id = ANY(${frameSideIds}::int[])
            UNION
            SELECT file_id FROM files_frame_side_rel
            WHERE user_id = ${fromUserId} AND inspection_id = ANY(${inspectionIds}::int[])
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

/**
 * Gives another user copies of inspection photos with everything detected on them, the originals stay as they are.
 * WHY new rows: a photo has one owner, and both sides must be able to transfer their photos further.
 * The S3 object is shared through storage_user_id: this service never deletes or overwrites uploaded objects.
 */
export async function copyInspectionMedia({ fromUserId, toUserId, hiveId, inspectionCopies }: InspectionMediaCopy) {
    const fromIds = inspectionCopies.map((copy) => copy.fromId);
    const toIds = inspectionCopies.map((copy) => copy.toId);

    await storage().tx(async (db) => {
        // A retry can start while the first call is still running
        await db.query(sql`SELECT pg_advisory_xact_lock(${COPY_LOCK}::int, ${hiveId}::int)`);

        const files = await db.query(sql`
            SELECT file_id, from_id, to_id, nextval(pg_get_serial_sequence('files', 'id'))::int AS new_file_id
            FROM (
                SELECT DISTINCT r.file_id, i.from_id, i.to_id
                FROM unnest(${fromIds}::int[], ${toIds}::int[]) AS i(from_id, to_id)
                INNER JOIN files_frame_side_rel r ON r.inspection_id = i.from_id AND r.user_id = ${fromUserId}
                INNER JOIN files f ON f.id = r.file_id AND f.user_id = ${fromUserId}
                WHERE NOT EXISTS (
                    SELECT 1 FROM files_frame_side_rel done
                    WHERE done.inspection_id = i.to_id AND done.user_id = ${toUserId})
            ) source`);
        if (files.length === 0) return;

        const copies = sql`unnest(
            ${files.map((file) => file.file_id)}::int[],
            ${files.map((file) => file.new_file_id)}::int[],
            ${files.map((file) => file.from_id)}::int[],
            ${files.map((file) => file.to_id)}::int[]
        ) AS c(file_id, new_file_id, from_id, to_id)`;

        await db.query(sql`
            INSERT INTO files (id, user_id, storage_user_id, hash, ext, filename, width, height, url_version)
            SELECT c.new_file_id, ${toUserId}::int, COALESCE(f.storage_user_id, f.user_id),
                f.hash, f.ext, f.filename, f.width, f.height, f.url_version
            FROM ${copies} INNER JOIN files f ON f.id = c.file_id`);
        await db.query(sql`
            INSERT INTO files_resized (file_id, max_dimension_px)
            SELECT c.new_file_id, r.max_dimension_px
            FROM ${copies} INNER JOIN files_resized r ON r.file_id = c.file_id`);
        await db.query(sql`
            INSERT INTO files_hive_rel (hive_id, file_id, user_id)
            SELECT ${hiveId}::int, c.new_file_id, ${toUserId}::int FROM ${copies}`);

        for (const [table, columns] of [
            [sql`files_frame_side_rel`, sql`"strokeHistory", added_time, worker_bee_count, drone_count, queen_count,
                varroa_count, detected_bees, detected_drones, detected_varroa, detected_queens, queen_detected,
                is_queen_confirmed, conditions`],
            [sql`files_frame_side_cells`, sql`cells, honey_cell_count, brood_cell_count, egg_cell_count,
                capped_brood_cell_count, pollen_cell_count, nectar_cell_count, drone_brood_cell_count, empty_cell_count,
                added_time, brood, capped_brood, eggs, nectar, drone_brood, pollen, honey`],
            [sql`files_frame_side_queen_cups`, sql`cups, added_time`],
        ]) {
            await db.query(sql`
                INSERT INTO ${table} (frame_side_id, file_id, user_id, inspection_id, ${columns})
                SELECT t.frame_side_id, c.new_file_id, ${toUserId}::int, c.to_id, ${columns}
                FROM ${copies}
                INNER JOIN ${table} t ON t.file_id = c.file_id AND t.inspection_id = c.from_id AND t.user_id = ${fromUserId}`);
        }
    });
}
