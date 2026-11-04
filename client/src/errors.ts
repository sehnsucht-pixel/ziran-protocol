// The program's error name from a failed send, whichever way it was sent.
export function errorName(e: any): string {
  const code = e?.error?.errorCode?.code;
  if (code) return code;
  const logs: string[] = e?.logs ?? e?.transactionLogs ?? e?.simulationResponse?.logs ?? [];
  for (const l of logs) {
    const m = /Error Code: (\w+)/.exec(l);
    if (m) return m[1];
  }
  const m = /Error Code: (\w+)/.exec(String(e?.message ?? e));
  return m ? m[1] : String(e?.message ?? e);
}
