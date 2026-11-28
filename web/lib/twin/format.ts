import type { EnvironmentState, FoodItem, FoodSource } from './types';

export type Row = { label: string; value: string };

const isNum = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

// The device lane owns these fields and may send any subset, or a partial
// object, so each row is shown only when its value is actually usable.
export function environmentRows(env: EnvironmentState | null | undefined): Row[] {
  if (!env) return [];
  const rows: Row[] = [];
  if (typeof env.motion?.detected === 'boolean') {
    rows.push({ label: 'Motion', value: env.motion.detected ? 'Detected' : 'None' });
  }
  if (isNum(env.light?.percent)) {
    rows.push({ label: 'Light', value: `${Math.round(env.light.percent)}%` });
  }
  if (typeof env.pose === 'string' && env.pose) {
    rows.push({ label: 'Pose', value: env.pose[0].toUpperCase() + env.pose.slice(1) });
  }
  const a = env.accel;
  if (a && isNum(a.x) && isNum(a.y) && isNum(a.z)) {
    rows.push({
      label: 'Accel',
      value: `x ${a.x.toFixed(2)} · y ${a.y.toFixed(2)} · z ${a.z.toFixed(2)} g`,
    });
  }
  if (isNum(env.heading)) {
    rows.push({ label: 'Heading', value: `${Math.round(env.heading)}°` });
  }
  if (typeof env.surface === 'string' && env.surface) {
    rows.push({ label: 'Surface', value: env.surface });
  }
  return rows;
}

const FOOD_SOURCE: Record<FoodSource, string> = {
  openfoodfacts: 'Open Food Facts',
  label: 'Label',
  manual: 'Entered by hand',
  photo: 'Photo estimate',
};

// Product data can be partial (Open Food Facts often lacks a serving size), so
// only usable values become rows. Numbers only: never "healthy" or "halal".
export function foodRows(food: FoodItem | null | undefined): Row[] {
  if (!food) return [];
  const rows: Row[] = [];
  if (isNum(food.kcalLow) && isNum(food.kcalHigh)) {
    rows.push({ label: 'Estimate', value: `${Math.round(food.kcalLow)} to ${Math.round(food.kcalHigh)} kcal` });
  } else if (isNum(food.kcalPerServing)) {
    const serving = typeof food.servingSize === 'string' && food.servingSize ? ` (${food.servingSize})` : '';
    rows.push({ label: 'Per serving', value: `${Math.round(food.kcalPerServing)} kcal${serving}` });
  }
  if (isNum(food.kcalPer100g)) {
    rows.push({ label: 'Per 100 g', value: `${Math.round(food.kcalPer100g)} kcal` });
  }
  if (typeof food.barcode === 'string' && food.barcode) {
    rows.push({ label: 'Barcode', value: food.barcode });
  }
  const source = FOOD_SOURCE[food.source as FoodSource];
  if (source) rows.push({ label: 'Source', value: source });
  return rows;
}
