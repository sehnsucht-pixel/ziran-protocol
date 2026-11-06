// The program's error name from a failed send, whichever way it was sent: Anchor's own
// error, a "Error Code: X" line in the logs, or - when a transaction landed and failed, so
// no logs came back - its custom error number ("Custom":6018 or "custom program error:
// 0x1782"), named from the program's interface (registered by Ziran when it loads).
const names = new Map<number, string>();

export function registerErrorCodes(idl: { errors?: { code: number; name: string }[] }) {
  for (const e of idl.errors ?? []) names.set(e.code, e.name.charAt(0).toUpperCase() + e.name.slice(1));
}

export function errorName(e: any): string {
  const code = e?.error?.errorCode?.code;
  if (code) return code;
  const logs: string[] = e?.logs ?? e?.transactionLogs ?? e?.simulationResponse?.logs ?? [];
  for (const l of logs) {
    const m = /Error Code: (\w+)/.exec(l);
    if (m) return m[1];
  }
  // A failed transaction's error can arrive as a bare object ({"InstructionError":[0,
  // {"Custom":6018}]}) with no message, which String() turns into "[object Object]" (107).
  let text = e?.message ?? e;
  if (typeof text !== "string") { try { text = JSON.stringify(text); } catch { text = String(text); } }
  const m = /Error Code: (\w+)/.exec(text);
  if (m) return m[1];
  const custom = /"Custom":\s*(\d+)/.exec(text) ?? /custom program error: (0x[0-9a-f]+)/i.exec(text);
  if (custom) {
    const n = Number(custom[1]);
    const name = names.get(n);
    if (name) return name;
  }
  return text;
}
