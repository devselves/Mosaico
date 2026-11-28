import { createBarcodeHandler } from '@/lib/food/barcode';

// GET /api/food/barcode/<code>: Open Food Facts lookup as a FoodItem, cached (docs/contracts.md section 7).
export const GET = createBarcodeHandler();
