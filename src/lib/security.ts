import { createHash, createPublicKey, verify as verifySignature } from "node:crypto";
import { query } from "./database";

const usedNonces = new Set<string>();
const ed25519SpkiPrefix = Buffer.from("302a300506032b6570032100", "hex");

export class SignedRequestError extends Error {}

export async function verifySignedRequest(input: {
  agentId: string;
  keyId: string;
  timestamp: number;
  nonce: string;
  method: string;
  path: string;
  body: Buffer;
  signature: string;
}) {
  const agent = await query("SELECT id FROM agents WHERE id = $1", [input.agentId]);
  if (!agent.rowCount) throw new SignedRequestError("Agent is not registered");
  const result = await query<{ public_key: string; status: string }>(
    "SELECT public_key, status FROM agent_keys WHERE agent_id = $1 AND key_id = $2",
    [input.agentId, input.keyId],
  );
  const key = result.rows[0];
  if (!key || key.status !== "active") throw new SignedRequestError("Agent key is inactive");
  if (Math.abs(Math.floor(Date.now() / 1000) - input.timestamp) > 300) {
    throw new SignedRequestError("Signed request timestamp expired");
  }
  if (usedNonces.has(input.nonce)) throw new SignedRequestError("Nonce replay rejected");

  const bodyHash = createHash("sha256").update(input.body).digest("hex");
  const message = Buffer.from(
    `${input.agentId}\n${input.keyId}\n${input.timestamp}\n${input.nonce}\n${input.method.toUpperCase()}\n${input.path}\n${bodyHash}`,
  );
  try {
    const rawPublicKey = Buffer.from(key.public_key, "base64");
    const signature = Buffer.from(input.signature, "base64");
    if (rawPublicKey.length !== 32 || signature.length !== 64) throw new Error("Invalid key or signature length");
    const publicKey = createPublicKey({
      key: Buffer.concat([ed25519SpkiPrefix, rawPublicKey]),
      format: "der",
      type: "spki",
    });
    if (!verifySignature(null, message, publicKey, signature)) {
      throw new Error("Signature verification failed");
    }
  } catch {
    throw new SignedRequestError("Invalid Ed25519 signature");
  }
  usedNonces.add(input.nonce);
}
