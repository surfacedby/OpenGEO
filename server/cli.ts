import { readFileSync } from "node:fs";
import { localCall, reviewConnections, submission } from "./local-client.js";
const [command = "projects", ...args] = process.argv.slice(2);
async function call(path: string, body?: unknown, id?: string) {
  const { ok, data } = await localCall(path, body, id);
  if (!ok) throw new Error(data.error ?? "Request failed");
  return data;
}
if (command === "projects")
  console.log(JSON.stringify(await call("/projects"), null, 2));
else if (command === "connections")
  console.log(JSON.stringify(await reviewConnections(), null, 2));
else if (command === "workspace")
  console.log(
    JSON.stringify(await call("/projects/" + args[0] + "/workspace"), null, 2),
  );
else if (command === "job")
  console.log(JSON.stringify(await call("/jobs/" + args[0]), null, 2));
else if (command === "review")
  console.log(JSON.stringify(await call("/jobs/" + args[0] + "/resume-preview"), null, 2));
else if (command === "recover-console") {
  if (!args[0]) throw new Error("Pass the job ID from a blocked Console check");
  console.log(JSON.stringify(await call("/jobs/" + args[0] + "/recover-console-submission", {}), null, 2));
}
else if (command === "cancel")
  console.log(JSON.stringify(await call("/jobs/" + args[0] + "/cancel", {}), null, 2));
else if (command === "resume") {
  if (!args[0] || !args[1]) throw new Error("Pass the job ID and an approval JSON file");
  console.log(JSON.stringify(await call("/jobs/" + args[0] + "/resume", JSON.parse(readFileSync(args[1], "utf8"))), null, 2));
}
else if (command === "run") {
  if (!args[0])
    throw new Error(
      "Pass a JSON request file, never credentials on the command line",
    );
  console.log(
    JSON.stringify(
      await call("/jobs", ...submission(JSON.parse(readFileSync(args[0], "utf8")))),
      null,
      2,
    ),
  );
} else if (command === "asks") {
  if (!args[0]) throw new Error("Pass the project ID, and an ask ID to read one ask");
  console.log(JSON.stringify(await call("/projects/" + args[0] + "/asks" + (args[1] ? "/" + args[1] : "")), null, 2));
} else if (command === "ask-engines") {
  if (!args[0]) throw new Error("Pass the project ID");
  console.log(JSON.stringify(await call("/projects/" + args[0] + "/asks/engines"), null, 2));
} else if (command === "estimate-ask") {
  if (!args[0] || !args[1]) throw new Error("Pass the project ID and a JSON file with question and engines");
  console.log(JSON.stringify(await call("/projects/" + args[0] + "/asks/estimate", JSON.parse(readFileSync(args[1], "utf8"))), null, 2));
} else if (command === "ask") {
  if (!args[0] || !args[1]) throw new Error("Pass the project ID and a JSON file with question, engines and maxCostUsd");
  console.log(JSON.stringify(await call("/projects/" + args[0] + "/asks", ...submission(JSON.parse(readFileSync(args[1], "utf8")))), null, 2));
} else if (command === "schedule") {
  if (!args[0]) throw new Error("Pass a schedule JSON file");
  console.log(
    JSON.stringify(
      await call("/schedules", ...submission(JSON.parse(readFileSync(args[0], "utf8")))),
      null,
      2,
    ),
  );
} else
  throw new Error(
    "Commands: projects, connections, workspace <id>, job <id>, review <id>, recover-console <id>, resume <id> <approval.json>, cancel <id>, run <file.json>, schedule <file.json>, ask-engines <project>, estimate-ask <project> <estimate.json>, ask <project> <ask.json>, asks <project> [ask]",
  );
