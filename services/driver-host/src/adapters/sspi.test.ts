import assert from "node:assert/strict";
import test from "node:test";
import { WindowsAuth } from "./sspi.js";

const SECRET = "senha-unica-gideon";

test("token Windows NTLM sai sem a senha", { skip: process.platform !== "win32" }, () => {
  const auth = new WindowsAuth("EXEMPLO", "adm.teste", SECRET, "192.0.2.11");
  try {
    const token = auth.firstToken();
    assert.equal(token.subarray(0, 7).toString("ascii"), "NTLMSSP");
    assert.equal(token.includes(Buffer.from(SECRET, "utf8")), false);
    assert.equal(token.includes(Buffer.from(SECRET, "utf16le")), false);
    assert.equal(auth.label(), "EXEMPLO\\adm.teste");
  } finally {
    auth.dispose();
  }
});
