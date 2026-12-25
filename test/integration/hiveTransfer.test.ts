import { describe, expect, it } from '@jest/globals';

import fileModel from '../../src/models/file';
import { transferHiveMedia } from '../../src/models/hiveTransfer';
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
