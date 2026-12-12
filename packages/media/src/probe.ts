import { open, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { runMediaProcess } from './process.js';

export type MediaErrorCode = 'MEDIA_UNSUPPORTED' | 'MEDIA_METADATA_INVALID' | 'MEDIA_DECODE_FAILED' | 'MEDIA_FILE_INVALID' | 'MEDIA_TOOL_UNAVAILABLE' | 'MEDIA_TOOL_SIGNAL' | 'MEDIA_OUTPUT_LIMIT' | 'MEDIA_TIMEOUT' | 'MEDIA_CANCELLED' | 'MEDIA_PROBE_FAILED' | 'MEDIA_PROBE_OUTPUT_INVALID';
export class MediaInspectionError extends Error { constructor(readonly code: MediaErrorCode, message: string, options?: ErrorOptions) { super(message, options); this.name = 'MediaInspectionError'; } }
export class MediaInputError extends MediaInspectionError { constructor(code: 'MEDIA_UNSUPPORTED'|'MEDIA_METADATA_INVALID'|'MEDIA_DECODE_FAILED'|'MEDIA_FILE_INVALID'|'MEDIA_PROBE_FAILED', message: string, options?: ErrorOptions) { super(code,message,options); this.name='MediaInputError'; } }
export interface Inspection { width: number; height: number; durationSeconds: number; hasAudio: boolean; audioCodec: 'aac'|null; videoStreamIndex: number; audioStreamIndex: number|null; }
type Stream = { index?: number; codec_type?: string; codec_name?: string; width?: number; height?: number; pix_fmt?: string; duration?: string; start_time?: string; sample_aspect_ratio?: string; sample_rate?: string; channels?: number; color_transfer?: string; color_primaries?: string; color_space?: string; disposition?: { attached_pic?: number }; side_data_list?: Array<{ rotation?: number }> };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOptionalString(value: unknown): boolean { return value === undefined || typeof value === 'string'; }

function validateProbeShape(value: unknown): { streams: Stream[]; format: { duration?: string; start_time?: string; format_name?: string } } {
  if (!isRecord(value) || !Array.isArray(value.streams) || !isRecord(value.format)) {
    throw new MediaInspectionError('MEDIA_PROBE_OUTPUT_INVALID','ffprobe metadata is incomplete');
  }
  for (const stream of value.streams) {
    if (!isRecord(stream)
      || !Number.isSafeInteger(stream.index) || Number(stream.index) < 0
      || typeof stream.codec_type !== 'string' || !isOptionalString(stream.codec_name)
      || !isOptionalString(stream.pix_fmt) || !isOptionalString(stream.duration) || !isOptionalString(stream.start_time)
      || !isOptionalString(stream.sample_aspect_ratio) || !isOptionalString(stream.color_transfer)
      || !isOptionalString(stream.color_primaries) || !isOptionalString(stream.color_space)
      || (stream.index !== undefined && (!Number.isInteger(stream.index) || Number(stream.index) < 0))
      || (stream.width !== undefined && typeof stream.width !== 'number')
      || (stream.height !== undefined && typeof stream.height !== 'number')
      || (stream.channels !== undefined && typeof stream.channels !== 'number')
      || (stream.sample_rate !== undefined && !isOptionalString(stream.sample_rate))
      || (stream.disposition !== undefined && !isRecord(stream.disposition))
      || (stream.side_data_list !== undefined && (!Array.isArray(stream.side_data_list) || stream.side_data_list.some(item => !isRecord(item) || (item.rotation !== undefined && typeof item.rotation !== 'number'))))) {
      throw new MediaInspectionError('MEDIA_PROBE_OUTPUT_INVALID','ffprobe returned malformed stream metadata');
    }
  }
  if (typeof value.format.duration !== 'string' || typeof value.format.format_name !== 'string' || !isOptionalString(value.format.start_time)) {
    throw new MediaInspectionError('MEDIA_PROBE_OUTPUT_INVALID','ffprobe returned malformed container metadata');
  }
  return value as { streams: Stream[]; format: { duration?: string; start_time?: string; format_name?: string } };
}

function failProcess(error: unknown): never {
  if (error instanceof Error && error.name === 'AbortError') throw new MediaInspectionError('MEDIA_CANCELLED','Media inspection cancelled',{cause:error});
  if (error instanceof Error && error.name === 'MediaProcessTimeoutError') throw new MediaInspectionError('MEDIA_TIMEOUT','Media inspection timed out',{cause:error});
  if (error instanceof Error && error.name === 'MediaProcessOutputLimitError') throw new MediaInspectionError('MEDIA_OUTPUT_LIMIT','Media tool output exceeded its limit',{cause:error});
  if (error instanceof Error && 'code' in error && ['ENOENT','EACCES'].includes(String(error.code))) throw new MediaInspectionError('MEDIA_TOOL_UNAVAILABLE','Media tool could not be started',{cause:error});
  throw new MediaInspectionError('MEDIA_TOOL_SIGNAL','Media tool was interrupted',{cause:error instanceof Error?error:undefined});
}
const PROTOCOL = ['-protocol_whitelist','file','-enable_drefs','0','-use_absolute_path','0'];

export async function inspectLocalMedia(file: string, options: { ffprobePath?: string; ffmpegPath?: string; workspace: string; signal?: AbortSignal; sizeLimit?: number; durationLimit?: number } ): Promise<Inspection> {
  const requested=path.resolve(file), root=path.resolve(options.workspace);
  let absolute:string, actualRoot:string;
  try { [absolute,actualRoot]=await Promise.all([realpath(requested),realpath(root)]); } catch(e) { throw new MediaInputError('MEDIA_FILE_INVALID','Input or workspace does not resolve to a real path',{cause:e}); }
  if (!(absolute.startsWith(actualRoot+path.sep)) || !(await stat(absolute)).isFile()) throw new MediaInputError('MEDIA_FILE_INVALID','Input must be a regular file inside the inspection workspace');
  const info=await stat(absolute); if(info.size>(options.sizeLimit??500_000_000)) throw new MediaInputError('MEDIA_UNSUPPORTED','Source exceeds the byte limit');
  const h=await open(absolute,'r'); const magic=Buffer.alloc(12); try { await h.read(magic,0,12,0); } finally { await h.close(); }
  if(magic.toString('ascii',4,8)!=='ftyp') throw new MediaInputError('MEDIA_UNSUPPORTED','Input is not an ISO base media MP4');
  if(!['isom','iso2','iso3','iso4','iso5','iso6','mp41','mp42','avc1','M4V '].includes(magic.toString('ascii',8,12))) throw new MediaInputError('MEDIA_UNSUPPORTED','Unsupported MP4 major brand');
  let result;
  try { result=await runMediaProcess(options.ffprobePath??'ffprobe',['-v','error',...PROTOCOL,'-show_streams','-show_format','-of','json',absolute],{timeoutMs:30000,stderrLimit:65536,stdoutLimit:1048576,...(options.signal?{signal:options.signal}:{})}); } catch(e){ failProcess(e); }
  if(result.signal) throw new MediaInspectionError('MEDIA_TOOL_SIGNAL',`ffprobe terminated by ${result.signal}`,{cause:new Error(result.stderr)});
  if(result.code!==0) throw new MediaInputError('MEDIA_PROBE_FAILED','ffprobe rejected the input',{cause:new Error(result.stderr)});
  let raw: unknown;
  try { raw=JSON.parse(result.stdout) as unknown; } catch(e){ throw new MediaInspectionError('MEDIA_PROBE_OUTPUT_INVALID','ffprobe returned invalid JSON',{cause:e}); }
  const doc=validateProbeShape(raw);
  const streams=doc.streams, videos=streams.filter(s=>s.codec_type==='video'), audios=streams.filter(s=>s.codec_type==='audio');
  if(!String(doc.format.format_name).split(',').some(x=>['mov','mp4','m4a','3gp','3g2','mj2'].includes(x))) throw new MediaInputError('MEDIA_UNSUPPORTED','Unsupported container');
  if(videos.length!==1||audios.length>1||streams.some(s=>!['video','audio'].includes(s.codec_type??''))) throw new MediaInputError('MEDIA_UNSUPPORTED','Input must contain one video, optional one audio, and no other tracks');
  const v=videos[0]!; if(!Number.isSafeInteger(v.width)||!Number.isSafeInteger(v.height)||v.width!<=0||v.height!<=0) throw new MediaInputError('MEDIA_METADATA_INVALID','Video dimensions must be positive integers'); if(v.codec_name!=='h264'||!/^yuv420p$/.test(v.pix_fmt??'')) throw new MediaInputError('MEDIA_UNSUPPORTED','Video must be 8-bit 4:2:0 H.264');
  if(audios[0]&&audios[0].codec_name!=='aac') throw new MediaInputError('MEDIA_UNSUPPORTED','Audio must use AAC');
  const selectedStreams=[v,...audios], containerDuration=Number(doc.format.duration), containerStart=Number(doc.format.start_time??0), streamTimings=selectedStreams.map(s=>({start:Number(s.start_time??0),duration:Number(s.duration)})), durationLimit=options.durationLimit??300, sar=v.sample_aspect_ratio?.match(/^(\d+):(\d+)$/);
  if(!Number.isFinite(containerStart)||streamTimings.some(t=>!Number.isFinite(t.start))) throw new MediaInputError('MEDIA_METADATA_INVALID','Container or stream start time is invalid');
  if(!Number.isFinite(containerDuration)||containerDuration<=0||containerDuration>durationLimit||streamTimings.some(t=>!Number.isFinite(t.duration)||t.duration<=0||t.duration>durationLimit)) throw new MediaInputError('MEDIA_UNSUPPORTED','Invalid or excessive container or stream duration');
  const timelineStart=Math.min(0,containerStart,...streamTimings.map(t=>t.start)), timelineEnd=Math.max(containerStart+containerDuration,...streamTimings.map(t=>t.start+t.duration)), duration=timelineEnd-timelineStart;
  if(!Number.isFinite(duration)||duration<=0||duration>durationLimit) throw new MediaInputError('MEDIA_UNSUPPORTED','Selected streams exceed the presentation timeline limit');
  if(v.sample_aspect_ratio!==undefined&&(!sar||!Number.isSafeInteger(Number(sar[1]))||!Number.isSafeInteger(Number(sar[2]))||Number(sar[1])<=0||Number(sar[2])<=0)) throw new MediaInputError('MEDIA_METADATA_INVALID','Video sample aspect ratio must contain positive integers');
  const rotations=v.side_data_list?.flatMap(x=>x.rotation===undefined?[]:[x.rotation])??[]; if(new Set(rotations).size>1) throw new MediaInputError('MEDIA_METADATA_INVALID','Video contains contradictory display rotations');
  const rotation=rotations[0]??0; if(![0,90,180,270,-90,-180,-270].includes(rotation)) throw new MediaInputError('MEDIA_UNSUPPORTED','Unsupported display rotation');
  const swapped=Math.abs(rotation)===90, rawW=v.width!,rawH=v.height!, ratio=sar?Number(sar[1])/Number(sar[2]):1, displayW=Math.round(swapped?rawH:rawW*ratio),displayH=Math.round(swapped?rawW*ratio:rawH);
  if(!Number.isFinite(displayW)||!Number.isFinite(displayH)||displayW<=0||displayH<=0) throw new MediaInputError('MEDIA_METADATA_INVALID','Display dimensions are invalid');
  if(Math.max(displayW,displayH)>1920||Math.min(displayW,displayH)>1080) throw new MediaInputError('MEDIA_UNSUPPORTED','Display dimensions exceed 1920x1080');
  if(v.color_transfer&&['smpte2084','arib-std-b67'].includes(v.color_transfer)||v.color_primaries==='bt2020'||!['yuv420p'].includes(v.pix_fmt??'')) throw new MediaInputError('MEDIA_UNSUPPORTED','HDR or high bit depth is unsupported');
  const audio=audios[0];
  // A successful null decode can still conceal a selected stream that emitted no media.
  const frame=await runMediaProcess(options.ffmpegPath??'ffmpeg',['-nostdin','-v','error',...PROTOCOL,'-i',absolute,'-map',`0:${v.index}`,'-frames:v','1','-f','framecrc','-'],{timeoutMs:30000,stderrLimit:65536,stdoutLimit:65536,...(options.signal?{signal:options.signal}:{})}).catch(failProcess);
  if(frame.signal) throw new MediaInspectionError('MEDIA_TOOL_SIGNAL',`ffmpeg terminated by ${frame.signal}`,{cause:new Error(frame.stderr)});
  if(frame.code!==0||!frame.stdout.split('\n').some(line=>/^0,\s*\d+,/.test(line))) throw new MediaInputError('MEDIA_DECODE_FAILED','Video stream produced no decoded frame');
  if(audio){
    const samples=await runMediaProcess(options.ffmpegPath??'ffmpeg',['-nostdin','-v','error',...PROTOCOL,'-i',absolute,'-map',`0:${audio.index}`,'-t','0.02','-f','s16le','-acodec','pcm_s16le','-'],{timeoutMs:30000,stderrLimit:65536,stdoutLimit:1048576,...(options.signal?{signal:options.signal}:{})}).catch(failProcess);
    if(samples.signal) throw new MediaInspectionError('MEDIA_TOOL_SIGNAL',`ffmpeg terminated by ${samples.signal}`,{cause:new Error(samples.stderr)});
    if(samples.code!==0||samples.stdout.length===0) throw new MediaInputError('MEDIA_DECODE_FAILED','Audio stream produced no decoded samples');
  }
  const maps=['-map',`0:${v.index}`,...(audio?['-map',`0:${audio.index}`]:[])];
  try { const decoded=await runMediaProcess(options.ffmpegPath??'ffmpeg',['-nostdin','-v','error',...PROTOCOL,'-i',absolute,...maps,'-xerror','-abort_on','empty_output_stream','-f','null','-'],{timeoutMs:20*60_000,stderrLimit:65536,stdoutLimit:0,...(options.signal?{signal:options.signal}:{})}); if(decoded.signal) throw new MediaInspectionError('MEDIA_TOOL_SIGNAL',`ffmpeg terminated by ${decoded.signal}`,{cause:new Error(decoded.stderr)}); if(decoded.code!==0) throw new Error(decoded.stderr); } catch(e){ if(e instanceof MediaInspectionError) throw e; if(e instanceof Error&&['AbortError','MediaProcessTimeoutError','MediaProcessOutputLimitError'].includes(e.name)) failProcess(e); if(e instanceof Error&&'code' in e&&['ENOENT','EACCES'].includes(String(e.code))) failProcess(e); throw new MediaInputError('MEDIA_DECODE_FAILED','Selected stream decode failed',{cause:e}); }
  return {width:displayW,height:displayH,durationSeconds:duration,hasAudio:!!audio,audioCodec:audio?'aac':null,videoStreamIndex:v.index!,audioStreamIndex:audio?.index??null};
}
