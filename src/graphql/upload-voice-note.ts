import crypto from 'crypto';
import { GraphQLError } from 'graphql';

import { logger } from '../logger';
import { uploadBuffer } from '../models/s3';
import { isTranscriptionConfigured, transcribeWav } from '../models/transcription';

// The web-app records 16 kHz mono 16-bit WAV: about 5 minutes fit into the limit
const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024;
const WAV_HEADER_BYTES = 44;

function fail(message: string, code: string): never {
    throw new GraphQLError(message, { extensions: { code } });
}

async function readWav(stream: AsyncIterable<Buffer>): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let size = 0;

    for await (const chunk of stream) {
        size += chunk.length;
        if (size > MAX_FILE_SIZE_BYTES) {
            fail('Voice note is too large', 'BAD_USER_INPUT');
        }
        chunks.push(chunk);
    }

    const audio = Buffer.concat(chunks);
    const isWav = audio.length > WAV_HEADER_BYTES
        && audio.toString('latin1', 0, 4) === 'RIFF'
        && audio.toString('latin1', 8, 12) === 'WAVE';
    if (!isWav) {
        fail('Voice note must be a WAV file', 'BAD_USER_INPUT');
    }
    return audio;
}

/**
 * Stores a voice note and transcribes it. The recording matters more than its text:
 * when transcription fails the note is still saved, with a null transcript.
 */
export default async function uploadVoiceNote(_, { file, langCode }, { uid }) {
    if (!uid) {
        fail('Authentication required', 'UNAUTHENTICATED');
    }

    const { createReadStream } = await file;
    const audio = await readWav(createReadStream());
    const hash = crypto.createHash('sha256').update(audio).digest('hex');
    const url = await uploadBuffer(audio, `${uid}/voice-notes/${hash}.wav`, 'audio/wav');

    let transcript: string | null = null;
    if (isTranscriptionConfigured()) {
        try {
            transcript = await transcribeWav(audio, langCode);
        } catch (error) {
            logger.errorEnriched('Failed to transcribe a voice note', error);
        }
    } else {
        logger.warn('Voice note is not transcribed: Gemini API key is missing');
    }

    return { url, transcript };
}
