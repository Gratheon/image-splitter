jest.mock('../../src/logger');
jest.mock('../../src/models/jev', () => ({ askYesNoAboutImage: jest.fn(), isJevConfigured: jest.fn() }));
jest.mock('../../src/models/frameSideQueenCups', () => ({
  __esModule: true,
  default: { getQueenCupsByFileId: jest.fn(), updateDetectedQueenCups: jest.fn() },
}));
jest.mock('../../src/models/frameSide', () => ({ __esModule: true, default: { isArchived: jest.fn() } }));
jest.mock('../../src/workers/common/downloadFile', () => ({ downloadS3FileToLocalTmp: jest.fn() }));
jest.mock('../../src/redisPubSub', () => ({
  generateChannelName: (...parts) => parts.join('.'),
  publisher: jest.fn(),
}));

import { askYesNoAboutImage, isJevConfigured } from '../../src/models/jev';
import frameSideModel from '../../src/models/frameSide';
import frameSideQueenCupsModel from '../../src/models/frameSideQueenCups';
import { publisher } from '../../src/redisPubSub';
import { classifyQueenCups } from '../../src/workers/classifyQueenCups';

describe('classifyQueenCups', () => {
  const publish = jest.fn();

  beforeEach(() => {
    (isJevConfigured as jest.Mock).mockReturnValue(true);
    (frameSideModel.isArchived as jest.Mock).mockResolvedValue(false);
    (publisher as jest.Mock).mockReturnValue({ publish });
    (frameSideQueenCupsModel.getQueenCupsByFileId as jest.Mock).mockResolvedValue({
      file_id: 7, frame_side_id: 8, user_id: 9, localFilePath: '/tmp/frame.jpg',
    });
  });

  test.each([
    ['above the default threshold', 0.934, {}, [{ n: '10', c: 0.93 }]],
    ['exactly at the threshold', 0.6, {}, [{ n: '10', c: 0.6 }]],
    ['below the default threshold', 0.59, {}, []],
    ['below the user threshold', 0.85, { detectionThresholds: { queenCups: 0.9 } }, []],
  ])('stores and publishes the result when probability is %s', async (_, probability, payload, expected) => {
    (askYesNoAboutImage as jest.Mock).mockResolvedValue(probability);

    await classifyQueenCups(7, payload);

    expect(frameSideQueenCupsModel.updateDetectedQueenCups).toHaveBeenCalledWith(expected, 7, 8);
    expect(publish).toHaveBeenCalledWith(
      '9.frame_side.8.queen_cups_detected',
      JSON.stringify({ delta: expected, isQueenCupsDetectionComplete: true })
    );
  });

  test('saves but does not publish the result of an archived photo', async () => {
    (frameSideModel.isArchived as jest.Mock).mockResolvedValue(true);
    (askYesNoAboutImage as jest.Mock).mockResolvedValue(0.9);

    await classifyQueenCups(7, {});

    expect(frameSideQueenCupsModel.updateDetectedQueenCups).toHaveBeenCalledWith([{ n: '10', c: 0.9 }], 7, 8);
    expect(publish).not.toHaveBeenCalled();
  });

  test('does nothing without an API key', async () => {
    (isJevConfigured as jest.Mock).mockReturnValue(false);
    await classifyQueenCups(7, {});
    expect(askYesNoAboutImage).not.toHaveBeenCalled();
    expect(frameSideQueenCupsModel.updateDetectedQueenCups).not.toHaveBeenCalled();
  });

  test('fails when the file is unknown', async () => {
    (frameSideQueenCupsModel.getQueenCupsByFileId as jest.Mock).mockResolvedValue(null);
    await expect(classifyQueenCups(7, {})).rejects.toThrow('file_id 7 not found');
  });
});
