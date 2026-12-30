import dotenv from "dotenv";
import { bool, cleanEnv, host, num, port, str, testOnly } from "envalid";

dotenv.config();

export const env = cleanEnv(process.env, {
  NODE_ENV: str({ devDefault: testOnly("test"), choices: ["development", "production", "test"] }),
  HOST: host({ devDefault: testOnly("localhost") }),
  PORT: port({ devDefault: testOnly(3000) }),
  CORS_ORIGIN: str({ devDefault: testOnly("http://localhost:3000") }),
  COMMON_RATE_LIMIT_MAX_REQUESTS: num({ devDefault: testOnly(1000) }),
  COMMON_RATE_LIMIT_WINDOW_MS: num({ devDefault: testOnly(1000) }),
  OWNER_ID: str(),
  WEBHOOK_APPROVAL_ID: str(),
  DB_PATH: str(),
  LINEUP_CHANGE_NOTIFY: bool({ default: true }),
  JKT48CONNECT_API_KEY: str({ default: "" }),
  JKT48_PROVIDER: str({ default: "legacy", choices: ["legacy", "connect"] }),
  BOT_TOKEN: str(),
  X_API_KEY: str(),
  DISCORD_WEBHOOK_URL: str(),
  FLARE_SOLVER_BASE: str({ default: "" }),
});

if (env.JKT48_PROVIDER === "connect" && !env.JKT48CONNECT_API_KEY.trim()) {
  throw new Error("JKT48CONNECT_API_KEY is required for JKT48_PROVIDER=connect");
}
