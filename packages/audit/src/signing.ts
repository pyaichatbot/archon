import { etc as edEtc, getPublicKey as edGetPublicKey, sign as edSign, utils as edUtils, verify as edVerify } from "@noble/ed25519";
import { createHash } from "node:crypto";

edEtc.sha512Sync = (...messages: Uint8Array[]): Uint8Array => {
  const hash = createHash("sha512");
  for (const message of messages) {
    hash.update(message);
  }
  return new Uint8Array(hash.digest());
};

export type SigningAlgorithm = "ed25519";

export interface Signer {
  readonly keyId: string;
  readonly alg: SigningAlgorithm;
  readonly publicKeyHex: string;
  sign(messageHex: string): string;
}

/**
 * Ed25519 signer for audit-event signatures.
 *
 * Local-mode groundwork only: the private key lives in process memory for the
 * lifetime of this instance. This is not the enterprise trust model — server
 * mode is expected to swap this for an HSM/KMS-backed signer (see ADR-004 and
 * SECURITY.md §4). Because a fresh instance mints a fresh key, a single audit
 * chain may legitimately carry more than one `key_id` across process restarts;
 * `verify()` resolves each event's public key independently by `key_id`.
 */
export class Ed25519Signer implements Signer {
  public readonly alg: SigningAlgorithm = "ed25519";
  public readonly keyId: string;
  public readonly publicKeyHex: string;

  private constructor(
    private readonly privateKey: Uint8Array,
    publicKey: Uint8Array
  ) {
    this.publicKeyHex = Buffer.from(publicKey).toString("hex");
    this.keyId = createHash("sha256").update(publicKey).digest("hex").slice(0, 16);
  }

  public static generate(): Ed25519Signer {
    const privateKey = edUtils.randomPrivateKey();
    const publicKey = edGetPublicKey(privateKey);
    return new Ed25519Signer(privateKey, publicKey);
  }

  public sign(messageHex: string): string {
    const signature = edSign(Buffer.from(messageHex, "hex"), this.privateKey);
    return Buffer.from(signature).toString("hex");
  }
}

export function verifyEd25519(publicKeyHex: string, messageHex: string, signatureHex: string): boolean {
  try {
    return edVerify(
      Buffer.from(signatureHex, "hex"),
      Buffer.from(messageHex, "hex"),
      Buffer.from(publicKeyHex, "hex")
    );
  } catch {
    return false;
  }
}
