/** The worker bundle as source text (esbuild.config.mjs, inlineWorkerPlugin). */
declare module "virtual:worker" {
    const workerCode: string;
    export default workerCode;
}
