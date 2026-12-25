import fs from 'fs';

import { afterAll, beforeEach, describe, expect, it, jest } from '@jest/globals';

jest.mock('node-fetch', () => jest.fn());
jest.mock('../../../src/workers/common/downloadFile', () => ({
  downloadS3FileToLocalTmp: jest.fn(),
}));

import fetch from 'node-fetch';

import fileModel from '../../../src/models/file';
import frameSideModel from '../../../src/models/frameSide';
import frameSideCellsModel from '../../../src/models/frameSideCells';
import { sql, storage } from '../../../src/models/storage';
import { publisher } from '../../../src/redisPubSub';
import { analyzeCells } from '../../../src/workers/detectCells';
import { analyzeQueens } from '../../../src/workers/detectQueens';
import { nextId, registerResolverIntegrationLifecycle } from '../resolvers/helpers';

async function addPhoto(uid: number, hiveId: number, frameSideId: number): Promise<number> {
  const fileId = await fileModel.insert(uid, `late-${nextId()}.jpg`, 'jpg', `hash-${nextId()}`, 1000, 500);
  await fileModel.addHiveRelation(fileId, hiveId, uid);
  await fileModel.addFrameRelation(fileId, frameSideId, uid);
  await frameSideCellsModel.addFrameCells(fileId, frameSideId, uid);
  return fileId;
}

function mockModelResponse(result: unknown[]) {
  (fetch as unknown as jest.Mock<any>).mockResolvedValue({ ok: true, json: async () => ({ result }) });
}

describe('analysis that ends after the inspection is completed (integration)', () => {
  registerResolverIntegrationLifecycle();

  let uid: number, hiveId: number, frameSideId: number, inspectionId: number;
  let archivedFileId: number, currentFileId: number;
  let publish: any;

  beforeEach(async () => {
    [uid, hiveId, frameSideId, inspectionId] = [nextId(), nextId(), nextId(), nextId()];
    archivedFileId = await addPhoto(uid, hiveId, frameSideId);
    await frameSideModel.cloneFramesForInspection([frameSideId], inspectionId, uid);
    await frameSideCellsModel.cloneFramesForInspection([frameSideId], inspectionId, uid);
    currentFileId = await addPhoto(uid, hiveId, frameSideId);
    publish = jest.spyOn(publisher(), 'publish').mockResolvedValue(1);
  });

  afterAll(() => publisher().disconnect());

  it('saves cells to the inspection without touching or notifying the current state', async () => {
    jest.spyOn(fs, 'readFileSync').mockReturnValue(Buffer.from('image') as any);
    mockModelResponse([[500, 250, 100, 2, 0, 0.9]]);

    await analyzeCells(archivedFileId, {});

    const archived = await frameSideCellsModel.getByFrameSideAndInspectionId(frameSideId, inspectionId, uid);
    const current = await frameSideCellsModel.getByFrameSideId(frameSideId, uid, []);
    expect(archived?.honeyPercent).toBe(100);
    expect(current?.honeyPercent).toBeNull();
    expect(publish).not.toHaveBeenCalled();
  });

  it('saves queens to the analysed photo and notifies only about the current one', async () => {
    mockModelResponse([{ class_id: 0, confidence: 0.9, box: [100, 100, 200, 200] }]);
    const cut: any = { x: 0, y: 0, left: 0, top: 0, width: 1000, height: 500, maxCutsX: 1, maxCutsY: 1 };
    const photo: any = { frame_side_id: frameSideId, user_id: uid, filename: 'q.jpg', width: 1000, height: 500 };
    const queenCounts = async () => {
      const rows = await storage().query(sql`
        SELECT file_id, queen_count, is_queen_confirmed FROM files_frame_side_rel WHERE frame_side_id = ${frameSideId}`);
      return Object.fromEntries(rows.map((row: any) => [row.file_id, [row.queen_count, row.is_queen_confirmed]]));
    };

    await analyzeQueens(Buffer.from('image'), cut, { ...photo, file_id: archivedFileId }, 0.5);
    expect(await queenCounts()).toEqual({ [archivedFileId]: [1, true], [currentFileId]: [null, false] });
    expect(publish).not.toHaveBeenCalled();

    await analyzeQueens(Buffer.from('image'), cut, { ...photo, file_id: currentFileId }, 0.5);
    expect(await queenCounts()).toEqual({ [archivedFileId]: [1, true], [currentFileId]: [1, true] });
    expect(publish).toHaveBeenCalledTimes(1);
  });
});
