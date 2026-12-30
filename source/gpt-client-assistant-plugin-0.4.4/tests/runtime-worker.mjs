import { AssistantRuntime } from "../desktop/runtime.mjs";

const [dataDirectory, countArgument] = process.argv.slice(2);
const count = Number(countArgument);
if (!dataDirectory || !Number.isInteger(count) || count < 1 || count > 100) {
  throw new TypeError("Usage: runtime-worker.mjs <dataDirectory> <recordCount>");
}

const runtime = new AssistantRuntime({ dataDir: dataDirectory });
await runtime.initialize();
for (let index = 0; index < count; index += 1) {
  await runtime.dispatch({
    type: "team.record",
    event: "cross-process-test",
    detail: { worker: process.pid, index }
  });
}
