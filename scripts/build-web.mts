import {buildWorkbenchWeb} from "./build-workbench-composition.mts";
const receipt = await buildWorkbenchWeb() as unknown as {status: string; output: string; cacheHit: boolean};
console.log(JSON.stringify({status: receipt.status, output: receipt.output, cacheHit: receipt.cacheHit}));
