// How styles.css is built: src/app/main/styles.css and the files it imports.

import esbuild from "esbuild";

/** esbuild options; paths are from the repository root. */
export const STYLES = {
    entryPoints: ["src/app/main/styles.css"],
    bundle: true,
};

/** The text of styles.css, from src/ as it is now. */
export async function bundleStyles(root) {
    const result = await esbuild.build({
        ...STYLES,
        absWorkingDir: root,
        write: false,
    });
    return result.outputFiles[0].text;
}
