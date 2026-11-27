import { mkdirSync } from "node:fs";
import path from "node:path";
import { env, localDir, run } from "./common.mjs";

const [action, companyId] = process.argv.slice(2);
if (!["login", "models"].includes(action) || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(companyId ?? "")) {
  console.error("用法  node scripts/local/antigravity.mjs <login|models> <工作室 UUID>");
  process.exit(2);
}

const home = path.join(localDir, "antigravity", companyId);
if (action === "login") mkdirSync(home, { recursive: true, mode: 0o700 });
const accountEnv = {
  HOME: home,
  USERPROFILE: home,
  APPDATA: path.join(home, "AppData", "Roaming"),
  LOCALAPPDATA: path.join(home, "AppData", "Local"),
  XDG_CONFIG_HOME: path.join(home, ".config"),
  XDG_CACHE_HOME: path.join(home, ".cache"),
  XDG_DATA_HOME: path.join(home, ".local", "share"),
  PATH: env.PATH,
  SystemRoot: process.env.SystemRoot,
};
try {
  run("agy", action === "login" ? ["acp", "--login"] : ["models"], { cwd: home, env: accountEnv });
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
