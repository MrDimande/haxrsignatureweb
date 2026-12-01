import { Client, type ClientBase, type ClientConfig } from "pg";

type SaslRequest = { mechanisms: string[] };
type PgSaslClient = Client & {
  saslSession: unknown;
  connection: {
    stream: { authorized?: boolean };
    sendSASLInitialResponseMessage(mechanism: string, response: string): void;
    emit(event: "error", error: Error): boolean;
  };
  _handleAuthSASL(message: SaslRequest): void;
  _handleAuthSASLFinal(message: { data: string }): void;
  _handleAuthCleartextPassword(): void;
  _handleAuthMD5Password(): void;
};

const PgClient = Client as unknown as new (config?: ClientConfig) => PgSaslClient;
const boundClients = new WeakSet<ClientBase>();

function bindingRequired(): Error {
  return Object.assign(new Error("Gift Registry requires verified TLS and SCRAM-SHA-256-PLUS."), {
    code: "AYLLA_CHANNEL_BINDING_REQUIRED",
  });
}

// pg 8.21.0 exposes no public negotiated-auth result. Keep the private SASL
// shim here and test it against the installed driver. Pool.onConnect is the
// fail-closed checkout gate if this hook disappears or auth skips SASL.
export class AyllaGiftBoundClient extends PgClient {
  private plusStarted = false;

  override _handleAuthCleartextPassword(): void {
    this.connection.emit("error", bindingRequired());
  }

  override _handleAuthMD5Password(): void {
    this.connection.emit("error", bindingRequired());
  }

  override _handleAuthSASL(message: SaslRequest): void {
    const connection = this.connection;
    const send = connection.sendSASLInitialResponseMessage;
    if (connection.stream.authorized !== true || typeof send !== "function" ||
        typeof super._handleAuthSASL !== "function") {
      connection.emit("error", bindingRequired());
      return;
    }
    connection.sendSASLInitialResponseMessage = (mechanism, response) => {
      connection.sendSASLInitialResponseMessage = send;
      if (mechanism !== "SCRAM-SHA-256-PLUS") throw bindingRequired();
      send.call(connection, mechanism, response);
      this.plusStarted = true;
    };
    super._handleAuthSASL(message);
  }

  override _handleAuthSASLFinal(message: { data: string }): void {
    if (!this.plusStarted || this.saslSession == null ||
        typeof super._handleAuthSASLFinal !== "function") {
      this.connection.emit("error", bindingRequired());
      return;
    }
    super._handleAuthSASLFinal(message);
    // pg clears this state only after verifying the server's SCRAM signature.
    if (this.saslSession === null && this.connection.stream.authorized === true) {
      boundClients.add(this);
    }
  }
}

export function requireAyllaGiftChannelBinding(client: ClientBase): void {
  if (!boundClients.has(client)) throw bindingRequired();
}
