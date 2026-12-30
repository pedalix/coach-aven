// An optional local MCP tools/list response supplies names for one connection.
// Drop descriptions, schemas, cursor values and all other server-controlled fields.
export function readToolList(value) {
  const page = value?.result ?? (value?.ok === true ? value : undefined);
  if (value?.error || value?.ok === false || !Array.isArray(page?.tools) || page.tools.length > 5000)
    throw new Error('Choose a successful MCP tools/list response with up to 5,000 tools.');
  const names = new Set();
  for (const entry of page.tools) {
    const name = value.ok === true && typeof entry === 'string' ? entry : entry?.name;
    if (typeof name !== 'string' || !name.trim() || name.length > 256 || /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/u.test(name))
      throw new Error('Invalid function name in this listing.');
    names.add(name);
  }
  return { names: [...names].sort(), partial: !!page.nextCursor };
}
