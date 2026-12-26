/** Public Auth0 settings for the later OAuth/PKCE integration. Never place secrets here. */
export const auth0Settings = {
  domain: import.meta.env.VITE_AUTH0_DOMAIN || "",
  clientId: import.meta.env.VITE_AUTH0_CLIENT_ID || "",
  audience: import.meta.env.VITE_AUTH0_AUDIENCE || "",
};

export const auth0Ready = Boolean(auth0Settings.domain && auth0Settings.clientId && auth0Settings.audience);
