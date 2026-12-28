import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {platformTarget,runtimeSpec,prepareRuntime} from './runtime.mjs';

const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
const args=process.argv.slice(2).filter(a=>a!=="--");
const target=args.find(a=>!a.startsWith('--'))||platformTarget();
if(args.some(a=>a.startsWith('--')&&a!=='--verify'))throw Error('Unknown packaging option');
const spec=runtimeSpec(target),ide=resolve(root,'extensions/jetbrains');
const stage=resolve(ide,'build/runtime',target);
prepareRuntime(target,stage,resolve(ide,'build/runtime-cache'));
const gradle=['--no-daemon','-PruntimeTarget='+target];
const env={...process.env};
if(process.env.DEVFERRY_LOCAL_IDE)env.ORG_GRADLE_PROJECT_localIdePath=process.env.DEVFERRY_LOCAL_IDE;
if(target===platformTarget()){
  env.ORG_GRADLE_PROJECT_smokeNode=resolve(stage,spec.name);
  env.ORG_GRADLE_PROJECT_smokeEntry=resolve(root,'packages/core/dist/stdio.cjs');
  gradle.push('test');
}
gradle.push('buildPlugin','verifyPluginStructure');
if(args.includes('--verify'))gradle.push('verifyPlugin');
// On Windows Gradle's fixed, repository-owned batch launcher runs via cmd.
const command=process.platform==='win32'?'gradlew.bat':'./gradlew';
const result=spawnSync(command,gradle,{cwd:ide,env,stdio:'inherit',shell:process.platform==='win32'});
if(result.error)throw result.error;
if(result.status!==0)process.exit(result.status||1);
