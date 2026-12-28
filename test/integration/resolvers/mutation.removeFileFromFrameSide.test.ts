import { describe, expect, it, jest } from '@jest/globals';

jest.mock('graphql-upload/GraphQLUpload.mjs', () => ({
  __esModule: true,
  default: {},
}));

import { resolvers } from '../../../src/graphql/resolvers';
import fileModel from '../../../src/models/file';
import frameSideCellsModel from '../../../src/models/frameSideCells';
import frameSideQueenCupsModel from '../../../src/models/frameSideQueenCups';
import { TYPE_BEES, TYPE_CELLS, TYPE_CONDITIONS, TYPE_CUPS, TYPE_RESIZE } from '../../../src/models/jobs';
import { sql, storage } from '../../../src/models/storage';
import { insertJobForTest, nextId, registerResolverIntegrationLifecycle } from './helpers';

async function attachPhoto(uid: number, frameSideId: number, hiveId: number): Promise<number> {
  const fileId = await fileModel.insert(uid, `remove-${frameSideId}.jpg`, 'jpg', `hash-${nextId()}`, 640, 480);
  await linkPhoto(fileId, uid, frameSideId, hiveId);
  return fileId;
}

async function linkPhoto(fileId: number, uid: number, frameSideId: number, hiveId: number) {
  await fileModel.addFrameRelation(fileId, frameSideId, uid);
  await frameSideCellsModel.addFrameCells(fileId, frameSideId, uid);
  await frameSideQueenCupsModel.addFrameCups(fileId, frameSideId, uid);
  await fileModel.addHiveRelation(fileId, hiveId, uid);
}

async function countRows(fileId: number) {
  const [row] = await storage().query(sql`
    SELECT
      (SELECT COUNT(*) FROM files_frame_side_rel WHERE file_id = ${fileId})::int AS rel,
      (SELECT COUNT(*) FROM files_frame_side_cells WHERE file_id = ${fileId})::int AS cells,
      (SELECT COUNT(*) FROM files_frame_side_queen_cups WHERE file_id = ${fileId})::int AS cups,
      (SELECT COUNT(*) FROM files_hive_rel WHERE file_id = ${fileId})::int AS hive,
      (SELECT COUNT(*) FROM files WHERE id = ${fileId})::int AS files
  `);
  return row;
}

async function jobNames(fileId: number): Promise<string[]> {
  const rows = await storage().query(sql`SELECT name FROM jobs WHERE ref_id = ${fileId} ORDER BY name`);
  return rows.map((row) => row.name);
}

const remove = (frameSideId: unknown, fileId: unknown, uid?: number) =>
  resolvers.Mutation.removeFileFromFrameSide({}, { frameSideId, fileId }, { uid: uid && String(uid) });

describe('Mutation.removeFileFromFrameSide resolver (integration)', () => {
  registerResolverIntegrationLifecycle();

  it('removes the current photo with its detections and pending detection jobs', async () => {
    const [uid, frameSideId, hiveId] = [nextId(), nextId(), nextId()];
    const fileId = await attachPhoto(uid, frameSideId, hiveId);
    await insertJobForTest(TYPE_BEES, fileId, null);
    await insertJobForTest(TYPE_CUPS, fileId, null);
    await insertJobForTest(TYPE_CONDITIONS, fileId, null);
    await insertJobForTest(TYPE_RESIZE, fileId, null);
    await insertJobForTest(TYPE_CELLS, fileId, 'NOW()');

    expect(await remove(String(frameSideId), String(fileId), uid)).toBe(true);

    expect(await countRows(fileId)).toEqual({ rel: 0, cells: 0, cups: 0, hive: 0, files: 1 });
    expect(await jobNames(fileId)).toEqual([TYPE_CELLS, TYPE_RESIZE]);
    expect(await resolvers.Query.hiveFrameSideFile({}, { frameSideId }, { uid })).toBeNull();
    expect(await remove(frameSideId, fileId, uid)).toBe(false);
  });

  it('keeps photos that belong to a past inspection', async () => {
    const [uid, frameSideId, hiveId, inspectionId] = [nextId(), nextId(), nextId(), nextId()];
    const fileId = await attachPhoto(uid, frameSideId, hiveId);
    await storage().query(sql`
      UPDATE files_frame_side_rel SET inspection_id = ${inspectionId} WHERE file_id = ${fileId}
    `);

    expect(await remove(frameSideId, fileId, uid)).toBe(false);
    expect(await countRows(fileId)).toEqual({ rel: 1, cells: 1, cups: 1, hive: 1, files: 1 });
  });

  it('does not remove a photo of another user', async () => {
    const [uid, frameSideId, hiveId] = [nextId(), nextId(), nextId()];
    const fileId = await attachPhoto(uid, frameSideId, hiveId);

    expect(await remove(frameSideId, fileId, nextId())).toBe(false);
    expect(await countRows(fileId)).toEqual({ rel: 1, cells: 1, cups: 1, hive: 1, files: 1 });
  });

  it('keeps the hive link and jobs while another frame side uses the same file', async () => {
    const [uid, frameSideId, otherFrameSideId, hiveId] = [nextId(), nextId(), nextId(), nextId()];
    const fileId = await attachPhoto(uid, frameSideId, hiveId);
    await linkPhoto(fileId, uid, otherFrameSideId, hiveId);
    await insertJobForTest(TYPE_BEES, fileId, null);

    expect(await remove(frameSideId, fileId, uid)).toBe(true);
    expect(await countRows(fileId)).toEqual({ rel: 1, cells: 1, cups: 1, hive: 1, files: 1 });
    expect(await jobNames(fileId)).toEqual([TYPE_BEES]);
  });

  it('rejects unauthenticated calls and invalid ids', async () => {
    await expect(remove(1, 1)).rejects.toThrow('Authentication required');
    await expect(remove('nope', 1, nextId())).rejects.toThrow('Invalid frame side or file id');
  });
});
