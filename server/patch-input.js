// Some providers decode the JSON string before passing tool arguments to us.
// Keep one size limit and one interpretation for both the evidence checks and
// the edit plan. Input is untrusted. Never guess missing quotes or braces.
export function parsePatchInput(raw) {
  try {
    if (Array.isArray(raw)) {
      if (!raw.length || raw.length>12) return null;
      raw=JSON.stringify(raw);
    }
    if (typeof raw!=='string' || !raw.length || raw.length>80000) return null;
    const edits=JSON.parse(raw);
    return Array.isArray(edits) && edits.length && edits.length<=12 ? edits : null;
  } catch {
    return null;
  }
}
