declare const policy: {
  WEB_SITE_ID: string;
  SERVICE_SITE_ID: string;
  WEB_ORIGIN: string;
  SERVICE_ORIGIN: string;
  CAPABILITY_BRANCH: string;
  WEB_KEYS: Set<string>;
  assertWebEnvironment(env: Record<string, string | undefined>, options?: { remote?: boolean }): void;
  assertServiceEnvironment(env: Record<string, string | undefined>): void;
};
export = policy;
