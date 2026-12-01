import { createHmac, timingSafeEqual } from "node:crypto";

/** Check X-Hub-Signature-256: "sha256=" + the HMAC-SHA256 hex digest of the body. */
export function signatureOk(secret: string, body: Buffer, header: string | undefined): boolean {
  if (!header) return false;
  const expected = Buffer.from("sha256=" + createHmac("sha256", secret).update(body).digest("hex"));
  const received = Buffer.from(header);
  // timingSafeEqual takes the same time wherever the bytes differ, so the
  // response time doesn't leak how much of a forged signature was right.
  return expected.length === received.length && timingSafeEqual(expected, received);
}
