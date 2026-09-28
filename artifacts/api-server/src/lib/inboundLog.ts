// Structured, metadata-only logging for inbound email. Keep bodies, attachment
// bytes, signatures and authentication headers out of operational logs.
export function logInbound(level: "info" | "error", message: string, fields: Record<string, unknown>): void {
  const line = JSON.stringify({ level, message, ...fields }) + "\n";
  if (level === "error") process.stderr.write(line);
  else process.stdout.write(line);
}