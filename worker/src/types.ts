export type Bindings = Env;

export type AppEnv = {
  Bindings: Bindings;
  Variables: {
    auth: {
      userId: string;
      name: string;
      kind: "session";
    } | {
      userId: string;
      kind: "guest";
      pickupCode: string;
      expiresAt: number;
    };
  };
};
