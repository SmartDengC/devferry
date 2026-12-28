/** Collect installed production dependency notices, not developer dependencies or private files. */
import {readFileSync, readdirSync, realpathSync, existsSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve, relative, isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=realpathSync(fileURLToPath(new URL('..',import.meta.url)));
const outside=path=>{const p=relative(root,path);return p.startsWith('..')||isAbsolute(p);};
const readJson=dir=>JSON.parse(readFileSync(join(dir,'package.json'),'utf8'));
function resolvePackage(name,from){
  for(let cur=from;!outside(cur);cur=dirname(cur)){
    const candidate=join(cur,'node_modules',name);
    if(existsSync(join(candidate,'package.json'))){
      const path=realpathSync(candidate);
      if(outside(path))throw Error('Dependency points outside repository: '+name);
      return path;
    }
    if(cur===root)break;
  }
  return undefined;
}
const seen=new Set(),notices=new Map();
function visit(dir){
  dir=realpathSync(dir);if(seen.has(dir))return;seen.add(dir);
  const pkg=readJson(dir),key=pkg.name+'@'+pkg.version;
  if(!pkg.name.startsWith('@assistant/')&&pkg.name!=='devferry'){
    const files=readdirSync(dir,{withFileTypes:true}).filter(e=>e.isFile()&&/^(license|licence|copying|notice)([._-].*)?$/i.test(e.name)).map(e=>e.name).sort();
    if(!files.length)throw Error('Missing third-party license text: '+key);
    notices.set(key,[key+' ('+(pkg.license||'see license text')+')',...files.map(name=>name+'\n'+readFileSync(join(dir,name),'utf8'))].join('\n\n'));
  }
  for(const name of [...Object.keys(pkg.dependencies||{}),...Object.keys(pkg.optionalDependencies||{}),...Object.keys(pkg.peerDependencies||{})]){
    const path=resolvePackage(name,dir);
    if(path)visit(path);
    else if(Object.hasOwn(pkg.dependencies||{},name)&&!Object.hasOwn(pkg.optionalDependencies||{},name))throw Error('Missing production dependency: '+key+' -> '+name);
  }
}
for(const p of ['packages/core','packages/ui','packages/protocol','extensions/vscode'])visit(resolve(root,p));
const output=['DevFerry third-party notices','Generated from installed locked production dependencies. Node.js has a separate full license in JetBrains distributions.','',...Array.from(notices).sort(([a],[b])=>a.localeCompare(b)).map(([,text])=>text),''].join('\n\n'+'='.repeat(72)+'\n\n');
writeFileSync(resolve(root,'extensions/vscode/dist/ThirdPartyNotices.txt'),output);
console.log('Collected '+notices.size+' third-party production licenses');
