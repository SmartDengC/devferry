import { createHash } from 'node:crypto';
import { readFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, copyFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const NODE_VERSION = '22.23.1';
// https://nodejs.org/dist/v22.23.1/SHASUMS256.txt
const digests = Object.freeze({
  'darwin-arm64':'ef28d8fab2c0e4314522d4bb1b7173270aa3937e93b92cb7de79c112ac1fa953',
  'darwin-x64':'b8da981b8a0b1241b70249204916da76c63573ddf5814dbd2d1e41069105cb81',
  'linux-arm64':'543fa39e57d4c07855939459a323f4deb9a79dd1bb45e6e99458b0f2de10db8d',
  'linux-x64':'7a8cb04b4a1df4eaf432125324b81b29a088e73570a23259a8de1c65d07fc129',
  'win-x64':'7df0bc9375723f4a86b3aa1b7cc73342423d9677a8df4538aca31a049e309c29',
});
export function runtimeSpec(target) {
  if (!Object.hasOwn(digests,target)) throw Error('Unsupported runtime target: '+target);
  const prefix='node-v'+NODE_VERSION+'-'+target, windows=target.startsWith('win-');
  const file=prefix+(windows?'.zip':'.tar.gz');
  return {prefix,file,sha256:digests[target],binary:windows?'node.exe':'bin/node',name:windows?'node.exe':'node',url:'https://nodejs.org/dist/v'+NODE_VERSION+'/'+file};
}
export function platformTarget(platform=process.platform,arch=process.arch) {
  const target=(platform==='win32'?'win':platform)+'-'+arch;
  runtimeSpec(target);return target;
}
export function sha256File(path) { return createHash('sha256').update(readFileSync(path)).digest('hex'); }
export function verifyArchive(path,target) {
  if (sha256File(path)!==runtimeSpec(target).sha256) throw Error('Official archive SHA-256 mismatch: '+target);
}
function run(command,args){
  const r=spawnSync(command,args,{stdio:'inherit'});
  if(r.error)throw r.error;if(r.status!==0)throw Error(command+' failed: '+r.status);
}
// Only the fixed, reviewed binary and license paths are extracted after checking the pinned archive.
export function prepareRuntime(target,output,cache) {
  const spec=runtimeSpec(target);mkdirSync(cache,{recursive:true});
  const archive=join(cache,spec.file);
  if(!existsSync(archive)){
    const tmp=mkdtempSync(join(cache,'download-'));
    try {
      const path=join(tmp,spec.file);
      run('curl',['--fail','--silent','--show-error','--proto','=https','--connect-timeout','20','--max-time','300','--output',path,spec.url]);
      verifyArchive(path,target);renameSync(path,archive);
    }finally{rmSync(tmp,{recursive:true,force:true});}
  }
  verifyArchive(archive,target);
  const tmp=mkdtempSync(join(tmpdir(),'devferry-runtime-'));
  try{
    run('tar',['-xf',archive,'-C',tmp,spec.prefix+'/'+spec.binary,spec.prefix+'/LICENSE']);
    const binary=join(tmp,spec.prefix,spec.binary);
    // A stage directory is rebuilt on every call, never reused as trusted input.
    mkdirSync(output,{recursive:true});
    copyFileSync(binary,join(output,spec.name));
    copyFileSync(join(tmp,spec.prefix,'LICENSE'),join(output,'LICENSE'));
    writeFileSync(join(output,'runtime.properties'),[
      'version='+NODE_VERSION,'target='+target,'filename='+spec.name,'sha256='+sha256File(binary),'archiveSha256='+spec.sha256,''
    ].join('\n'));
    console.log('Prepared verified Node '+NODE_VERSION+' '+target);
  }finally{rmSync(tmp,{recursive:true,force:true});}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const target=process.argv[2]||platformTarget();
  const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
  prepareRuntime(target,resolve(root,'extensions/jetbrains/build/runtime',target),resolve(root,'extensions/jetbrains/build/runtime-cache'));
}
