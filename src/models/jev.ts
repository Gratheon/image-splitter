import { randomUUID } from 'crypto';
import fetch from 'node-fetch';
import sharp from 'sharp';

import config from '../config';

// API limits: each side 280-1568 px, PNG or JPEG only. Images outside are rejected, not resized.
const MAX_SIDE_PX = 1568;
const MIN_SIDE_PX = 280;
const REQUEST_TIMEOUT_MS = 60 * 1000;

export type YesNoQuestion = {
    instructions: string;
    criteria: { true: string; false: string };
};

export function isJevConfigured(): boolean {
    return Boolean(config.jev.apiKey);
}

export async function prepareImage(source: string | Buffer): Promise<Buffer> {
    const { data, info } = await sharp(source)
        .rotate() // apply EXIF orientation
        .resize(MAX_SIDE_PX, MAX_SIDE_PX, { fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#ffffff' })
        .jpeg({ quality: 90 })
        .toBuffer({ resolveWithObject: true });

    if (info.width >= MIN_SIDE_PX && info.height >= MIN_SIDE_PX) {
        return data;
    }

    return sharp(data)
        .resize(Math.max(info.width, MIN_SIDE_PX), Math.max(info.height, MIN_SIDE_PX), {
            fit: 'contain',
            background: '#ffffff',
        })
        .jpeg({ quality: 90 })
        .toBuffer();
}

/** Asks jev a yes/no ("noul") question about one image and returns the probability of "yes" */
export async function askYesNoAboutImage(source: string | Buffer, question: YesNoQuestion): Promise<number> {
    const image = await prepareImage(source);
    // References are matched as plain text anywhere in the request, so they have to be unique
    const imageRef = randomUUID();

    const response = await fetch(config.jev.url, {
        method: 'POST',
        timeout: REQUEST_TIMEOUT_MS,
        headers: {
            Authorization: `Bearer ${config.jev.apiKey}`,
            'Content-Type': 'application/json',
            // image input is opt-in while the vendor considers it experimental
            'TypeSafe-Danger-Zone-Images': 'true',
        },
        body: JSON.stringify({
            model: config.jev.model,
            state: { photo: imageRef },
            assets: {
                [imageRef]: { type: 'image', format: 'jpg', data_base64: image.toString('base64') },
            },
            questions: { answer: { type: 'noul', ...question } },
        }),
    });

    if (!response.ok) {
        const body = await response.text().catch(() => '');
        throw new Error(`jev request failed, status: ${response.status} ${body.slice(0, 500)}`);
    }

    const probability = (await response.json())?.answers?.answer?.noul;
    if (typeof probability !== 'number' || !(probability >= 0 && probability <= 1)) {
        throw new Error('jev returned no valid probability');
    }

    return probability;
}
