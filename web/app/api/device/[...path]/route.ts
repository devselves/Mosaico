import { createDeviceHandlers } from '@/lib/device/client';

// /api/device/<route>: members-only proxy to the device's Lua app (docs/contracts.md section 4).
const handlers = createDeviceHandlers();
export const GET = handlers.GET;
export const POST = handlers.POST;
