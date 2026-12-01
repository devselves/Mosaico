import { MAX_BUDGET, MIN_BUDGET, klDay, setBudget } from '@/lib/diet/progress';
import { addEntry, listEntries, parseEntry, removeEntry } from '@/lib/food/log';

// What the voice agent may change, and only for the member whose call it is:
// add an item to their food log, set their daily budget, and take back the
// last item logged today. The model has no tools of its own (Claude Code runs
// with none): it answers with JSON naming the actions it wants, and this file
// checks each one against the same rules as the app's own routes before doing
// it. Anything else the model asks for is ignored.

export type AgentAction =
  | { type: 'log_food'; name: string; kcal: number; servings: number; estimate: boolean }
  | { type: 'set_budget'; dailyKcal: number }
  | { type: 'remove_last' };

const MAX_ACTIONS = 2;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** One action from the model's JSON, or null when it is not one of the three or is malformed. */
function cleanAction(v: unknown): AgentAction | null {
  if (!isObj(v)) return null;
  if (v.type === 'log_food' && typeof v.name === 'string' && v.name.trim() && typeof v.kcal === 'number') {
    const servings = typeof v.servings === 'number' ? v.servings : 1;
    return { type: 'log_food', name: v.name.trim(), kcal: v.kcal, servings, estimate: v.estimate === true };
  }
  if (v.type === 'set_budget' && typeof v.dailyKcal === 'number') return { type: 'set_budget', dailyKcal: v.dailyKcal };
  if (v.type === 'remove_last') return { type: 'remove_last' };
  return null;
}

const MAX_ASK = 160;

/**
 * The model's reply as speech plus actions. It is asked for one JSON object,
 * `{ "say": string, "actions": [...], "ask"?: string }`; a reply that is not that is spoken as
 * it is, with no actions and no question, so JSON is never read aloud and a stray answer never
 * changes anything. `ask` is a short question to speak after `say`, or empty.
 */
export function parseReply(text: string): { say: string; actions: AgentAction[]; ask: string } {
  const trimmed = text.trim();
  const match = trimmed.match(/\{[\s\S]*\}/);
  if (match) {
    try {
      const data: unknown = JSON.parse(match[0]);
      if (isObj(data) && typeof data.say === 'string' && data.say.trim()) {
        const actions = (Array.isArray(data.actions) ? data.actions : []).map(cleanAction).filter((a): a is AgentAction => a !== null);
        const ask = typeof data.ask === 'string' ? data.ask.trim().slice(0, MAX_ASK) : '';
        return { say: data.say.trim(), actions: actions.slice(0, MAX_ACTIONS), ask };
      }
    } catch {
      // Not JSON after all.
    }
    return { say: trimmed.replace(/\{[\s\S]*\}/, '').replace(/```(?:json)?/g, '').trim(), actions: [], ask: '' };
  }
  return { say: trimmed, actions: [], ask: '' };
}

export type ActionResult = { ok: boolean; note: string };

/** Does one action for the member. The note says, in words that can be spoken, what happened. */
export function runAction(member: string, action: AgentAction, now: Date): ActionResult {
  if (action.type === 'log_food') {
    const fields = parseEntry(
      {
        food: { name: action.name, source: 'manual', kcalPerServing: action.kcal / action.servings, ...(action.estimate ? { estimate: true } : {}) },
        servings: action.servings,
        kcal: action.kcal,
        source: 'manual',
      },
      now,
    );
    if (typeof fields === 'string' || action.kcal <= 0 || action.kcal > 5000) {
      return { ok: false, note: `I could not add ${action.name} to your log.` };
    }
    addEntry(member, fields);
    return { ok: true, note: `Added ${action.name}, ${action.estimate ? 'about ' : ''}${Math.round(action.kcal)} kilocalories.` };
  }
  if (action.type === 'set_budget') {
    if (!Number.isInteger(action.dailyKcal) || action.dailyKcal < MIN_BUDGET || action.dailyKcal > MAX_BUDGET) {
      return { ok: false, note: `I can only set a daily budget from ${MIN_BUDGET} to ${MAX_BUDGET} kilocalories.` };
    }
    setBudget(member, action.dailyKcal);
    return { ok: true, note: `Daily budget set to ${action.dailyKcal} kilocalories.` };
  }
  // Newest first; only something logged today can be taken back by voice.
  const last = listEntries(member, new Date(now.getTime() - 86_400_000)).find((e) => klDay(new Date(e.at)) === klDay(now));
  if (!last || !removeEntry(member, last.id)) return { ok: false, note: 'There is nothing logged today to remove.' };
  return { ok: true, note: `Removed ${last.food.name} from today's log.` };
}

/**
 * Runs the actions and settles what is spoken: the model's own sentence when
 * everything it asked for was done (or it asked for nothing), otherwise what
 * actually happened, so it never says "logged" for something that was not.
 * An undo is always spoken from the result: the model only guesses which item
 * was last.
 */
export function settle(member: string, reply: { say: string; actions: AgentAction[] }, now: Date): { say: string; results: ActionResult[] } {
  const results = reply.actions.map((a) => runAction(member, a, now));
  if (results.every((r) => r.ok) && !reply.actions.some((a) => a.type === 'remove_last')) return { say: reply.say, results };
  return { say: results.map((r) => r.note).join(' '), results };
}
