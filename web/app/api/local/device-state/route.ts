import { deviceStateGET } from '@/lib/local/summary';

// GET /api/local/device-state?since=N: the device's state from the app's shared copy (loopback + MOSAICO_LOCAL_TOKEN).
export const GET = deviceStateGET;
