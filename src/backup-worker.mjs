import { parentPort, workerData } from 'node:worker_threads';
import { maybeBackupSession } from './backup.mjs';

if (parentPort) parentPort.postMessage(maybeBackupSession(workerData));
