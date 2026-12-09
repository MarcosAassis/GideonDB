const SENSITIVE_KEYS = ["password", "secret", "connectionstring"];

function isSensitive(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[_-]/g, "");
  return SENSITIVE_KEYS.some((entry) => normalized.includes(entry));
}

/** Cópia do valor com campos sensíveis substituídos. Não altera o original. */
export function redact(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => redact(item));
  }
  if (value && typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      output[key] = isSensitive(key) ? "***" : redact(inner);
    }
    return output;
  }
  return value;
}

export function formatLog(entry: { method: string; params: unknown; message: string }): string {
  return JSON.stringify({
    level: "error",
    method: entry.method,
    params: redact(entry.params),
    message: entry.message,
  });
}

export function stripSecret(message: string, secret: string): string {
  if (!secret) {
    return message;
  }
  return message.split(secret).join("***");
}
