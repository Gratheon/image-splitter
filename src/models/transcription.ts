import fetch from 'node-fetch';

import config from '../config';

const REQUEST_TIMEOUT_MS = 60 * 1000;
// config.prod.ts replaces the whole gemini section, so the default lives here
const DEFAULT_MODEL = 'gemini-3.5-flash';

export function isTranscriptionConfigured(): boolean {
    return Boolean(config.gemini?.apiKey);
}

function getPrompt(langCode?: string | null): string {
    const hint = langCode && /^[a-z]{2}$/i.test(langCode)
        ? ` The app language of the speaker is "${langCode.toLowerCase()}", but they may speak another one.`
        : '';

    return 'Transcribe this voice note of a beekeeper inspecting a beehive. ' +
        'Write down what is said in the language that is spoken, do not translate, summarize or answer it. ' +
        'Expect beekeeping terms (queen, brood, eggs, queen cells, varroa, frames) and background noise of bees and wind.' +
        hint +
        ' If there is no intelligible speech, return an empty transcript.';
}

/** Returns the spoken text, or an empty string when there is no speech */
export async function transcribeWav(audio: Buffer, langCode?: string | null): Promise<string> {
    const model = config.gemini.transcriptionModel || process.env.GEMINI_TRANSCRIPTION_MODEL || DEFAULT_MODEL;

    const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
            method: 'POST',
            timeout: REQUEST_TIMEOUT_MS,
            headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': config.gemini.apiKey,
            },
            body: JSON.stringify({
                contents: [
                    {
                        role: 'user',
                        parts: [
                            { text: getPrompt(langCode) },
                            { inline_data: { mime_type: 'audio/wav', data: audio.toString('base64') } },
                        ],
                    },
                ],
                generationConfig: {
                    temperature: 0,
                    responseMimeType: 'application/json',
                    responseSchema: {
                        type: 'OBJECT',
                        properties: { transcript: { type: 'STRING' } },
                        required: ['transcript'],
                    },
                },
            }),
        }
    );

    if (!response.ok) {
        throw new Error(`Transcription failed, status: ${response.status}, body: ${(await response.text()).slice(0, 500)}`);
    }

    const result = await response.json();
    const text = (result?.candidates?.[0]?.content?.parts || [])
        .map((part) => part?.text || '')
        .join('');
    const transcript = JSON.parse(text)?.transcript;

    if (typeof transcript !== 'string') {
        throw new Error('Transcription response has no transcript');
    }
    return transcript.trim();
}
