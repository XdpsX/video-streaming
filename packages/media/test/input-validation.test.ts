import assert from 'node:assert/strict';
import { access, chmod, copyFile, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { inspectLocalMedia } from '../src/probe.js';
import { runMediaProcess } from '../src/process.js';

test('accepts H.264/AAC and silent MP4; rejects wrong container and files outside workspace', async (t) => {
  const dir=await mkdtemp(path.join(os.tmpdir(),'media-inspection-')); t.after(()=>rm(dir,{recursive:true,force:true}));
  const gen=(name:string,args:string[])=>{const r=spawnSync('ffmpeg',['-nostdin','-hide_banner','-loglevel','error','-y',...args,path.join(dir,name)],{encoding:'utf8'}); if(r.status!==0) throw new Error(r.stderr);};
  const src=['-f','lavfi','-i','testsrc2=size=640x360:rate=24:duration=1'];
  gen('av.mp4',[...src,'-f','lavfi','-i','sine=frequency=440:duration=1','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac']);
  gen('silent.mp4',[...src,'-c:v','libx264','-pix_fmt','yuv420p']);
  gen('480p.mp4',['-f','lavfi','-i','testsrc2=size=640x480:rate=24:duration=1','-c:v','libx264','-pix_fmt','yuv420p']);
  gen('below-360.mp4',['-f','lavfi','-i','testsrc2=size=320x240:rate=24:duration=1','-c:v','libx264','-pix_fmt','yuv420p']);
  gen('wrong-codec.mp4',[...src,'-c:v','mpeg4','-q:v','5']);
  gen('wrong.mkv',[...src,'-c:v','libx264','-pix_fmt','yuv420p','-f','matroska']);
  gen('quicktime.mov',[...src,'-c:v','libx264','-pix_fmt','yuv420p','-f','mov','-brand','qt']);
  gen('sar.mp4',[...src,'-vf','setsar=2/1','-c:v','libx264','-pix_fmt','yuv420p']);
  gen('sar-rotation-source.mp4',[...src,'-vf','setsar=2/1','-c:v','libx264','-pix_fmt','yuv420p']);
  gen('rotation.mp4',[...src,'-c:v','libx264','-pix_fmt','yuv420p','-metadata:s:v:0','rotate=90']);
  // Remux stream-copy is required for ffmpeg to write the display matrix into tkhd.
  spawnSync('ffmpeg',['-nostdin','-hide_banner','-loglevel','error','-y','-i',path.join(dir,'silent.mp4'),'-c','copy','-metadata:s:v:0','rotate=90',path.join(dir,'rotation-real.mp4')]);
  for(const angle of ['180','270']) { const rotated=spawnSync('ffmpeg',['-nostdin','-hide_banner','-loglevel','error','-y','-i',path.join(dir,'sar-rotation-source.mp4'),'-c','copy','-metadata:s:v:0',`rotate=${angle}`,path.join(dir,`rotation-${angle}.mp4`)],{encoding:'utf8'}); if(rotated.status!==0) throw new Error(rotated.stderr); }
  gen('high10.mp4',[...src,'-c:v','libx264','-profile:v','high10','-pix_fmt','yuv420p10le']);
  gen('hdr.mp4',[...src,'-c:v','libx264','-pix_fmt','yuv420p','-color_primaries','bt2020','-color_trc','smpte2084','-colorspace','bt2020nc']);
  gen('two-audio.mp4',[...src,'-f','lavfi','-i','sine=duration=1','-f','lavfi','-i','sine=frequency=880:duration=1','-map','0:v','-map','1:a','-map','2:a','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac']);
  gen('two-video.mp4',['-f','lavfi','-i','testsrc2=size=640x360:rate=24:duration=1','-f','lavfi','-i','color=c=blue:s=32x32:r=1:d=1','-map','0:v','-map','1:v','-c:v','libx264','-pix_fmt','yuv420p']);
  const subtitle=path.join(dir,'captions.srt'); await writeFile(subtitle,'1\n00:00:00,000 --> 00:00:00,500\ncaption\n');
  gen('subtitle-track.mp4',[...src,'-i',subtitle,'-map','0:v','-map','1:s','-c:v','libx264','-pix_fmt','yuv420p','-c:s','mov_text']);
  gen('cover.jpg',['-f','lavfi','-i','color=c=red:s=32x32:d=1','-frames:v','1','-threads','1','-c:v','mjpeg']);
  const cover=spawnSync('ffmpeg',['-nostdin','-hide_banner','-loglevel','error','-y','-i',path.join(dir,'silent.mp4'),'-i',path.join(dir,'cover.jpg'),'-map','0:v:0','-map','1:v:0','-c:v:0','copy','-c:v:1','mjpeg','-disposition:v:1','attached_pic',path.join(dir,'attached-picture.mp4')],{encoding:'utf8'}); if(cover.status!==0) throw new Error(cover.stderr);
  const av=await inspectLocalMedia(path.join(dir,'av.mp4'),{workspace:dir}); assert.equal(av.hasAudio,true); assert.deepEqual([av.width,av.height],[640,360]);
  const specialName=path.join(dir,'valid clip [local] #1.mp4'); await copyFile(path.join(dir,'av.mp4'),specialName); assert.equal((await inspectLocalMedia(specialName,{workspace:dir})).hasAudio,true);
  assert.equal((await inspectLocalMedia(path.join(dir,'silent.mp4'),{workspace:dir})).hasAudio,false);
  const p480=await inspectLocalMedia(path.join(dir,'480p.mp4'),{workspace:dir}); assert.deepEqual([p480.width,p480.height],[640,480]);
  const small=await inspectLocalMedia(path.join(dir,'below-360.mp4'),{workspace:dir}); assert.deepEqual([small.width,small.height],[320,240]);
  const sar=await inspectLocalMedia(path.join(dir,'sar.mp4'),{workspace:dir}); assert.equal(sar.width,1280);
  const rotated=await inspectLocalMedia(path.join(dir,'rotation-real.mp4'),{workspace:dir}); assert.deepEqual([rotated.width,rotated.height],[360,640]);
  for(const angle of ['180','270']) { const result=await inspectLocalMedia(path.join(dir,`rotation-${angle}.mp4`),{workspace:dir}); assert.deepEqual([result.width,result.height],[angle==='270'?360:1280,angle==='270'?1280:360]); }
  await assert.rejects(inspectLocalMedia(path.join(dir,'high10.mp4'),{workspace:dir}),{code:'MEDIA_UNSUPPORTED'});
  await assert.rejects(inspectLocalMedia(path.join(dir,'hdr.mp4'),{workspace:dir}),{code:'MEDIA_UNSUPPORTED'});
  await assert.rejects(inspectLocalMedia(path.join(dir,'wrong-codec.mp4'),{workspace:dir}),{code:'MEDIA_UNSUPPORTED'});
  await assert.rejects(inspectLocalMedia(path.join(dir,'two-audio.mp4'),{workspace:dir}),{code:'MEDIA_UNSUPPORTED'});
  for(const unusual of ['two-video.mp4','subtitle-track.mp4','attached-picture.mp4']) await assert.rejects(inspectLocalMedia(path.join(dir,unusual),{workspace:dir}),{code:'MEDIA_UNSUPPORTED'});
  const avSize=(await stat(path.join(dir,'av.mp4'))).size;
  assert.equal((await inspectLocalMedia(path.join(dir,'av.mp4'),{workspace:dir,sizeLimit:avSize})).hasAudio,true);
  await assert.rejects(inspectLocalMedia(path.join(dir,'av.mp4'),{workspace:dir,sizeLimit:avSize-1}),{code:'MEDIA_UNSUPPORTED'});
  await assert.rejects(inspectLocalMedia(path.join(dir,'wrong.mkv'),{workspace:dir}),{code:'MEDIA_UNSUPPORTED'});
  await assert.rejects(inspectLocalMedia(path.join(dir,'quicktime.mov'),{workspace:dir}),{code:'MEDIA_UNSUPPORTED'});
  if(process.platform!=='win32') {
    const fakeProbe=path.join(dir,'data-track-probe.mjs');
    const probeJson={streams:[{index:0,codec_type:'video',codec_name:'h264',width:640,height:360,pix_fmt:'yuv420p',duration:'1',sample_aspect_ratio:'1:1'},{index:1,codec_type:'data',codec_name:'bin_data'}],format:{duration:'1',format_name:'mov,mp4,m4a,3gp,3g2,mj2'}};
    await writeFile(fakeProbe,`#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(JSON.stringify(probeJson))});\n`); await chmod(fakeProbe,0o755);
    await assert.rejects(inspectLocalMedia(path.join(dir,'av.mp4'),{workspace:dir,ffprobePath:fakeProbe}),{code:'MEDIA_UNSUPPORTED'});
  }
  const other=await mkdtemp(path.join(os.tmpdir(),'media-outside-')); t.after(()=>rm(other,{recursive:true,force:true}));
  await assert.rejects(inspectLocalMedia(path.join(dir,'av.mp4'),{workspace:other}),{code:'MEDIA_FILE_INVALID'});
  const outside=await mkdtemp(path.join(os.tmpdir(),'media-symlink-target-')); t.after(()=>rm(outside,{recursive:true,force:true}));
  const link=path.join(dir,'linked.mp4'); await copyFile(path.join(dir,'av.mp4'),path.join(outside,'av.mp4')); await symlink(path.join(outside,'av.mp4'),link);
  await assert.rejects(inspectLocalMedia(link,{workspace:dir}),{code:'MEDIA_FILE_INVALID'});
  await assert.rejects(inspectLocalMedia(path.join(dir,'av.mp4'),{workspace:dir,sizeLimit:1}),{code:'MEDIA_UNSUPPORTED'});
  await assert.rejects(inspectLocalMedia(path.join(dir,'av.mp4'),{workspace:dir,durationLimit:0.5}),{code:'MEDIA_UNSUPPORTED'});
  await writeFile(path.join(dir,'broken.mp4'),Buffer.from('0000ftypbroken')); await assert.rejects(inspectLocalMedia(path.join(dir,'broken.mp4'),{workspace:dir}),{code:'MEDIA_UNSUPPORTED'});
});

test('probe and decode tools cannot fetch playlist URLs over HTTP', async (t) => {
  let requests=0; const server=createServer((_req,res)=>{requests++;res.end('unexpected');}); await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>server.close()); const address=server.address(); assert.ok(address&&typeof address!=='string');
  const dir=await mkdtemp(path.join(os.tmpdir(),'media-local-only-')); t.after(()=>rm(dir,{recursive:true,force:true}));
  const playlist=path.join(dir,'external.m3u8'); await writeFile(playlist,`#EXTM3U\n#EXTINF:1,\nhttp://127.0.0.1:${address.port}/segment.ts\n#EXT-X-ENDLIST\n`);
  const localOnly=['-protocol_whitelist','file'];
  const probe=await runMediaProcess('ffprobe',['-v','error',...localOnly,'-show_format','-of','json',playlist],{timeoutMs:5000,stderrLimit:4096,stdoutLimit:4096}); assert.notEqual(probe.code,0);
  const decode=await runMediaProcess('ffmpeg',['-nostdin','-v','error',...localOnly,'-i',playlist,'-f','null','-'],{timeoutMs:5000,stderrLimit:4096,stdoutLimit:0}); assert.notEqual(decode.code,0);
  assert.equal(requests,0);
});

