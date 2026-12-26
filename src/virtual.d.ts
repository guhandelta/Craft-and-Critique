declare module "virtual:solid-ssr-handler" {
  const handler: { fetch(request: Request, env: unknown, context: unknown): Promise<Response> };
  export default handler;
}
