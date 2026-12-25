jest.mock('../../src/models/storage', () => ({ storage: jest.fn() }));

import jwt from 'jsonwebtoken';

import config from '../../src/config/index';
import { verifyServiceToken } from '../../src/internal-api';
import { isHiveMediaTransfer } from '../../src/models/hiveTransfer';

const ACTION = 'transfer-hive-media';
const payload = { fromUserId: 1, toUserId: 2, hiveId: 3, frameSideIds: [4], boxIds: [] };

function signToken(claims = {}, key = config.jwt.privateKey, options: jwt.SignOptions = { expiresIn: 60 }) {
    return jwt.sign({ aud: `image-splitter/${ACTION}`, payload, ...claims }, key, options);
}

describe('internal api', () => {
    test('accepts a call signed for this action', () => {
        expect(verifyServiceToken(signToken(), ACTION)).toEqual(payload);
    });

    test.each([
        ['missing token', undefined],
        ['foreign key', signToken({}, 'other-key')],
        ['another action', signToken({ aud: 'image-splitter/other' })],
        ['user session', jwt.sign({ user_id: 1 }, config.jwt.privateKey)],
        ['expired', signToken({}, config.jwt.privateKey, { expiresIn: -5 })],
        ['no expiration', signToken({}, config.jwt.privateKey, {})],
    ])('rejects: %s', (_, token) => {
        expect(verifyServiceToken(token, ACTION)).toBeNull();
    });

    test('validates ids', () => {
        expect(isHiveMediaTransfer(payload)).toBe(true);
        expect(isHiveMediaTransfer({ ...payload, toUserId: '2' })).toBe(false);
        expect(isHiveMediaTransfer({ ...payload, boxIds: [0] })).toBe(false);
        expect(isHiveMediaTransfer(null)).toBe(false);
    });
});
