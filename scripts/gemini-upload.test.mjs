import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {stageAttachments,uploadAttachments} from './gemini-upload.mjs';

function fixture(t) {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'upload-test-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.mkdirSync(path.join(root,'task'));
 fs.writeFileSync(path.join(root,'task','review.zip'),Buffer.from('PK fixture'));
 return root;
}
test('uploads snapshot only listed approved files and remove copies', t=>{
 const root=fixture(t);
 const batch=stageAttachments(root,'task',['review.zip'],true);
 assert.equal(fs.readFileSync(batch.files[0],'utf8'),'PK fixture');
 assert.deepEqual(batch.names,['review.zip']);
 fs.writeFileSync(path.join(root,'task','review.zip'),'changed');
 assert.equal(fs.readFileSync(batch.files[0],'utf8'),'PK fixture');
 batch.cleanup();
 assert.equal(fs.existsSync(batch.files[0]),false);
});
test('reject unsafe upload paths, staging root, duplicates and oversized inputs',t=>{
 const root=fixture(t);
 for(const [folder,files] of [['.',['task/review.zip']],['../',['review.zip']],['task',['../review.zip']],
 ['task',['review.zip','review.zip']],['task',['.env']],['task',['x.exe']]])
 assert.throws(()=>stageAttachments(root,folder,files,true));
 const file=path.join(root,'task','big.pdf');
 const fd=fs.openSync(file,'w');fs.ftruncateSync(fd,21*1024*1024);fs.closeSync(fd);
 assert.throws(()=>stageAttachments(root,'task',['big.pdf']),/20 MiB/);
 assert.throws(()=>stageAttachments(undefined,'task',['review.zip']),/Configure/);
 fs.linkSync(path.join(root,'task','review.zip'),path.join(root,'task','copy.zip'));
 assert.throws(()=>stageAttachments(root,'task',['review.zip']),/regular attachment/);
});

test('ambiguous upload inputs and cancellation never attach a file',async()=>{
 let attached=0;
 const page={command:async method=>{
   if(method==='DOM.getDocument')return {root:{nodeId:1}};
   if(method==='DOM.querySelectorAll')return {nodeIds:[2,3]};
   attached++;
 }};
 const batch={files:['private-snapshot.pdf'],names:['private-snapshot.pdf']};
 await assert.rejects(uploadAttachments(page,batch,new AbortController().signal),/Ambiguous/);
 const controller=new AbortController();controller.abort(new Error('Cancelled upload'));
 await assert.rejects(uploadAttachments(page,batch,controller.signal),/Cancelled upload/);
 assert.equal(attached,0);
});
test('CDP sets only approved snapshot files and waits for upload confirmation',async()=>{
 let calls=[];
 const page={
 command:async(method,args)=>{
  calls.push([method,args]);
  if(method==='DOM.getDocument')return {root:{nodeId:1}};
  if(method==='DOM.querySelectorAll')return {nodeIds:[2]};
  return {};
 },
 evaluate:async()=> 'ready'
 };
 const signal=new AbortController().signal;
 await uploadAttachments(page,{files:['snapshot.pdf'],names:['snapshot.pdf']},signal);
 assert.deepEqual(calls.at(-1),['DOM.setFileInputFiles',{nodeId:2,files:['snapshot.pdf']}]);
 page.evaluate=async()=> 'failed';
 await assert.rejects(uploadAttachments(page,{files:['x'],names:['x']},signal),/rejected/);
});

test('document input is scoped and split ZIP labels confirm upload',async()=>{
 const {runInNewContext}=await import('node:vm');
 const area={innerText:'ZIP\nreview',querySelectorAll:()=>[],querySelector:()=>null};
 const page={
   command:async(method,args)=>{
     if(method==='DOM.getDocument')return {root:{nodeId:1}};
     if(method==='DOM.querySelectorAll'){
       assert.equal(args.selector,'input-area-v2 images-files-uploader input[type=file]');
       return {nodeIds:[2]};
     }
   },
   evaluate:source=>runInNewContext(source,{document:{querySelector:q=>q==='input-area-v2'?area:null}}),
 };
 await uploadAttachments(page,{files:['snapshot'],names:['review.zip']},new AbortController().signal);
});
