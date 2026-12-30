// Builds the Android app with the Java kit and Google's build tools, without
// Gradle or any library.
//
//   node android/build.mjs --jdk <folder> --platform <folder> --tools <folder>
//
// The result is android/build/jarvis.apk. The signing key is created once in
// android/signing and is never shared. Keep that folder: Android only installs
// an update that is signed with the same key.
import {execFile} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {promisify} from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here=path.dirname(fileURLToPath(import.meta.url)), windows=process.platform==='win32', exe=windows?'.exe':'';
const option=name=>{const i=process.argv.indexOf('--'+name);if(i===-1||!process.argv[i+1])throw Error('Add --'+name+' and its folder');return path.resolve(process.argv[i+1])};
const jdk=option('jdk'), platform=option('platform'), tools=option('tools');
const out=path.join(here,'build'), jar=path.join(platform,'android.jar'), java=path.join(jdk,'bin','java'+exe);
const run=async(file,args,options={})=>{
  try{return (await promisify(execFile)(file,args,{maxBuffer:16*1024*1024,windowsHide:true,...options})).stdout}
  catch(error){throw Error(path.basename(file)+' failed\n'+(error.stdout||'')+(error.stderr||error.message))}
};
const files=async(dir,end)=>(await fs.readdir(dir,{recursive:true})).filter(f=>f.endsWith(end)).map(f=>path.join(dir,f));

await fs.rm(out,{recursive:true,force:true});
for(const dir of ['res/drawable-nodpi','java','classes','test','dex'])await fs.mkdir(path.join(out,dir),{recursive:true});

// The address rules decide where the access key may go. Test them first.
await run(path.join(jdk,'bin','javac'+exe),['-d',path.join(out,'test'),path.join(here,'src/app/jarvis/phone/Address.java'),path.join(here,'test/AddressTest.java')]);
console.log((await run(java,['-cp',path.join(out,'test'),'app.jarvis.phone.AddressTest'])).trim());

await fs.cp(path.join(here,'res'),path.join(out,'res'),{recursive:true});
await fs.copyFile(path.join(here,'../public/icons/icon-maskable-512.png'),path.join(out,'res/drawable-nodpi/icon_image.png'));
await run(path.join(tools,'aapt2'+exe),['compile','--dir',path.join(out,'res'),'-o',path.join(out,'res.zip')]);
await run(path.join(tools,'aapt2'+exe),['link','-I',jar,'--manifest',path.join(here,'AndroidManifest.xml'),'--min-sdk-version','30','--target-sdk-version','36',
  '--java',path.join(out,'java'),'-o',path.join(out,'plain.apk'),path.join(out,'res.zip')]);
await run(path.join(jdk,'bin','javac'+exe),['-source','17','-target','17','-Xlint:all,-options,-serial','-Werror','-classpath',jar,'-d',path.join(out,'classes'),
  ...await files(path.join(here,'src'),'.java'),...await files(path.join(out,'java'),'.java')]);
await run(java,['-cp',path.join(tools,'lib','d8.jar'),'com.android.tools.r8.D8','--release','--min-api','30','--lib',jar,'--output',path.join(out,'dex'),...await files(path.join(out,'classes'),'.class')]);
await run(path.join(jdk,'bin','jar'+exe),['uf',path.join(out,'plain.apk'),'-C',path.join(out,'dex'),'classes.dex']);
await run(path.join(tools,'zipalign'+exe),['-P','16','-f','4',path.join(out,'plain.apk'),path.join(out,'jarvis.apk')]);

const signing=path.join(here,'signing'), key=path.join(signing,'jarvis.p12'), secret=path.join(signing,'password.txt');
await fs.mkdir(signing,{recursive:true});
if(!await fs.access(key).then(()=>true,()=>false)){
  await fs.writeFile(secret,randomBytes(24).toString('base64url'),{mode:0o600,flag:'wx'});
  await run(path.join(jdk,'bin','keytool'+exe),['-genkeypair','-keystore',key,'-storetype','PKCS12','-storepass:file',secret,'-alias','jarvis','-keyalg','RSA','-keysize','3072','-validity','10950','-dname','CN=Jarvis']);
}
await run(java,['-jar',path.join(tools,'lib','apksigner.jar'),'sign','--ks',key,'--ks-pass','file:'+secret,'--ks-key-alias','jarvis',path.join(out,'jarvis.apk')]);
console.log((await run(java,['-jar',path.join(tools,'lib','apksigner.jar'),'verify','--print-certs',path.join(out,'jarvis.apk')])).split('\n')[1].trim());
const badging=await run(path.join(tools,'aapt2'+exe),['dump','badging',path.join(out,'jarvis.apk')]);
console.log(badging.split('\n').filter(l=>/^(package|minSdk|targetSdk|uses-permission|launchable)/.test(l)).join('\n'));
console.log('Built android/build/jarvis.apk,',Math.round((await fs.stat(path.join(out,'jarvis.apk'))).size/1024),'KB');
