// Minimal Node stub for `cloudflare:workers` so Worker logic can be unit-tested with Vitest.
export class DurableObject<TEnv = unknown> {
  protected ctx: DurableObjectState;
  protected env: TEnv;

  constructor(ctx: DurableObjectState, env: TEnv) {
    this.ctx = ctx;
    this.env = env;
  }
}
