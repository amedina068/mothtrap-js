// What @mothtrap/vite puts into each file: the debug id, at the stack of the file.
globalThis.__mothtrapDebugIds ??= {};
globalThis.__mothtrapDebugIds[new Error().stack] = "95314830-023f-5cf1-a267-535f4e37bb17";

export function other() {
  return "The event has no debug id of this file.";
}
