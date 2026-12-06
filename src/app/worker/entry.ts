/**
 * The worker bundle's entry (esbuild.config.mjs, `virtual:worker`): expose
 * the composition root to the main thread. Nothing else runs at load.
 */
import * as Comlink from "comlink";

import { createAppWorker } from "app/worker";

Comlink.expose(createAppWorker(self));
