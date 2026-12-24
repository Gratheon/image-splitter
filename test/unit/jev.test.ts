jest.mock('node-fetch', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('../../src/config', () => ({
  __esModule: true,
  default: { jev: { apiKey: 'test-key', url: 'https://jev.example/systemone', model: 'jev-test' } },
}));

import fetch from 'node-fetch';
import sharp from 'sharp';
import config from '../../src/config';
import { askYesNoAboutImage, isJevConfigured, prepareImage } from '../../src/models/jev';

const fetchMock = fetch as unknown as jest.Mock;
const question = { instructions: 'Is it there in `photo`?', criteria: { true: 'yes', false: 'no' } };

function image(width: number, height: number) {
  return sharp({ create: { width, height, channels: 3, background: '#aa8800' } }).png().toBuffer();
}

function reply(body: any, ok = true, status = 200) {
  fetchMock.mockResolvedValue({ ok, status, json: async () => body, text: async () => JSON.stringify(body) });
}

describe('jev client', () => {
  afterEach(() => {
    config.jev.apiKey = 'test-key';
  });

  test.each([
    ['large landscape', 4000, 3000, 1568, 1176],
    ['large portrait', 2000, 4000, 784, 1568],
    ['already fitting', 1024, 768, 1024, 768],
    ['too small', 100, 90, 280, 280],
    ['very wide', 4000, 200, 1568, 280],
  ])('fits %s image into API limits', async (_, width, height, expectedWidth, expectedHeight) => {
    const metadata = await sharp(await prepareImage(await image(width, height))).metadata();
    expect(metadata).toMatchObject({ format: 'jpeg', width: expectedWidth, height: expectedHeight });
  });

  test('sends a referenced image and returns the probability', async () => {
    reply({ answers: { answer: { type: 'noul', noul: 0.87 } } });

    await expect(askYesNoAboutImage(await image(400, 300), question)).resolves.toBe(0.87);

    const [url, options] = fetchMock.mock.calls[0];
    const body = JSON.parse(options.body);
    expect(url).toBe('https://jev.example/systemone');
    expect(options.headers).toMatchObject({
      Authorization: 'Bearer test-key',
      'TypeSafe-Danger-Zone-Images': 'true',
    });
    expect(Object.keys(body.assets)).toEqual([body.state.photo]);
    expect(body.questions.answer).toEqual({ type: 'noul', ...question });
    expect(body.model).toBe('jev-test');
  });

  test('throws on HTTP errors', async () => {
    reply({ error: 'bad image' }, false, 400);
    await expect(askYesNoAboutImage(await image(400, 300), question)).rejects.toThrow('status: 400');
  });

  test.each([[{}], [{ answers: { answer: { noul: null } } }], [{ answers: { answer: { noul: 1.5 } } }]])(
    'throws on an answer without a valid probability: %j',
    async (body) => {
      reply(body);
      await expect(askYesNoAboutImage(await image(400, 300), question)).rejects.toThrow('no valid probability');
    }
  );

  test('is configured only when an API key is set', () => {
    expect(isJevConfigured()).toBe(true);
    config.jev.apiKey = '';
    expect(isJevConfigured()).toBe(false);
  });
});
