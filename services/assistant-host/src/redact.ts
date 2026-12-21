import { ASSISTANT_REDACTED_KEY_PARTS } from "@gideondb/contracts";

export function safeContext(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => safeContext(item));
  }
  if (value && typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      if (isSensitiveKey(key)) {
        continue;
      }
      output[key] = safeContext(inner);
    }
    return output;
  }
  return value;
}

export function replaceSecrets(text: string, secrets: readonly string[]): string {
  return secrets.reduce((current, secret) => {
    return secret ? current.split(secret).join("***") : current;
  }, text);
}

function isSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[_-]/g, "");
  return ASSISTANT_REDACTED_KEY_PARTS.some((part) => normalized.includes(part));
}
