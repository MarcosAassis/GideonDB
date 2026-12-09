import koffi from "koffi";
import { DriverError } from "./types.js";

const SEC_E_OK = 0;
const SEC_I_CONTINUE_NEEDED = 0x00090312;
const SEC_I_COMPLETE_NEEDED = 0x00090313;
const SEC_I_COMPLETE_AND_CONTINUE = 0x00090314;
const SEC_E_LOGON_DENIED = 0x8009030c;
const SECPKG_CRED_OUTBOUND = 2;
const SECBUFFER_TOKEN = 2;
const SECURITY_NATIVE_DREP = 0x10;
const SEC_WINNT_AUTH_IDENTITY_UNICODE = 2;
const ISC_REQ = 0x00000004 | 0x00000008 | 0x00000800 | 0x00010000;
const TOKEN_MAX = 48 * 1024;

const secur32 = process.platform === "win32" ? koffi.load("secur32.dll") : null;
koffi.struct("GideonSecHandle", {
  dwLower: "uintptr_t",
  dwUpper: "uintptr_t",
});
const SecBuffer = koffi.struct("GideonSecBuffer", {
  cbBuffer: "uint32",
  BufferType: "uint32",
  pvBuffer: "uint8_t *",
});
koffi.struct("GideonSecBufferDesc", {
  ulVersion: "uint32",
  cBuffers: "uint32",
  pBuffers: koffi.pointer(SecBuffer),
});
koffi.struct("GideonAuthIdentity", {
  User: "char16_t *",
  UserLength: "uint32",
  Domain: "char16_t *",
  DomainLength: "uint32",
  Password: "char16_t *",
  PasswordLength: "uint32",
  Flags: "uint32",
});

const AcquireCredentialsHandleW = secur32?.func(
  "int32 __stdcall AcquireCredentialsHandleW(const char16_t *principal, const char16_t *package, uint32 use, void *logon, _In_ GideonAuthIdentity *auth, void *getKey, void *arg, _Out_ GideonSecHandle *cred, void *expiry)",
);
const InitializeSecurityContextW = secur32?.func(
  "int32 __stdcall InitializeSecurityContextW(GideonSecHandle *cred, GideonSecHandle *context, const char16_t *target, uint32 req, uint32 reserved1, uint32 dataRep, _In_ GideonSecBufferDesc *input, uint32 reserved2, _Out_ GideonSecHandle *newContext, _Inout_ GideonSecBufferDesc *output, _Out_ uint32 *attr, void *expiry)",
);
const CompleteAuthToken = secur32?.func(
  "int32 __stdcall CompleteAuthToken(GideonSecHandle *context, _Inout_ GideonSecBufferDesc *token)",
);
const FreeCredentialsHandle = secur32?.func("int32 __stdcall FreeCredentialsHandle(GideonSecHandle *cred)");
const DeleteSecurityContext = secur32?.func("int32 __stdcall DeleteSecurityContext(GideonSecHandle *context)");

type Handle = Record<string, unknown>;
type BufferDesc = { ulVersion: number; cBuffers: number; pBuffers: unknown };

function requireApi<T>(fn: T | undefined): T {
  if (!fn || process.platform !== "win32") {
    throw new DriverError("DRIVER", "Autenticação Windows só está disponível no Windows.");
  }
  return fn;
}

function accepted(status: number): boolean {
  const code = status >>> 0;
  return code === SEC_E_OK || code === SEC_I_CONTINUE_NEEDED || code === SEC_I_COMPLETE_NEEDED || code === SEC_I_COMPLETE_AND_CONTINUE;
}

function tokenDesc(buffer: Buffer, length = buffer.length): BufferDesc {
  const secBuf = koffi.alloc(SecBuffer, 1);
  koffi.encode(secBuf, SecBuffer, { cbBuffer: length, BufferType: SECBUFFER_TOKEN, pvBuffer: buffer });
  return { ulVersion: 0, cBuffers: 1, pBuffers: secBuf };
}

export class WindowsAuth {
  private cred: Handle | null = null;
  private context: Handle | null = null;
  private serverToken: Buffer | null = null;
  private secret: string;

  constructor(
    private readonly domain: string,
    private readonly userName: string,
    password: string,
    private readonly target: string,
  ) {
    this.secret = password;
  }

  label(): string {
    return `${this.domain}\\${this.userName}`;
  }

  setServerToken(token: Buffer): void {
    this.serverToken = Buffer.from(token);
  }

  takeServerToken(): Buffer | null {
    const token = this.serverToken;
    this.serverToken = null;
    return token;
  }

  firstToken(): Buffer {
    this.acquire();
    return this.step(null);
  }

  nextToken(serverToken: Buffer): Buffer {
    return this.step(serverToken);
  }

  dispose(): void {
    if (this.context && DeleteSecurityContext) {
      try {
        DeleteSecurityContext(this.context);
      } catch {
        // O contexto já pode ter sido encerrado pelo Windows.
      }
      this.context = null;
    }
    if (this.cred && FreeCredentialsHandle) {
      try {
        FreeCredentialsHandle(this.cred);
      } catch {
        // A credencial já pode ter sido liberada.
      }
      this.cred = null;
    }
    this.secret = "";
    this.serverToken = null;
  }

  private acquire(): void {
    if (this.cred) {
      return;
    }
    const acquire = requireApi(AcquireCredentialsHandleW);
    const cred: Handle = {};
    const identity = {
      User: this.userName,
      UserLength: this.userName.length,
      Domain: this.domain,
      DomainLength: this.domain.length,
      Password: this.secret,
      PasswordLength: this.secret.length,
      Flags: SEC_WINNT_AUTH_IDENTITY_UNICODE,
    };
    const status = acquire(null, "NTLM", SECPKG_CRED_OUTBOUND, null, identity, null, null, cred, null);
    this.secret = "";
    if ((status >>> 0) !== SEC_E_OK) {
      throw new DriverError("AUTH", `O Windows não aceitou a conta ${this.label()}.`);
    }
    this.cred = cred;
  }

  private step(serverToken: Buffer | null): Buffer {
    const initialize = requireApi(InitializeSecurityContextW);
    if (!this.cred) {
      this.acquire();
    }
    const token = Buffer.alloc(TOKEN_MAX);
    const output = tokenDesc(token);
    const context: Handle = this.context ?? {};
    const status = initialize(
      this.cred,
      this.context,
      this.target,
      ISC_REQ,
      0,
      SECURITY_NATIVE_DREP,
      serverToken ? tokenDesc(serverToken) : null,
      0,
      context,
      output,
      [0],
      null,
    );
    this.context = context;
    const code = status >>> 0;
    if (!accepted(status)) {
      throw new DriverError(
        "AUTH",
        code === SEC_E_LOGON_DENIED
          ? "Usuário ou senha recusados pelo Windows."
          : `O Windows não autenticou a conta ${this.label()}.`,
      );
    }
    if ((code === SEC_I_COMPLETE_NEEDED || code === SEC_I_COMPLETE_AND_CONTINUE) && CompleteAuthToken) {
      CompleteAuthToken(context, output);
    }
    const written = koffi.decode(output.pBuffers, SecBuffer) as { cbBuffer: number };
    const length = written.cbBuffer;
    if (length <= 0 || length > token.length) {
      throw new DriverError("AUTH", `O Windows não autenticou a conta ${this.label()}.`);
    }
    return Buffer.from(token.subarray(0, length));
  }
}
