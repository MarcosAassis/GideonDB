import koffi from "koffi";

const SERVICE = "GideonDB";
const CRED_TYPE_GENERIC = 1;

export function credentialTarget(connectionId: string): string {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(connectionId)) {
    throw new Error("Identificador de conexão inválido.");
  }
  return `${connectionId}.${SERVICE}`;
}

/** O cofre do Windows guarda a senha em UTF-16 sem o terminador nulo. */
export function passwordFromBlob(blob: Uint8Array): string {
  if (blob.length === 0 || blob.length % 2 !== 0 || blob.length > 4096) {
    throw new Error("A senha salva desta conexão está ilegível.");
  }
  const words = new Uint16Array(blob.buffer, blob.byteOffset, blob.byteLength / 2);
  let password = "";
  for (const word of words) {
    if (word === 0) {
      break;
    }
    password += String.fromCharCode(word);
  }
  if (password === "") {
    throw new Error("A senha salva desta conexão está vazia.");
  }
  return password;
}

interface CredentialView {
  CredentialBlobSize: number;
  CredentialBlob: unknown;
}

interface CredentialApi {
  read(target: string, type: number, flags: number, slot: unknown[]): number;
  free(pointer: unknown): void;
  kind: ReturnType<typeof koffi.struct>;
}

let api: CredentialApi | null = null;

function credentialApi(): CredentialApi {
  if (process.platform !== "win32") {
    throw new Error("O agente do GideonDB lê o cofre apenas no Windows.");
  }
  if (api) {
    return api;
  }
  const library = koffi.load("advapi32.dll");
  const fileTime = koffi.struct("GideonMcpFileTime", { low: "uint32", high: "uint32" });
  const kind = koffi.struct("GideonMcpCredential", {
    Flags: "uint32",
    Type: "uint32",
    TargetName: "char16_t *",
    Comment: "char16_t *",
    LastWritten: fileTime,
    CredentialBlobSize: "uint32",
    CredentialBlob: "uint8_t *",
    Persist: "uint32",
    AttributeCount: "uint32",
    Attributes: "void *",
    TargetAlias: "char16_t *",
    UserName: "char16_t *",
  });
  const next: CredentialApi = {
    kind,
    read: library.func("int __stdcall CredReadW(const char16_t *target, uint32 type, uint32 flags, _Out_ void **credential)"),
    free: library.func("void __stdcall CredFree(void *credential)"),
  };
  api = next;
  return next;
}

function asBytes(value: unknown, size: number): Uint8Array {
  if (value instanceof Uint8Array) {
    return value.subarray(0, size);
  }
  if (Array.isArray(value) && value.every((item) => typeof item === "number")) {
    return Uint8Array.from(value.slice(0, size));
  }
  throw new Error("A senha salva desta conexão está ilegível.");
}

export function readWindowsPassword(connectionId: string): string {
  const current = credentialApi();
  const slot: unknown[] = [null];
  const ok = current.read(credentialTarget(connectionId), CRED_TYPE_GENERIC, 0, slot);
  if (!ok || !slot[0]) {
    throw new Error("Não há senha salva para esta conexão no GideonDB.");
  }
  try {
    const cred = koffi.decode(slot[0], current.kind) as CredentialView;
    const size = cred.CredentialBlobSize;
    if (!Number.isInteger(size) || size <= 0 || size > 4096) {
      throw new Error("A senha salva desta conexão está ilegível.");
    }
    return passwordFromBlob(asBytes(koffi.decode(cred.CredentialBlob, koffi.array("uint8", size)), size));
  } finally {
    current.free(slot[0]);
  }
}
