/** macOS-only native acceptance against the packaged ZIP, in a fresh IDE profile.
 * The companion startup activity comes ONLY from test classes, never the release JAR.
 * No keyboard/mouse automation, user IDE config or real provider traffic.
 */
const fs=require("node:fs");
const path=require("node:path");
const os=require("node:os");
const {spawn,spawnSync}=require("node:child_process");
const assert=require("node:assert/strict");
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const root=path.resolve(__dirname,"../../..");
const version=require(path.join(root,"package.json")).version;
const ide=process.env.DEVFERRY_LOCAL_IDE||"/Applications/IntelliJ IDEA.app";
const contents=path.join(ide,"Contents");
const launcher=path.join(contents,"MacOS","idea");
const target=process.arch==="arm64"?"darwin-arm64":"darwin-x64";
const artifact=path.join(root,"extensions/jetbrains/build/distributions",`devferry-jetbrains-${version}-${target}.zip`);
const classes=path.join(root,"extensions/jetbrains/build/classes/kotlin/test");
const testClass="io/github/smartdengc/devferry/SmokeStartupActivity";
function run(command,args,options={}){
  const result=spawnSync(command,args,{stdio:"inherit",...options});
  if(result.error)throw result.error;
  if(result.status!==0)throw new Error(command+" failed: "+result.status);
}
async function until(fn,label,deadlineMs=60000){
  const deadline=Date.now()+deadlineMs;
  while(Date.now()<deadline){
    const result=await fn();
    if(result){
      return result;
    }
    await wait(200);
  }
  throw new Error("Timed out: "+label);
}
async function closeProcess(child){
  if(child.exitCode!==null||child.signalCode!==null)return;
  child.kill("SIGTERM");
  await Promise.race([new Promise(resolve=>child.once("exit",resolve)),wait(8000)]);
  if(child.exitCode===null&&child.signalCode===null){
    child.kill("SIGKILL");
    await new Promise(resolve=>child.once("exit",resolve));
  }
}
(async()=>{
  assert.equal(process.platform,"darwin");
  for(const p of [launcher,artifact,path.join(classes,testClass+".class")])assert.ok(fs.existsSync(p),`Build plugin/test classes first: ${p}`);
  const sandbox=fs.mkdtempSync(path.join(os.tmpdir(),"devferry-p6-native-idea-"));
  const config=path.join(sandbox,"config"),system=path.join(sandbox,"system"),plugins=path.join(sandbox,"plugins");
  const helper=path.join(sandbox,"helper"),project=path.join(sandbox,"project"),log=path.join(sandbox,"log");
  for(const p of [config,system,plugins,helper,project,log,path.join(config,"options"),path.join(helper,"META-INF")])fs.mkdirSync(p,{recursive:true});
  console.log("Isolated IDEA fixture:",sandbox);
  fs.writeFileSync(path.join(project,"example.kt"),"val example = 42\n");
  // Avoid importing settings/licensing from a daily IDE; Community-compatible plugins suffice.
  fs.writeFileSync(path.join(config,"disabled_plugins.txt"),"com.intellij.modules.ultimate\ni18n.locale\n");
  fs.writeFileSync(path.join(config,"options","ide.general.xml"),'<application><component name="Registry"><entry key="ide.experimental.ui" value="true" source="SYSTEM" /></component></application>');
  const vm=path.join(sandbox,"idea.vmoptions");
  const baseVm=fs.readFileSync(path.join(contents,"bin","idea.vmoptions"),"utf8")+"\n"+[
    "idea.config.path="+config,"idea.system.path="+system,"idea.plugins.path="+plugins,
    "idea.trust.all.projects=true","idea.initially.ask.config=false","idea.auto.update.plugins=false",
    "devferry.chat.autoOpen=true","devferry.chat.debug=true","ide.browser.jcef.debug.port.random.enabled=true"
  ].map(v=>"-D"+v).join("\n")+"\n";
  // Install the real distribution in the isolated plugin folder. Prepare a separate
  // throwaway test-only startup helper that opens and selects our synthetic fixture.
  run("/usr/bin/ditto",["-x","-k",artifact,plugins]);
  fs.writeFileSync(path.join(helper,"META-INF","plugin.xml"),`<idea-plugin><id>devferry.test.p6.fixture</id><name>DevFerry synthetic test startup</name><version>1.0</version><vendor>DevFerry tests</vendor><depends>com.intellij.modules.platform</depends><depends>io.github.smartdengc.devferry</depends><extensions defaultExtensionNs="com.intellij"><postStartupActivity implementation="io.github.smartdengc.devferry.SmokeStartupActivity"/></extensions></idea-plugin>`);
  const helperClassDir=path.join(classes,path.dirname(testClass));
  for(const filename of fs.readdirSync(helperClassDir).filter(n=>n.startsWith("SmokeStartupActivity")&&n.endsWith(".class"))){
    const dest=path.join(helper,path.dirname(testClass),filename);
    fs.mkdirSync(path.dirname(dest),{recursive:true});
    fs.copyFileSync(path.join(helperClassDir,filename),dest);
  }
  const helperPlugin=path.join(plugins,"devferry-test-fixture","lib");
  fs.mkdirSync(helperPlugin,{recursive:true});
  run("/usr/bin/zip",["-q","-r",path.join(helperPlugin,"fixture.jar"),"."],{cwd:helper});
  let child;
  const state=path.join(sandbox,"state.json");
  const isolatedEnv={HOME:process.env.HOME,USER:process.env.USER,LOGNAME:process.env.LOGNAME,TMPDIR:os.tmpdir(),PATH:"/usr/bin:/bin:/usr/sbin:/sbin",IDEA_VM_OPTIONS:vm,LANG:"en_US.UTF-8"};
  try{
    for(const mode of ["create","restore"]){
      const modeLog=path.join(log,mode);fs.mkdirSync(modeLog);
      fs.writeFileSync(vm,baseVm+"-Didea.log.path="+modeLog+"\n");
      const logFile=path.join(modeLog,"idea.log");
      const logfile=fs.openSync(path.join(sandbox,mode+"-launcher.log"),"w");
      try{child=spawn(launcher,[project],{env:isolatedEnv,stdio:["ignore",logfile,logfile]});}finally{fs.closeSync(logfile);}
      child.on("error",e=>console.error("IDEA launch:",e.message));
      const port=await until(()=>{
        if(child.exitCode!==null||child.signalCode!==null)throw new Error("IDEA exited before JCEF loaded");
        if(!fs.existsSync(logFile))return 0;
        return Number([...fs.readFileSync(logFile,"utf8").matchAll(/DEVFERRY_P4_CDP_PORT=(\d+)/g)].at(-1)?.[1]||0);
      },"isolated JCEF debug port",90000);
      run(process.execPath,[path.join(__dirname,"test-ide.cjs")],{env:{...isolatedEnv,DEVFERRY_JCEF_PORT:String(port),DEVFERRY_TEST_STATE:state,DEVFERRY_TEST_MODE:mode,DEVFERRY_RELEASE_MATRIX:"1"},timeout:180000});
      await closeProcess(child);
      child=undefined;
      // Allow OS/JBR config locks to release before reopening; no daily process is stopped.
      await wait(1200);
    }
    console.log("PASS: real installed IDEA ZIP, isolated startup/restore and mock matrix.");
  }finally{if(child)await closeProcess(child);}
})().catch(error=>{console.error(error);process.exitCode=1});
