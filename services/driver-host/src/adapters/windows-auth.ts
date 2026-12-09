import { AsyncLocalStorage } from "node:async_hooks";
import { createRequire } from "node:module";
import { WindowsAuth } from "./sspi.js";

const require = createRequire(import.meta.url);
const authStore = new AsyncLocalStorage<WindowsAuth>();
const inflight: WindowsAuth[] = [];
let installed = false;

function active(): WindowsAuth | undefined {
  return authStore.getStore() ?? (inflight.length === 1 ? inflight[0] : undefined);
}

interface NtlmModule {
  createNTLMRequest: (options: { domain: string }) => Buffer;
}

interface PayloadModule {
  prototype: { createResponse: (challenge: unknown) => Buffer };
}

interface HandlerModule {
  Login7TokenHandler: {
    prototype: { onSSPI: (token: { ntlmpacketBuffer?: Buffer }) => void };
  };
}

export function installWindowsAuthHook(): void {
  if (installed || process.platform !== "win32") {
    return;
  }
  installed = true;
  const ntlm = require("tedious/lib/ntlm.js") as NtlmModule;
  const loaded = require("tedious/lib/ntlm-payload.js") as PayloadModule & { default?: PayloadModule };
  const payload = typeof loaded === "function" ? loaded : (loaded.default ?? loaded);
  const handler = require("tedious/lib/token/handler.js") as HandlerModule;

  const originalCreate = ntlm.createNTLMRequest;
  ntlm.createNTLMRequest = (options) => {
    const auth = active();
    return auth ? auth.firstToken() : originalCreate(options);
  };

  const originalResponse = payload.prototype.createResponse;
  payload.prototype.createResponse = function (challenge: unknown) {
    const auth = active();
    const server = auth?.takeServerToken();
    if (!auth || !server) {
      return originalResponse.call(this, challenge);
    }
    return auth.nextToken(server);
  };

  const originalSspi = handler.Login7TokenHandler.prototype.onSSPI;
  handler.Login7TokenHandler.prototype.onSSPI = function (token) {
    const auth = active();
    if (auth && token.ntlmpacketBuffer) {
      auth.setServerToken(token.ntlmpacketBuffer);
    }
    return originalSspi.call(this, token);
  };
}

export async function withWindowsAuth<T>(auth: WindowsAuth, run: () => Promise<T>): Promise<T> {
  installWindowsAuthHook();
  inflight.push(auth);
  try {
    return await authStore.run(auth, run);
  } finally {
    const index = inflight.lastIndexOf(auth);
    if (index >= 0) {
      inflight.splice(index, 1);
    }
    auth.dispose();
  }
}
