const encoder = new TextEncoder();

export function canonicalizeTeacherAiPayload(value: unknown): string {
  if (value === null || typeof value !== "object") {
    const serialized = JSON.stringify(value);
    if (serialized === undefined)
      throw new TypeError("Confirmation payload is not JSON serializable.");
    return serialized;
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeTeacherAiPayload(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => left.localeCompare(right));
  return `{${entries
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalizeTeacherAiPayload(item)}`)
    .join(",")}}`;
}

function confirmationMessage(
  userId: string,
  toolName: string,
  idempotencyKey: string,
  payload: unknown,
): Uint8Array {
  return encoder.encode(
    JSON.stringify([
      "teacherhub-ai-confirmation-v1",
      userId,
      toolName,
      idempotencyKey,
      canonicalizeTeacherAiPayload(payload),
    ]),
  );
}

function copyToArrayBuffer(value: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(value.byteLength);
  new Uint8Array(buffer).set(value);
  return buffer;
}

async function importConfirmationKey(secret: string, usage: KeyUsage[]): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    copyToArrayBuffer(encoder.encode(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    usage,
  );
}

function bytesToHex(value: ArrayBuffer): string {
  return Array.from(new Uint8Array(value), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(value: string): Uint8Array {
  const bytes = new Uint8Array(value.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

export async function signTeacherAiConfirmation(
  secret: string,
  userId: string,
  toolName: string,
  idempotencyKey: string,
  payload: unknown,
): Promise<string> {
  const key = await importConfirmationKey(secret, ["sign"]);
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    copyToArrayBuffer(confirmationMessage(userId, toolName, idempotencyKey, payload)),
  );
  return bytesToHex(signature);
}

export async function hashTeacherAiPayload(payload: unknown): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    copyToArrayBuffer(encoder.encode(canonicalizeTeacherAiPayload(payload))),
  );
  return bytesToHex(digest);
}

export async function verifyTeacherAiConfirmation(
  secret: string | undefined,
  signature: string | null,
  userId: string,
  toolName: string,
  idempotencyKey: string,
  payload: unknown,
): Promise<boolean> {
  if (!secret || !signature || !/^[a-f0-9]{64}$/.test(signature)) return false;
  const key = await importConfirmationKey(secret, ["verify"]);
  return crypto.subtle.verify(
    "HMAC",
    key,
    copyToArrayBuffer(hexToBytes(signature)),
    copyToArrayBuffer(confirmationMessage(userId, toolName, idempotencyKey, payload)),
  );
}
