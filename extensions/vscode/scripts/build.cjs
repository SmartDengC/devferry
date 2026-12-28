const {build}=require("esbuild");
const {cp,rm,mkdir}=require("node:fs/promises");
const path=require("node:path");
(async()=>{
  const dir=path.resolve(__dirname,"..");
  const dist=path.join(dir,"dist");
  await rm(dist,{recursive:true,force:true});await mkdir(dist,{recursive:true});
  await build({entryPoints:[path.join(dir,"src/extension.ts")],outfile:path.join(dist,"extension.js"),bundle:true,platform:"node",target:"node22",format:"cjs",external:["vscode"],legalComments:"eof"});
  await cp(path.resolve(dir,"../../packages/ui/dist"),path.join(dist,"ui"),{recursive:true});
  await import("../../../scripts/third-party-notices.mjs");
})().catch(e=>{console.error(e);process.exitCode=1});
