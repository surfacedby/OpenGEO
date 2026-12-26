import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

/** A caller keeps the same ID after a lost response. It travels as a header,
 * never as a workflow setting or part of a question. */
export const requestId = z.string().uuid().describe("Choose a new UUID for each intentional request. Reuse it and the exact inputs only to recover a lost response.").optional();

export function submission(input: Record<string, unknown>) {
  const { requestId: id, ...body } = input;
  return [body, requestId.parse(id)] as const;
}

/** Automation needs approval fingerprints, not a list of signed-in people. */
export async function reviewConnections() {
  const response = await localCall("/providers");
  if (!response.ok) throw new Error(response.data.error ?? "Could not check your connections");
  const { connected, connectionRevisions: expectedConnections, measurementRequestEstimateUsd } = response.data;
  return { connected, expectedConnections, measurementRequestEstimateUsd };
}

/** Resolve the actual desktop port; credentials only travel to verified loopback. */
export async function localCall(path: string, body?: unknown, id?: string) {
  const directory = resolve(process.env.OPENGEO_DATA_DIR ?? ".local");
  const token = readFileSync(resolve(directory, "local-session"), "utf8");
  const runtime = JSON.parse(
    readFileSync(resolve(directory, "runtime.json"), "utf8"),
  );
  const origin = new URL(runtime.origin);
  if (
    origin.protocol !== "http:" ||
    origin.hostname !== "127.0.0.1" ||
    origin.username ||
    origin.password
  )
    throw new Error("Invalid local runtime address");
  const response = await fetch(origin.origin + "/api" + path, {
    method: body ? "POST" : "GET",
    signal: AbortSignal.timeout(30000),
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      ...(body ? { "Idempotency-Key": id ?? crypto.randomUUID() } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  return { ok: response.ok, data };
}
