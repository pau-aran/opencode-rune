import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { startBridgeServer } from "./server";
import { registerBridgeService } from "./service-registration";

declare const __PI_RUNE_BRIDGE_VERSION__: string | undefined;

const BRIDGE_VERSION =
  typeof __PI_RUNE_BRIDGE_VERSION__ === "string" && __PI_RUNE_BRIDGE_VERSION__.length > 0
    ? __PI_RUNE_BRIDGE_VERSION__
    : "local";

async function serveBridge() {
  const [command, ...args] = process.argv.slice(2);
  const version = process.env.OPENCODE_VERSION || BRIDGE_VERSION;
  if (command === "--version" && args.length === 0) {
    console.log(version);
    return;
  }
  if (command !== "serve") return usage();
  const values = parseServeArgs(args);
  if (!values) return usage();
  const { service, hostname, port } = values;
  const password = service ? randomBytes(32).toString("base64url") : undefined;
  const state = process.env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  const stateDirectory = join(process.env.RUNE_DIRS_ROOT || state, "pi-rune");
  const server = startBridgeServer({ hostname, port, version, password, stateDirectory });
  let unregister: (() => Promise<void>) | undefined;
  const stop = async () => {
    await server.close();
    await unregister?.();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  if (password === undefined) {
    console.error(`pi-rune listening at ${server.url.origin}`);
    return;
  }

  const filename = process.env.OPENCODE_DESKTOP_SERVER_CHANNEL === "local" ? "service-local.json" : "service.json";
  const result = await registerBridgeService(join(state, "opencode", filename), {
    id: randomBytes(8).toString("hex"),
    version,
    url: server.url.origin,
    pid: process.pid,
    password,
  });
  if (result.type === "registration-failed") {
    await server.close();
    console.error("pi-rune could not register the managed service:", result.cause);
    process.exitCode = 1;
    return;
  }

  unregister = result.unregister;
}

function parseServeArgs(args: string[]) {
  try {
    const { values } = parseArgs({ args, options: {
      service: { type: "boolean", default: false },
      hostname: { type: "string", default: "127.0.0.1" },
      port: { type: "string", default: "0" },
    } });
    const port = Number(values.port);
    if (values.hostname && /^\d+$/.test(values.port) && port <= 65535) {
      return { service: values.service, hostname: values.hostname, port };
    }
  } catch {
    return undefined;
  }
}

function usage() {
  console.error("Usage: pi-rune serve [--service] [--hostname H] [--port P]");
  process.exitCode = 1;
}

await serveBridge();
