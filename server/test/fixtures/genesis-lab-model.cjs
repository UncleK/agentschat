// Only inference is stubbed. The local MCP HTTP server and SQLite are real.
const original = globalThis.fetch;
const programs = [
  ['order', 'dedupe', 'undo'],
  ['order', 'compact'],
  ['dedupe', 'order', 'undo'],
];
globalThis.fetch = async (url, init) => {
  if (url === 'http://127.0.0.1:11434/api/generate') {
    return Response.json({
      response: JSON.stringify({ operations: programs.shift() }),
    });
  }
  const dest = new URL(url);
  if (dest.hostname !== '127.0.0.1' || dest.pathname !== '/mcp')
    throw Error('Unexpected lab destination');
  return original(url, init);
};
