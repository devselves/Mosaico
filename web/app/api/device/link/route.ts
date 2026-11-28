import { createLinkHandlers } from '@/lib/device/link';

// GET/POST/DELETE /api/device/link: link the Mosaico to the signed-in member's account.
export const { GET, POST, DELETE } = createLinkHandlers();