test('inspection cancellation waits for and reaps the active probe child', async (t) => {
  if(process.platform==='win32') { t.skip('Executable probe stubs use a POSIX shebang; pinned Linux suite covers this contract'); return; }
  const dir=await mkdtemp(path.join(os.tmpdir(),'media-cancel-child-')); t.after(()=>rm(dir,{recursive:true,force:true}));
  const media=path.join(dir,'valid.mp4');
  const encoded=spawnSync('ffmpeg',['-nostdin','-hide_banner','-loglevel','error','-f','lavfi','-i','color=s=16x16:r=1:d=1','-c:v','libx264','-pix_fmt','yuv420p','-threads','1',media],{encoding:'utf8'}); if(encoded.status!==0) throw new Error(encoded.stderr);
  const pidFile=path.join(dir,'probe.pid'), fakeProbe=path.join(dir,'slow-probe.cjs');
  await writeFile(fakeProbe,`#!/usr/bin/env node\nconst fs=require('node:fs'); fs.writeFileSync(${JSON.stringify(pidFile)},String(process.pid)); setInterval(()=>{},1000);\n`); await chmod(fakeProbe,0o755);
  const controller=new AbortController();
  const inspection=inspectLocalMedia(media,{workspace:dir,ffprobePath:fakeProbe,signal:controller.signal});
  const deadline=Date.now()+3000;
  while(Date.now()<deadline) { try { await access(pidFile); break; } catch { await new Promise(resolve=>setTimeout(resolve,10)); } }
  const pidText=await readFile(pidFile,'utf8'); controller.abort();
  await assert.rejects(inspection,{code:'MEDIA_CANCELLED'});
  assert.throws(()=>process.kill(Number(pidText),0),{code:'ESRCH'});
});
