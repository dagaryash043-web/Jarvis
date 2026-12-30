import { REMOTE_RESULT, modelToolText, resultLimit, toolError } from '../tool-result.js';
import { aborted } from './http.js';

// Input of a tool call as an object. null means the model sent something
// unreadable, for example because the text was cut off.
export function toolInput(text) {
  if (text === undefined || text === null || !String(text).trim()) return {};
  try {
    const value = JSON.parse(text);
    return value === null ? {} : typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch { return null; }
}

/**
 * Runs the calls of one round one after another. Steps may ask for approval
 * and may depend on each other, so they never run side by side.
 */
export async function runTools(calls, { executeTool, onToolStart, onToolEnd, signal }) {
  const results = [];
  for (const call of calls) {
    if (signal?.aborted) throw aborted();
    onToolStart?.(call.name, call.id);
    let text, note = '', failed = false;
    if (call.input === null) {
      text = 'Tool error: The input was not a complete JSON object, so nothing ran. Send the call again.';
      note = 'Tool input was incomplete';
      failed = true;
    } else try {
      const output = await executeTool(call.name, call.input, call.id);
      if (typeof output === 'string') text = output;
      else {
        text = output?.text ?? JSON.stringify(output ?? '');
        note = output?.summary || '';
        failed = output?.failed === true;
      }
    } catch (error) {
      text = 'Tool error: ' + toolError(error);
      note = 'Tool failed: ' + toolError(error).slice(0, 80);
      failed = true;
    }
    if (failed) onToolEnd?.(call.name, call.id, note, text, note || 'Tool failed');
    else onToolEnd?.(call.name, call.id, note, text);
    results.push({ call, text: modelToolText(text, resultLimit(call.name, REMOTE_RESULT)), failed });
  }
  return results;
}
