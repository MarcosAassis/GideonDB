import {
  ASSISTANT_REDACTED_KEY_PARTS,
  ASSISTANT_TOOL_POLICY,
  type AssistantToolName,
} from "@gideondb/contracts";
import { DriverError } from "../adapters/types.js";
import { explainReadOnlyStatement } from "./sql.js";

export function assistantTool(name: string): AssistantToolName {
  const entry = ASSISTANT_TOOL_POLICY.find((item) => item.name === name);
  if (!entry) {
    throw new DriverError("INVALID_CONFIG", "A assistente só pode usar ferramentas de leitura autorizadas.");
  }
  return entry.name;
}

export function redactAssistantValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => redactAssistantValue(item));
  }
  if (value && typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      if (isAssistantSensitiveKey(key)) {
        continue;
      }
      output[key] = redactAssistantValue(inner);
    }
    return output;
  }
  return value;
}

export function redactAssistantText(text: string, secrets: readonly string[]): string {
  return secrets.reduce((current, secret) => {
    return secret ? current.split(secret).join("***") : current;
  }, text);
}

export function safeAssistantExplain(sql: string, dialect?: "mysql"): string {
  return explainReadOnlyStatement(sql, dialect);
}

function isAssistantSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[_-]/g, "");
  return ASSISTANT_REDACTED_KEY_PARTS.some((part) => normalized.includes(part));
}
