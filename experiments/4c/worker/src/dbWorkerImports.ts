import { parentPort } from "node:worker_threads";
import { VALUE } from "./dep.js"; // a relative import, the way the rest of the backend writes it
parentPort!.postMessage({ ready: VALUE });
