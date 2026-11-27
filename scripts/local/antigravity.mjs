import { mkdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { env, localDir, run } from "./common.mjs";

const [action, companyId] = process.argv.slice(2);
if (!["login", "models", "authorize-macos-keychain"].includes(action) || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(companyId ?? "")) {
  console.error("用法  node scripts/local/antigravity.mjs <login|models|authorize-macos-keychain> <工作室 UUID>");
  process.exit(2);
}

const home = path.join(localDir, "antigravity", companyId);
if (action === "login") mkdirSync(home, { recursive: true, mode: 0o700 });
const permissionFile = path.join(home, "allow-macos-keychain");
const keychainAuthorized = process.platform === "darwin" &&
  statSync(permissionFile, { throwIfNoEntry: false })?.isFile();
const proxyEnv = Object.fromEntries(
  ["HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy"]
    .filter((key) => env[key] !== undefined)
    .map((key) => [key, env[key]]),
);
const accountEnv = {
  ...proxyEnv,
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
  if (action === "authorize-macos-keychain") {
    if (process.platform !== "darwin") throw new Error("macOS 钥匙串授权只适用于 macOS。");
    mkdirSync(home, { recursive: true, mode: 0o700 });
    run("agy", ["models"], { cwd: home, env });
    if (!keychainAuthorized) writeFileSync(permissionFile, "", { flag: "wx", mode: 0o600 });
  } else if (keychainAuthorized) {
    const args = action === "login"
      ? ["acp", "--login", "--gemini-dir", path.join(home, ".gemini"), "--app-data-dir", "antigravity-cli"]
      : ["models"];
    run("agy", args, { cwd: home, env });
  } else {
    run("agy", action === "login" ? ["acp", "--login"] : ["models"], { cwd: home, env: accountEnv });
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
