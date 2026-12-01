import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/** The managed service record Rune reads before probing /api/info. */
export type ServiceRegistration = {
  id: string;
  version: string;
  url: string;
  pid: number;
  password: string;
};

/** Publish a private service registration atomically after the server is listening. */
export async function registerBridgeService(file: string, registration: ServiceRegistration) {
  const temp = `${file}.${registration.id}.tmp`;
  const contents = JSON.stringify(registration);
  try {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(temp, contents, { mode: 0o600, flag: "wx" });
    await rename(temp, file);
  } catch (cause) {
    await rm(temp, { force: true }).catch(() => undefined);
    return { type: "registration-failed", cause } as const;
  }
  return {
    type: "registered",
    async unregister() {
      if (await readFile(file, "utf8").catch(() => undefined) === contents) {
        await rm(file, { force: true });
      }
    },
  } as const;
}
