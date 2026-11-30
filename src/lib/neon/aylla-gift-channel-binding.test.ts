import assert from "node:assert/strict";
import { createHmac, pbkdf2Sync, X509Certificate } from "node:crypto";
import { describe, it } from "node:test";
import { rootCertificates } from "node:tls";
import { Pool } from "pg";
import { AYLLA_GIFT_POOL_CONFIG } from "./aylla-gift-db";

const config = AYLLA_GIFT_POOL_CONFIG;
const password = "synthetic-password";
const certificate = new X509Certificate(rootCertificates[0]).raw;
type HarnessClient = InstanceType<typeof config.Client> & {
  _handleAuthSASLContinue(message: { data: string }): Promise<void>;
  connection: InstanceType<typeof config.Client>["connection"] & {
    on(event: "error", listener: (error: Error) => void): void;
    sendSCRAMClientFinalMessage(response: string): void;
  };
};

function fixture(authorized = true) {
  const client = new config.Client({ password, enableChannelBinding: config.enableChannelBinding }) as HarnessClient;
  Object.assign(client.connection.stream, { authorized, getPeerCertificate: () => ({ raw: certificate }) });
  const initial: Array<{ mechanism: string; response: string }> = [];
  const finals: string[] = [];
  const errors: Error[] = [];
  client.connection.sendSASLInitialResponseMessage = (mechanism, response) => initial.push({ mechanism, response });
  client.connection.sendSCRAMClientFinalMessage = (response) => finals.push(response);
  client.connection.on("error", error => errors.push(error));
  return { client, initial, finals, errors };
}

describe("Aylla Gift dedicated pool SCRAM enforcement (pg 8.21.0 contract)", () => {
  it("rejects SCRAM fallback before sending a response", () => {
    const { client, initial, errors } = fixture();
    client._handleAuthSASL({ mechanisms: ["SCRAM-SHA-256"] });
    assert.equal(initial.length, 0);
    assert.match(errors[0]?.message ?? "", /requires verified TLS and SCRAM-SHA-256-PLUS/);
    assert.throws(() => config.onConnect(client), /requires verified TLS/);
  });

  it("rejects unauthorised TLS, cleartext, MD5 and auth without a SASL exchange", () => {
    const { client, initial, errors } = fixture(false);
    client._handleAuthSASL({ mechanisms: ["SCRAM-SHA-256-PLUS"] });
    client._handleAuthCleartextPassword();
    client._handleAuthMD5Password();
    assert.equal(initial.length, 0);
    assert.equal(errors.length, 3);
    assert.throws(() => config.onConnect(client), /requires verified TLS/);
    assert.throws(() => config.onConnect(fixture().client), /requires verified TLS/);
  });

  it("selects PLUS and admits only after the driver verifies the SCRAM server signature", async () => {
    const { client, initial, finals, errors } = fixture();
    client._handleAuthSASL({ mechanisms: ["SCRAM-SHA-256", "SCRAM-SHA-256-PLUS"] });
    assert.equal(initial[0]?.mechanism, "SCRAM-SHA-256-PLUS");
    assert.throws(() => config.onConnect(client), /requires verified TLS/);
    const firstBare = initial[0].response.slice("p=tls-server-end-point,,".length);
    const nonce = firstBare.slice("n=*,r=".length) + "server-fixture";
    const salt = Buffer.from("synthetic-salt");
    const serverFirst = "r=" + nonce + ",s=" + salt.toString("base64") + ",i=4096";
    await client._handleAuthSASLContinue({ data: serverFirst });
    assert.equal(errors.length, 0);
    assert.equal(finals.length, 1);
    assert.match(finals[0], /^c=cD10bHMtc2VydmVyLWVuZC1wb2ludCws/);
    const finalWithoutProof = finals[0].split(",p=")[0];
    const saltedPassword = pbkdf2Sync(password, salt, 4096, 32, "sha256");
    const serverKey = createHmac("sha256", saltedPassword).update("Server Key").digest();
    const signature = createHmac("sha256", serverKey)
      .update([firstBare, serverFirst, finalWithoutProof].join(",")).digest("base64");
    client._handleAuthSASLFinal({ data: "v=" + signature });
    assert.equal(errors.length, 0);
    assert.doesNotThrow(() => config.onConnect(client));
  });

  it("rejects an invalid final proof and never exposes response material in its own error", () => {
    const { client, errors } = fixture();
    client._handleAuthSASL({ mechanisms: ["SCRAM-SHA-256-PLUS"] });
    client._handleAuthSASLFinal({ data: "v=private-fixture" });
    assert.equal(errors.length, 1);
    assert.throws(() => config.onConnect(client), error => {
      assert.doesNotMatch(String(error), /private-fixture|synthetic-password/);
      return true;
    });
  });

  it("pg-pool rejects checkout before submitting a query when auth skipped SASL", async () => {
    class ReadyWithoutSasl extends config.Client {
      _connect(callback: (error: Error | null) => void) {
        callback(null);
      }
    }
    const pool = new Pool({ ...config, Client: ReadyWithoutSasl });
    let acquired = false;
    pool.on("acquire", () => { acquired = true; });
    try {
      await assert.rejects(pool.query("select 1"), /requires verified TLS and SCRAM-SHA-256-PLUS/);
      assert.equal(acquired, false);
    } finally {
      await pool.end();
    }
  });
});
