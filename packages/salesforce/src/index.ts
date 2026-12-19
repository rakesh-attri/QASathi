export {
  base64UrlEncode,
  deriveCodeChallenge,
  generateCodeVerifier,
  generateOAuthState,
} from "./pkce.js";

export {
  SalesforceAuthError,
  buildAuthorizationUrl,
  exchangeAuthorizationCode,
  refreshAccessToken,
  resolveLoginUrl,
} from "./oauth.js";
export type {
  AuthorizationUrlOptions,
  FetchLike,
  RefreshTokenOptions,
  SalesforceAuthErrorCode,
  SalesforceEnvironment,
  SalesforceTokenSet,
  TokenExchangeOptions,
} from "./oauth.js";

export { startLoopbackCallbackServer } from "./loopback.js";
export type {
  LoopbackCallbackOptions,
  LoopbackCallbackServer,
  OAuthCallbackResult,
} from "./loopback.js";

export { buildFrontDoorUrl } from "./frontdoor.js";

export {
  buildJwtAssertion,
  exchangeJwtBearer,
  jwtOptionsFromEnv,
  JwtConfigError,
  JWT_ENV_VARS,
} from "./jwt.js";
export type { JwtBearerOptions } from "./jwt.js";

export {
  DEFAULT_SALESFORCE_API_VERSION,
  SalesforceRestClient,
  SalesforceRestError,
} from "./rest.js";
export type {
  AccessTokenProvider,
  CompositeRequestInput,
  CompositeResult,
  CompositeSaveResult,
  CompositeSubrequestResult,
  ExecuteAnonymousResult,
  MetadataDeployStatus,
  ConvertLeadOptions,
  ConvertLeadResult,
  CreateRecordResult,
  QueryResult,
  SalesforceRecordError,
  SalesforceRestClientOptions,
} from "./rest.js";

export { MetadataCache, normalizeLabel } from "./metadata.js";
export type {
  FieldDescribe,
  GlobalDescribe,
  GlobalObjectSummary,
  MetadataCacheSnapshot,
  ObjectDescribe,
  PicklistValue,
} from "./metadata.js";
