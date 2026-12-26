/** Public Auth0 settings for the later OAuth/PKCE integration. Never place secrets here. */
export type Auth0Settings = {
  domain: string;
  clientId: string;
  audience: string;
  ready: boolean;
};

export function readAuth0Settings(env: Record<string, string | undefined>): Auth0Settings {
  const domain = env.VITE_AUTH0_DOMAIN?.trim() || "";
  const clientId = env.VITE_AUTH0_CLIENT_ID?.trim() || "";
  const audience = env.VITE_AUTH0_AUDIENCE?.trim() || "";
  return {
    domain,
    clientId,
    audience,
    ready: Boolean(domain && clientId && audience),
  };
}

export const auth0Settings = readAuth0Settings(import.meta.env);
export const auth0Ready = auth0Settings.ready;
