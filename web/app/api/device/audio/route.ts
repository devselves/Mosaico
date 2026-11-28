import { createAudioHandlers } from '@/lib/device/audio-routes';

// POST /api/device/audio: upload the agent's spoken reply for the device to play.
export const POST = createAudioHandlers().POST;
