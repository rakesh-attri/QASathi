import { createHash, randomBytes } from "node:crypto";

/**
 * Encode bytes as unpadded base64url, as required by OAuth 2.0 PKCE
 * (RFC 7636).
 */
export function base64UrlEncode(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

/**
 * Generate a PKCE code verifier.
 *
 * The default 64 random bytes produce an 86-character verifier. The
 * accepted byte range produces verifiers within RFC 7636's required
 * 43–128 character range and uses only unreserved URL-safe characters.
 */
export function generateCodeVerifier(byteLength = 64): string {
  if (!Number.isInteger(byteLength) || byteLength < 32 || byteLength > 96) {
    throw new RangeError(
      "PKCE code verifier byte length must be an integer between 32 and 96.",
    );
  }

  return base64UrlEncode(randomBytes(byteLength));
}

/**
 * Derive the S256 PKCE code challenge for a verifier.
 */
export function deriveCodeChallenge(codeVerifier: string): string {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(codeVerifier)) {
    throw new RangeError(
      "PKCE code verifier must be 43–128 unreserved URL-safe characters.",
    );
  }

  return base64UrlEncode(
    createHash("sha256").update(codeVerifier, "ascii").digest(),
  );
}

/**
 * Generate an opaque OAuth state value for CSRF protection.
 */
export function generateOAuthState(byteLength = 32): string {
  if (!Number.isInteger(byteLength) || byteLength < 16 || byteLength > 96) {
    throw new RangeError(
      "OAuth state byte length must be an integer between 16 and 96.",
    );
  }

  return base64UrlEncode(randomBytes(byteLength));
}
