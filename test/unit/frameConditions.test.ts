jest.mock('../../src/logger');
jest.mock('../../src/models/storage', () => ({ storage: jest.fn() }));
jest.mock('../../src/models/file', () => ({ __esModule: true, default: { getUrl: () => 'http://files/frame.jpg' } }));
jest.mock('../../src/models/image', () => ({ getOriginalFileLocalPath: () => '/tmp/frame.jpg' }));
jest.mock('../../src/models/jobs', () => ({
  __esModule: true,
  default: { isPending: jest.fn() },
  TYPE_CONDITIONS: 'conditions',
}));
jest.mock('../../src/models/jev', () => ({ askYesNoQuestionsAboutImage: jest.fn(), isJevConfigured: jest.fn() }));
jest.mock('../../src/workers/common/downloadFile', () => ({ downloadS3FileToLocalTmp: jest.fn() }));

import frameConditions from '../../src/models/frameConditions';
import { askYesNoQuestionsAboutImage, isJevConfigured } from '../../src/models/jev';
import jobs from '../../src/models/jobs';
import { checkFrameConditions } from '../../src/workers/checkFrameConditions';
import { storage } from '../../src/models/storage';

const query = jest.fn();
const ask = askYesNoQuestionsAboutImage as jest.Mock;

describe('frame conditions', () => {
  beforeEach(() => {
    query.mockReset();
    ask.mockReset();
    (storage as jest.Mock).mockReturnValue({ query });
    (isJevConfigured as jest.Mock).mockReturnValue(true);
  });

  test('asks all questions at once, applies a threshold per condition and stores the result', async () => {
    query.mockResolvedValueOnce([{ file_id: 7, user_id: 9, conditions: null }]).mockResolvedValueOnce([]);
    ask.mockResolvedValue({ waxMoth: 0.934, spottyBrood: 0.75, droneBrood: 0.6 });

    await expect(frameConditions.analyze(8, 9)).resolves.toEqual([
      { type: 'waxMoth', probability: 0.93, detected: true, dismissed: false },
      { type: 'spottyBrood', probability: 0.75, detected: false, dismissed: false },
      { type: 'droneBrood', probability: 0.6, detected: true, dismissed: false },
    ]);
    expect(Object.keys(ask.mock.calls[0][1])).toEqual(['waxMoth', 'spottyBrood', 'droneBrood']);
    expect(query).toHaveBeenCalledTimes(2);
  });

  test('does not pay twice for the same photo', async () => {
    query.mockResolvedValue([{ file_id: 7, user_id: 9, conditions: [{ type: 'waxMoth', probability: 0.9 }] }]);
    await expect(frameConditions.analyze(8, 9)).resolves.toEqual([{ type: 'waxMoth', probability: 0.9, detected: true, dismissed: false }]);
    expect(ask).not.toHaveBeenCalled();
  });

  test('returns null for a photo that was not checked', async () => {
    query.mockResolvedValue([{ file_id: 7, user_id: 9, conditions: null }]);
    await expect(frameConditions.getByFrameSideId(8, 9)).resolves.toBeNull();
  });

  test('checks an uploaded photo by file id and stores the result', async () => {
    query.mockResolvedValueOnce([{ file_id: 7, user_id: 9 }]).mockResolvedValueOnce([]);
    ask.mockResolvedValue({ waxMoth: 0.934 });
    await checkFrameConditions(7);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledTimes(2);
  });

  test('skips a removed or already checked photo and a missing API key', async () => {
    query.mockResolvedValueOnce([]);
    await checkFrameConditions(7);
    (isJevConfigured as jest.Mock).mockReturnValue(false);
    await checkFrameConditions(7);
    expect(query).toHaveBeenCalledTimes(1);
    expect(ask).not.toHaveBeenCalled();
  });

  test('reports a pending check only for an existing photo', async () => {
    (jobs.isPending as jest.Mock).mockResolvedValue(true);
    query.mockResolvedValueOnce([{ file_id: 7, user_id: 9 }]).mockResolvedValueOnce([]);
    await expect(frameConditions.isCheckPending(8, 9)).resolves.toBe(true);
    expect(jobs.isPending).toHaveBeenCalledWith('conditions', 7);
    await expect(frameConditions.isCheckPending(8, 9)).resolves.toBe(false);
  });

  test('fails without a photo or an API key', async () => {
    query.mockResolvedValueOnce([]);
    await expect(frameConditions.analyze(8, 9)).rejects.toThrow('no photo');
    query.mockResolvedValueOnce([{ file_id: 7, user_id: 9, conditions: null }]);
    (isJevConfigured as jest.Mock).mockReturnValue(false);
    await expect(frameConditions.analyze(8, 9)).rejects.toThrow('not available');
    expect(ask).not.toHaveBeenCalled();
  });
});
