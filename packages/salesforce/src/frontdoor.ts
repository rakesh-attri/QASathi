/**
 * Build a Salesforce front-door URL that bridges an OAuth access token
 * into a browser session for the embedded browser and Runner.
 *
 * Treat the returned URL as a credential: do not log it or persist it.
 */
export function buildFrontDoorUrl(
  instanceUrl: string,
  accessToken: string,
  returnUrl?: string,
): string {
  if (!accessToken.trim()) {
    throw new RangeError("accessToken must not be empty.");
  }

  const base = new URL(instanceUrl);
  if (
    base.protocol !== "https:" &&
    base.hostname !== "127.0.0.1" &&
    base.hostname !== "localhost"
  ) {
    throw new RangeError("Salesforce instance URL must use HTTPS.");
  }

  const url = new URL("/secur/frontdoor.jsp", base);
  url.searchParams.set("sid", accessToken);
  if (returnUrl) {
    url.searchParams.set("retURL", returnUrl);
  }
  return url.toString();
}
