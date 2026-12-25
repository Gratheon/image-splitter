import { describe, expect, it } from '@jest/globals';

import fileModel from '../../src/models/file';
import fileResizeModel from '../../src/models/fileResize';
import frameSideModel from '../../src/models/frameSide';
import frameSideCellsModel from '../../src/models/frameSideCells';
import { copyInspectionMedia, moveFramePhotos, transferHiveMedia } from '../../src/models/hiveTransfer';
import { sql, storage } from '../../src/models/storage';
import { nextId, registerResolverIntegrationLifecycle } from './resolvers/helpers';

async function insertFile(uid: number, hiveId: number, relation: { frameSideId?: number, boxId?: number } = {}) {
  const hash = `hash-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const fileId = await fileModel.insert(uid, 'photo.jpg', 'jpg', hash, 800, 600);
  await fileModel.addHiveRelation(fileId, hiveId, uid);
  if (relation.frameSideId) {
    await storage().query(sql`
      INSERT INTO files_frame_side_rel (file_id, frame_side_id, user_id) VALUES (${fileId}, ${relation.frameSideId}, ${uid})`);
  }
  if (relation.boxId) {
    await storage().query(sql`
      INSERT INTO files_box_rel (file_id, box_id, user_id) VALUES (${fileId}, ${relation.boxId}, ${uid})`);
  }
  return fileId;
}

async function ownersOf(fileId: number) {
  const [file] = await storage().query(sql`SELECT user_id, storage_user_id FROM files WHERE id = ${fileId}`);
  return [file.user_id, file.storage_user_id];
}

describe('transferHiveMedia (integration)', () => {
  registerResolverIntegrationLifecycle();

  it('hands over photos of the hive and keeps their storage folder', async () => {
    const [fromUserId, toUserId, strangerId, hiveId, otherHiveId, frameSideId, movedFrameSideId, boxId] =
      Array.from({ length: 8 }, nextId);

    const framePhoto = await insertFile(fromUserId, hiveId, { frameSideId });
    const boxPhoto = await insertFile(fromUserId, hiveId, { boxId });
    const hivePhoto = await insertFile(fromUserId, hiveId);
    const movedFramePhoto = await insertFile(fromUserId, hiveId, { frameSideId: movedFrameSideId });
    const otherHivePhoto = await insertFile(fromUserId, otherHiveId);
    const strangerPhoto = await insertFile(strangerId, hiveId, { frameSideId });

    const transfer = { fromUserId, toUserId, hiveId, frameSideIds: [frameSideId], boxIds: [boxId] };
    await transferHiveMedia(transfer);
    await transferHiveMedia(transfer); // retries must be harmless

    for (const id of [framePhoto, boxPhoto, hivePhoto]) {
      expect(await ownersOf(id)).toEqual([toUserId, fromUserId]);
    }
    for (const id of [movedFramePhoto, otherHivePhoto]) {
      expect(await ownersOf(id)).toEqual([fromUserId, null]);
    }
    expect(await ownersOf(strangerPhoto)).toEqual([strangerId, null]);

    const received = await fileModel.getById(framePhoto, toUserId);
    expect(fileModel.getUrl(received)).toContain(`/${fromUserId}/`);
    expect(await fileModel.getById(framePhoto, fromUserId)).toBeFalsy();

    const relations = await storage().query(sql`
      SELECT user_id FROM files_frame_side_rel WHERE file_id = ${framePhoto}
      UNION ALL SELECT user_id FROM files_box_rel WHERE file_id = ${boxPhoto}
      UNION ALL SELECT user_id FROM files_hive_rel WHERE file_id = ${hivePhoto}`);
    expect(relations.map((row) => row.user_id)).toEqual([toUserId, toUserId, toUserId]);
  });

  it('keeps the first storage folder when the hive is transferred again', async () => {
    const [first, second, third, hiveId] = Array.from({ length: 4 }, nextId);
    const photo = await insertFile(first, hiveId);
    const media = { hiveId, frameSideIds: [], boxIds: [] };

    await transferHiveMedia({ ...media, fromUserId: first, toUserId: second });
    await transferHiveMedia({ ...media, fromUserId: second, toUserId: third });

    expect(await ownersOf(photo)).toEqual([third, first]);
  });
});

describe('moveFramePhotos (integration)', () => {
  registerResolverIntegrationLifecycle();

  it('counts bees in the hive where the frames are now', async () => {
    const [uid, strangerId, parentHiveId, newHiveId, movedSideId, keptSideId, inspectionId] =
      Array.from({ length: 7 }, nextId);
    const addPhoto = async (owner: number, frameSideId: number, bees: number, inspection: number | null = null) => {
      const fileId = await insertFile(owner, parentHiveId, { frameSideId });
      await storage().query(sql`
        UPDATE files_frame_side_rel
        SET worker_bee_count = ${bees}, drone_count = 0, queen_count = 0, inspection_id = ${inspection}
        WHERE file_id = ${fileId}`);
      return fileId;
    };
    await addPhoto(uid, movedSideId, 30);
    await addPhoto(uid, keptSideId, 100);
    const archivedPhoto = await addPhoto(uid, movedSideId, 7, inspectionId);
    await addPhoto(strangerId, movedSideId, 5);
    const beesIn = async (hiveId: number, owner = uid) => Number(await fileModel.countAllBees(hiveId, owner));
    expect(await beesIn(parentHiveId)).toBe(130);

    const move = { userId: uid, hiveId: newHiveId, frameSideIds: [movedSideId] };
    await moveFramePhotos(move);
    await moveFramePhotos(move); // retries must be harmless

    expect(await beesIn(parentHiveId)).toBe(100);
    expect(await beesIn(newHiveId)).toBe(30);
    expect(await beesIn(parentHiveId, strangerId)).toBe(5);
    const archived = await storage().query(sql`SELECT hive_id FROM files_hive_rel WHERE file_id = ${archivedPhoto}`);
    expect(archived).toEqual([{ hive_id: parentHiveId }]);
  });
});

describe('copyInspectionMedia (integration)', () => {
  registerResolverIntegrationLifecycle();

  async function archive(fileId: number, frameSideId: number, uid: number, inspectionId: number) {
    await storage().query(sql`
      UPDATE files_frame_side_rel SET worker_bee_count = 42, detected_bees = '[{"n":"0"}]'::jsonb WHERE file_id = ${fileId}`);
    await storage().query(sql`
      INSERT INTO files_frame_side_cells (file_id, frame_side_id, user_id, brood) VALUES (${fileId}, ${frameSideId}, ${uid}, 37)`);
    await storage().query(sql`
      INSERT INTO files_frame_side_queen_cups (file_id, frame_side_id, user_id, cups) VALUES (${fileId}, ${frameSideId}, ${uid}, '[1]'::jsonb)`);
    await storage().query(sql`INSERT INTO files_resized (file_id, max_dimension_px) VALUES (${fileId}, 128)`);
    for (const table of [sql`files_frame_side_rel`, sql`files_frame_side_cells`, sql`files_frame_side_queen_cups`]) {
      await storage().query(sql`UPDATE ${table} SET inspection_id = ${inspectionId} WHERE file_id = ${fileId}`);
    }
  }
  const filesOf = async (uid: number) =>
    (await storage().query(sql`SELECT id FROM files WHERE user_id = ${uid} ORDER BY id`)).map((row) => row.id);

  it('gives both owners the photos of past inspections', async () => {
    const [fromUserId, toUserId, thirdUserId, strangerId, oldHiveId, hiveId, frameSideId, fromId, toId] =
      Array.from({ length: 9 }, nextId);
    const archived = await insertFile(fromUserId, oldHiveId, { frameSideId });
    await archive(archived, frameSideId, fromUserId, fromId);
    const current = await insertFile(fromUserId, oldHiveId, { frameSideId });
    const foreign = await insertFile(strangerId, oldHiveId, { frameSideId });
    await archive(foreign, frameSideId, strangerId, fromId);

    const copy = { fromUserId, toUserId, hiveId, inspectionCopies: [{ fromId, toId }] };
    // Overlapping calls and retries must not produce duplicates
    await Promise.all([copyInspectionMedia(copy), copyInspectionMedia(copy)]);
    await copyInspectionMedia(copy);

    expect(await filesOf(fromUserId)).toEqual([archived, current]);
    const received = await filesOf(toUserId);
    expect(received).toHaveLength(1);
    expect(await ownersOf(received[0])).toEqual([toUserId, fromUserId]);

    const views = [];
    for (const [uid, inspectionId] of [[fromUserId, fromId], [toUserId, toId]]) {
      expect(await frameSideModel.getFrameSides([], inspectionId, uid)).toEqual([{ frameSideId, inspectionId }]);
      const file = await fileModel.getByFrameSideAndInspectionId(frameSideId, inspectionId, uid);
      const cells = await frameSideCellsModel.getByFrameSideAndInspectionId(frameSideId, inspectionId, uid);
      const resizes = await fileResizeModel.getResizes(file.id, uid);
      views.push([file.url, file.detected_bees, cells.broodPercent, resizes.map((resize) => resize.url)]);
    }
    expect(views[1]).toEqual(views[0]);
    expect(views[1][3]).toHaveLength(1);
    expect(await storage().query(sql`
      SELECT r.worker_bee_count, q.cups FROM files_frame_side_rel r
      INNER JOIN files_frame_side_queen_cups q ON q.file_id = r.file_id AND q.inspection_id = r.inspection_id
      WHERE r.file_id = ${received[0]}`)).toEqual([{ worker_bee_count: 42, cups: [1] }]);

    // The received hive has other frames, its copied photos are found through the inspections
    await transferHiveMedia({
      fromUserId: toUserId, toUserId: thirdUserId, hiveId, frameSideIds: [], boxIds: [], inspectionIds: [toId],
    });
    expect(await ownersOf(received[0])).toEqual([thirdUserId, fromUserId]);
    expect(await ownersOf(archived)).toEqual([fromUserId, null]);
  });
});
