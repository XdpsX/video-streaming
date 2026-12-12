import { chmod, mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { spawnSync } from 'node:child_process';

const output = process.argv[2] ?? await mkdtemp(path.join(os.tmpdir(), 'media-fixtures-'));
await mkdir(output, { recursive: true });

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 30000 });
  if (result.status !== 0) throw new Error(`${command} failed: ${result.stderr}`);
}

function ffmpeg(args) { run('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', ...args]); }

function boxes(bytes, start, end) {
  const found = [];
  for (let offset = start; offset + 8 <= end;) {
    const size32 = bytes.readUInt32BE(offset);
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    const header = size32 === 1 ? 16 : 8;
    const size = size32 === 1 ? Number(bytes.readBigUInt64BE(offset + 8)) : size32 === 0 ? end - offset : size32;
    if (size < header || offset + size > end) throw new Error(`Invalid MP4 ${type} box`);
    found.push({ type, start: offset, body: offset + header, end: offset + size });
    offset += size;
  }
  return found;
}

async function emptyAudioTrack(file) {
  const bytes = await readFile(file);
  const moov = boxes(bytes, 0, bytes.length).find(box => box.type === 'moov');
  if (!moov) throw new Error('Missing MP4 movie box');
  let changed = false;
  for (const track of boxes(bytes, moov.body, moov.end).filter(box => box.type === 'trak')) {
    const mdia = boxes(bytes, track.body, track.end).find(box => box.type === 'mdia');
    if (!mdia) continue;
    const media = boxes(bytes, mdia.body, mdia.end);
    const handler = media.find(box => box.type === 'hdlr');
    if (!handler || bytes.toString('ascii', handler.body + 8, handler.body + 12) !== 'soun') continue;
    const minf = media.find(box => box.type === 'minf');
    const stbl = minf && boxes(bytes, minf.body, minf.end).find(box => box.type === 'stbl');
    if (!stbl) throw new Error('Missing audio sample table');
    for (const table of boxes(bytes, stbl.body, stbl.end)) {
      if (table.type === 'stsz') bytes.writeUInt32BE(0, table.body + 8);
      if (table.type === 'stts' || table.type === 'stsc') bytes.writeUInt32BE(0, table.body + 4);
    }
    changed = true;
    break;
  }
  if (!changed) throw new Error('No AAC track found');
  await writeFile(file, bytes);
}

async function corruptPackets(source, destination, selector) {
  const scan = spawnSync('ffprobe', ['-v', 'error', '-select_streams', selector, '-show_packets', '-show_entries', 'packet=pos,size', '-of', 'json', source], { encoding: 'utf8', timeout: 30000 });
  if (scan.status !== 0) throw new Error(`ffprobe failed: ${scan.stderr}`);
  const packets = JSON.parse(scan.stdout).packets ?? [];
  const selected = selector === 'v' ? packets.slice(-1) : packets;
  if (selected.length === 0) throw new Error(`No ${selector} packets found`);
  const bytes = await readFile(source);
  for (const packet of selected) {
    const start = Number(packet.pos), size = Number(packet.size);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(size) || start < 0 || size <= 0) throw new Error('Invalid packet position in fixture');
    bytes.fill(0, start, start + size);
  }
  await writeFile(destination, bytes);
}

const video = ['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24:duration=1'];
const videoOnly = [...video, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1'];
ffmpeg([...video, '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', '-c:a', 'aac', path.join(output, 'valid-av.mp4')]);
ffmpeg([...videoOnly, path.join(output, 'silent.mp4')]);
ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=640x480:rate=24:duration=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', path.join(output, '480p.mp4')]);
ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=24:duration=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', path.join(output, 'below-360.mp4')]);
ffmpeg([...video, '-profile:v', 'high10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p10le', '-threads', '1', path.join(output, 'high10.mp4')]);
ffmpeg([...video, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-color_primaries', 'bt2020', '-color_trc', 'smpte2084', '-colorspace', 'bt2020nc', '-threads', '1', path.join(output, 'hdr.mp4')]);
ffmpeg([...video, '-vf', 'setsar=2/1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', path.join(output, 'sar-source.mp4')]);
ffmpeg(['-i', path.join(output, 'sar-source.mp4'), '-c', 'copy', '-metadata:s:v:0', 'rotate=90', path.join(output, 'rotated-sar.mp4')]);
ffmpeg([...videoOnly, '-f', 'matroska', path.join(output, 'wrong-container.mkv')]);
ffmpeg([...video, '-c:v', 'mpeg4', '-q:v', '5', path.join(output, 'wrong-codec.mp4')]);
ffmpeg([...video, '-frames:v', '0', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', path.join(output, 'empty-video.mp4')]);
ffmpeg([...video, '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono:d=1', '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', '-c:a', 'aac', path.join(output, 'empty-audio.mp4')]);
await emptyAudioTrack(path.join(output, 'empty-audio.mp4'));
ffmpeg([...video, '-f', 'lavfi', '-i', 'sine=frequency=440:d=1', '-f', 'lavfi', '-i', 'sine=frequency=880:d=1', '-map', '0:v', '-map', '1:a', '-map', '2:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', '-c:a', 'aac', path.join(output, 'two-audio.mp4')]);
ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24:duration=1', '-f', 'lavfi', '-i', 'color=c=blue:s=32x32:r=1:d=1', '-map', '0:v', '-map', '1:v', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', path.join(output, 'two-video.mp4')]);
const subtitle = path.join(output, 'captions.srt');
await writeFile(subtitle, '1\n00:00:00,000 --> 00:00:00,500\ncaption\n');
ffmpeg([...video, '-i', subtitle, '-map', '0:v', '-map', '1:s', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', '-c:s', 'mov_text', path.join(output, 'subtitle-track.mp4')]);
ffmpeg(['-f', 'lavfi', '-i', 'color=c=red:s=32x32:d=1', '-frames:v', '1', '-threads', '1', '-c:v', 'mjpeg', path.join(output, 'cover.jpg')]);
ffmpeg(['-i', path.join(output, 'silent.mp4'), '-i', path.join(output, 'cover.jpg'), '-map', '0:v:0', '-map', '1:v:0', '-c:v:0', 'copy', '-c:v:1', 'mjpeg', '-disposition:v:1', 'attached_pic', path.join(output, 'attached-picture.mp4')]);
await corruptPackets(path.join(output, 'valid-av.mp4'), path.join(output, 'corrupt-video.mp4'), 'v');
await corruptPackets(path.join(output, 'valid-av.mp4'), path.join(output, 'corrupt-audio.mp4'), 'a');

const stub = path.join(output, 'null-probe.mjs');
await writeFile(stub, '#!/usr/bin/env node\nprocess.stdout.write("null");\n');
await chmod(stub, 0o755);
process.stdout.write(JSON.stringify({ directory: output, fixtures: ['valid-av.mp4', 'silent.mp4', '480p.mp4', 'below-360.mp4', 'rotated-sar.mp4', 'high10.mp4', 'hdr.mp4', 'two-audio.mp4', 'two-video.mp4', 'subtitle-track.mp4', 'attached-picture.mp4', 'wrong-container.mkv', 'wrong-codec.mp4', 'empty-video.mp4', 'empty-audio.mp4', 'corrupt-video.mp4', 'corrupt-audio.mp4', 'null-probe.mjs'] }) + '\n');
