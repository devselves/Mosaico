import { createAudioHandlers } from '@/lib/device/audio-routes';

// GET /api/device/audio/<id>.mp3 (or .wav): the reply the device fetches (no session; unguessable id, 5 min).
export const GET = createAudioHandlers().GET;
