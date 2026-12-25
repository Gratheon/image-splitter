import { describe, expect, it } from '@jest/globals';

jest.mock('graphql-upload/GraphQLUpload.mjs', () => ({
  __esModule: true,
  default: {},
}));
jest.mock('../../../src/workers/common/downloadFile', () => ({ downloadS3FileToLocalTmp: jest.fn() }));
jest.mock('../../../src/models/jev', () => ({
  isJevConfigured: () => true,
  askYesNoQuestionsAboutImage: jest.fn(),
}));

import { resolvers } from '../../../src/graphql/resolvers';
import fileModel from '../../../src/models/file';
import { askYesNoQuestionsAboutImage } from '../../../src/models/jev';
import { nextId, registerResolverIntegrationLifecycle } from './helpers';

const ask = askYesNoQuestionsAboutImage as jest.Mock<any>;

describe('Mutation.analyzeFrameConditions resolver (integration)', () => {
  registerResolverIntegrationLifecycle();

  it('stores the result for the owner and does not ask twice', async () => {
    const uid = nextId();
    const frameSideId = nextId();
    const hash = `hash-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const fileId = await fileModel.insert(uid, `afc-${frameSideId}.jpg`, 'jpg', hash, 640, 480);
    await fileModel.addFrameRelation(fileId, frameSideId, uid);
    ask.mockResolvedValue({ waxMoth: 0.93, droneBrood: 0.1 });

    const read = (user) => resolvers.Query.frameConditions({}, { frameSideId }, { uid: user });
    const analyze = (user) => resolvers.Mutation.analyzeFrameConditions({}, { frameSideId }, { uid: user });
    const expected = [
      { type: 'waxMoth', probability: 0.93, detected: true, dismissed: false },
      { type: 'droneBrood', probability: 0.1, detected: false, dismissed: false },
    ];

    await expect(read(uid)).resolves.toBeNull();
    await expect(analyze(uid)).resolves.toEqual(expected);
    await expect(analyze(uid)).resolves.toEqual(expected);
    await expect(read(uid)).resolves.toEqual(expected);
    expect(ask).toHaveBeenCalledTimes(1);

    const dismiss = (user, dismissed) =>
      resolvers.Mutation.dismissFrameCondition({}, { frameSideId, type: 'waxMoth', dismissed }, { uid: user });
    const dismissedResult = [{ ...expected[0], dismissed: true }, expected[1]];
    await expect(dismiss(nextId(), true)).resolves.toBeNull();
    await expect(dismiss(uid, true)).resolves.toEqual(dismissedResult);
    await expect(read(uid)).resolves.toEqual(dismissedResult);
    await expect(dismiss(uid, false)).resolves.toEqual(expected);

    await expect(read(nextId())).resolves.toBeNull();
    await expect(analyze(nextId())).rejects.toThrow('no photo');
  });
});
