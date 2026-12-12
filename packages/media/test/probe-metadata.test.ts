import assert from 'node:assert/strict';
import { access, chmod, copyFile, mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { inspectLocalMedia } from '../src/probe.js';

function run(command: string, args: string[]): void {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 30000 });
  if (result.status !== 0) throw new Error(`${command} failed: ${result.stderr}`);
}

function boxList(bytes: Buffer, start: number, end: number): Array<{ type: string; start: number; body: number; end: number }> {
  const boxes = [] as Array<{ type: string; start: number; body: number; end: number }>;
  for (let offset = start; offset + 8 <= end;) {
    const size32 = bytes.readUInt32BE(offset);
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    const headerSize = size32 === 1 ? 16 : 8;
    const size = size32 === 1 ? Number(bytes.readBigUInt64BE(offset + 8)) : size32 === 0 ? end - offset : size32;
    if (size < headerSize || offset + size > end) throw new Error(`Invalid ${type} box size`);
    boxes.push({ type, start: offset, body: offset + headerSize, end: offset + size });
    offset += size;
  }
  return boxes;
}

function makeVideoReferenceExternal(bytes: Buffer, url: string): Buffer {
  const moov = boxList(bytes, 0, bytes.length).find(box => box.type === 'moov');
  assert.ok(moov);
  const track = boxList(bytes, moov.body, moov.end).find(box => box.type === 'trak');
  assert.ok(track);
  const mdia = boxList(bytes, track.body, track.end).find(box => box.type === 'mdia');
  assert.ok(mdia);
  const minf = boxList(bytes, mdia.body, mdia.end).find(box => box.type === 'minf');
  assert.ok(minf);
  const dinf = boxList(bytes, minf.body, minf.end).find(box => box.type === 'dinf');
  assert.ok(dinf);
  const dref = boxList(bytes, dinf.body, dinf.end).find(box => box.type === 'dref');
  assert.ok(dref);
  const reference = boxList(bytes, dref.body + 8, dref.end).find(box => box.type === 'url ');
  assert.ok(reference);
  assert.equal(reference.end, dref.end, 'fixture has exactly one data reference entry');
  const location = Buffer.from(`${url}\0`);
  const expanded = Buffer.concat([bytes.subarray(0, reference.end), location, bytes.subarray(reference.end)]);
  expanded.writeUInt32BE(reference.end - reference.start + location.length, reference.start);
  expanded.writeUInt32BE(0, reference.body);
  for (const ancestor of [dref, dinf, minf, mdia, track, moov]) {
    const size = bytes.readUInt32BE(ancestor.start);
    assert.notEqual(size, 1, 'fixture uses ordinary 32-bit box lengths');
    expanded.writeUInt32BE(size + location.length, ancestor.start);
  }
  return expanded;
}

function removeAudioSamples(bytes: Buffer): void {
  const moov = boxList(bytes, 0, bytes.length).find(box => box.type === 'moov');
  assert.ok(moov);
  for (const track of boxList(bytes, moov.body, moov.end).filter(box => box.type === 'trak')) {
    const mdia = boxList(bytes, track.body, track.end).find(box => box.type === 'mdia');
    assert.ok(mdia);
    const mediaBoxes = boxList(bytes, mdia.body, mdia.end);
    const handler = mediaBoxes.find(box => box.type === 'hdlr');
    if (!handler || bytes.toString('ascii', handler.body + 8, handler.body + 12) !== 'soun') continue;
    const minf = mediaBoxes.find(box => box.type === 'minf');
    assert.ok(minf);
    const sampleTable = boxList(bytes, minf.body, minf.end).find(box => box.type === 'stbl');
    assert.ok(sampleTable);
    for (const table of boxList(bytes, sampleTable.body, sampleTable.end)) {
      if (table.type === 'stsz') bytes.writeUInt32BE(0, table.body + 8);
      if (table.type === 'stts' || table.type === 'stsc') bytes.writeUInt32BE(0, table.body + 4);
    }
    return;
  }
  throw new Error('No audio track found in fixture');
}

function packetRanges(file: string, streamType: 'video' | 'audio'): Array<{ position: number; size: number }> {
  const output = spawnSync('ffprobe', ['-v', 'error', '-select_streams', streamType === 'video' ? 'v' : 'a', '-show_packets', '-show_entries', 'packet=pos,size', '-of', 'json', file], { encoding: 'utf8', timeout: 30000 });
  if (output.status !== 0) throw new Error(`ffprobe packet scan failed: ${output.stderr}`);
  const parsed = JSON.parse(output.stdout) as { packets?: Array<{ pos?: string; size?: string }> };
  return (parsed.packets ?? []).map(packet => ({ position: Number(packet.pos), size: Number(packet.size) })).filter(packet => Number.isSafeInteger(packet.position) && packet.position >= 0 && Number.isSafeInteger(packet.size) && packet.size > 0);
}

function zeroPackets(bytes: Buffer, packets: Array<{ position: number; size: number }>): void {
  assert.ok(packets.length > 0, 'fixture contains packets for the selected stream');
  for (const packet of packets) bytes.fill(0, packet.position, packet.position + packet.size);
}

test('rejects malformed probe stream shapes and invalid sample aspect ratios with stable codes', async (t) => {
  if (process.platform === 'win32') { t.skip('Executable probe stubs use a POSIX shebang; pinned Linux suite covers this contract'); return; }
  const dir = await mkdtemp(path.join(os.tmpdir(), 'media-probe-shape-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const media = path.join(dir, 'valid.mp4');
  run('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=s=16x16:r=1:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', media]);

  const format = { duration: '1', format_name: 'mov,mp4,m4a,3gp,3g2,mj2' };
  const video = { index: 0, codec_type: 'video', codec_name: 'h264', width: 16, height: 16, pix_fmt: 'yuv420p', duration: '1', sample_aspect_ratio: '1:1' };
  const cases: Array<{ streams: unknown[]; code: string }> = [
    { streams: [null], code: 'MEDIA_PROBE_OUTPUT_INVALID' },
    { streams: [{ ...video, index: undefined }], code: 'MEDIA_PROBE_OUTPUT_INVALID' },
    { streams: [{ ...video, codec_type: undefined }], code: 'MEDIA_PROBE_OUTPUT_INVALID' },
    { streams: [{ ...video, start_time: 12 }], code: 'MEDIA_PROBE_OUTPUT_INVALID' },
    { streams: [{ ...video, sample_aspect_ratio: 42 }], code: 'MEDIA_PROBE_OUTPUT_INVALID' },
    { streams: [{ ...video, sample_aspect_ratio: '0:0' }], code: 'MEDIA_METADATA_INVALID' },
    { streams: [{ ...video, sample_aspect_ratio: '1:0' }], code: 'MEDIA_METADATA_INVALID' },
  ];
  for (const [index, item] of cases.entries()) {
    const probe = path.join(dir, `probe-${index}.mjs`);
    await writeFile(probe, `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(JSON.stringify({ streams: item.streams, format }))});\n`);
    await chmod(probe, 0o755);
    await assert.rejects(inspectLocalMedia(media, { workspace: dir, ffprobePath: probe }), { code: item.code });
  }
});

test('keeps root-null probe output and a missing decode binary inside the stable error contract', async (t) => {
  if (process.platform === 'win32') { t.skip('Executable tool stubs use a POSIX shebang; pinned Linux suite covers this contract'); return; }
  const dir = await mkdtemp(path.join(os.tmpdir(), 'media-tool-errors-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const media = path.join(dir, 'valid-av.mp4');
  run('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=s=16x16:r=1:d=1', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', '-c:a', 'aac', media]);

  const nullProbe = path.join(dir, 'null-probe.mjs');
  await writeFile(nullProbe, '#!/usr/bin/env node\nprocess.stdout.write("null");\n');
  await chmod(nullProbe, 0o755);
  await assert.rejects(inspectLocalMedia(media, { workspace: dir, ffprobePath: nullProbe }), { code: 'MEDIA_PROBE_OUTPUT_INVALID' });

  const disappearingFfmpeg = path.join(dir, 'one-use-ffmpeg.cjs');
  const counter = path.join(dir, 'ffmpeg-count');
  await writeFile(disappearingFfmpeg, `#!/usr/bin/env node\nconst fs=require('node:fs'); const {spawnSync}=require('node:child_process'); const counter=${JSON.stringify(counter)}; const count=fs.existsSync(counter)?Number(fs.readFileSync(counter,'utf8'))+1:1; fs.writeFileSync(counter,String(count)); const child=spawnSync('/usr/bin/ffmpeg',process.argv.slice(2),{encoding:'utf8'}); process.stdout.write(child.stdout??''); process.stderr.write(child.stderr??''); if(count===2) fs.unlinkSync(process.argv[1]); process.exit(child.status??1);\n`);
  await chmod(disappearingFfmpeg, 0o755);
  const missingToolError = await inspectLocalMedia(media, { workspace: dir, ffmpegPath: disappearingFfmpeg }).then(() => null, error => error as Error & { code?: string; cause?: Error });
  assert.equal(missingToolError?.code, 'MEDIA_TOOL_UNAVAILABLE', `unexpected ${missingToolError?.name}: ${missingToolError?.message}; cause=${missingToolError?.cause?.message}; invocations=${await readFile(counter, 'utf8').catch(() => 'missing')}`);
  assert.equal((await readFile(counter, 'utf8')).trim(), '2', 'video and audio checks completed before the executable disappeared for full decode');
});

test('maps probe tool signal, nonzero exit, output overflow and timeout to stable runtime codes', async (t) => {
  if (process.platform === 'win32') { t.skip('Executable tool stubs use a POSIX shebang; pinned Linux suite covers this contract'); return; }
  const dir = await mkdtemp(path.join(os.tmpdir(), 'media-probe-errors-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const media = path.join(dir, 'valid.mp4');
  run('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=s=16x16:r=1:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', media]);
  const makeProbe = async (name: string, body: string) => {
    const executable = path.join(dir, name);
    await writeFile(executable, `#!/usr/bin/env node\n${body}\n`);
    await chmod(executable, 0o755);
    return executable;
  };

  const signalProbe = await makeProbe('signal-probe.cjs', 'process.kill(process.pid,"SIGTERM");');
  await assert.rejects(inspectLocalMedia(media, { workspace: dir, ffprobePath: signalProbe }), { code: 'MEDIA_TOOL_SIGNAL' });
  const failedProbe = await makeProbe('failed-probe.cjs', 'process.exit(7);');
  await assert.rejects(inspectLocalMedia(media, { workspace: dir, ffprobePath: failedProbe }), { code: 'MEDIA_PROBE_FAILED' });
  const noisyProbe = await makeProbe('noisy-probe.cjs', 'process.stdout.write("x".repeat(1_100_000)); setInterval(()=>{},1000);');
  await assert.rejects(inspectLocalMedia(media, { workspace: dir, ffprobePath: noisyProbe }), { code: 'MEDIA_OUTPUT_LIMIT' });

  const pidFile = path.join(dir, 'timeout.pid');
  const slowProbe = await makeProbe('slow-probe.cjs', `process.on("SIGTERM",()=>{}); require("node:fs").writeFileSync(${JSON.stringify(pidFile)},String(process.pid)); setInterval(()=>{},1000);`);
  const inspection = inspectLocalMedia(media, { workspace: dir, ffprobePath: slowProbe });
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) { try { await access(pidFile); break; } catch { await new Promise(resolve => setTimeout(resolve, 10)); } }
  const pid = Number(await readFile(pidFile, 'utf8'));
  await assert.rejects(inspection, { code: 'MEDIA_TIMEOUT' });
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, 'timeout cleanup reaps the SIGTERM-ignoring probe process');
});

test('reports the longest selected-stream duration when the movie header understates it', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'media-duration-check-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const media = path.join(dir, 'long-audio.mp4');
  run('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=s=16x16:r=1:d=1', '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono:d=2', '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', '-c:a', 'aac', media]);

  const bytes = await readFile(media);
  const movieHeader = bytes.indexOf(Buffer.from('mvhd'));
  assert.ok(movieHeader >= 0);
  assert.equal(bytes[movieHeader + 4], 0, 'fixture uses a version-zero movie header');
  const timescale = bytes.readUInt32BE(movieHeader + 16);
  bytes.writeUInt32BE(Math.round(timescale / 2), movieHeader + 20);
  await writeFile(media, bytes);

  const result = await inspectLocalMedia(media, { workspace: dir });
  assert.ok(result.durationSeconds >= 2, `expected stream duration >= 2s, got ${result.durationSeconds}`);
});

test('uses the common presentation timeline at the 300-second boundary', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'media-presentation-span-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const createOffsetFixture = async (name: string, offset: number) => {
    const media = path.join(dir, name);
    run('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=s=16x16:r=1:d=1', '-itsoffset', String(offset), '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono:d=2', '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', '-c:a', 'aac', media]);
    const bytes = await readFile(media);
    const movieHeader = bytes.indexOf(Buffer.from('mvhd'));
    assert.ok(movieHeader >= 0);
    assert.equal(bytes[movieHeader + 4], 0);
    bytes.writeUInt32BE(bytes.readUInt32BE(movieHeader + 16) * 100, movieHeader + 20);
    await writeFile(media, bytes);

    const metadataResult = spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', media], { encoding: 'utf8', timeout: 30000 });
    assert.equal(metadataResult.status, 0, metadataResult.stderr);
    const metadata = JSON.parse(metadataResult.stdout) as { streams: Array<{ codec_type: string; start_time?: string; duration?: string }> };
    const audio = metadata.streams.find(stream => stream.codec_type === 'audio');
    assert.ok(audio);
    return { media, audioEnd: Number(audio.start_time) + Number(audio.duration) };
  };

  const exact = await createOffsetFixture('exact-300.mp4', 298);
  assert.ok(Math.abs(exact.audioEnd - 300) < 0.001, `expected AAC end at 300s, got ${exact.audioEnd}`);
  const accepted = await inspectLocalMedia(exact.media, { workspace: dir });
  assert.ok(Math.abs(accepted.durationSeconds - 300) < 0.001, `expected reported duration 300s, got ${accepted.durationSeconds}`);

  const over = await createOffsetFixture('over-300.mp4', 299);
  assert.ok(over.audioEnd > 300, 'AAC stream end lies beyond the source duration cap');
  await assert.rejects(inspectLocalMedia(over.media, { workspace: dir }), { code: 'MEDIA_UNSUPPORTED' });
});

test('accepts exact duration and display-dimension ceilings and rejects the next value', async (t) => {
  if (process.platform === 'win32') { t.skip('Executable probe stubs use a POSIX shebang; pinned Linux suite covers this contract'); return; }
  const dir = await mkdtemp(path.join(os.tmpdir(), 'media-boundaries-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const media = path.join(dir, 'valid.mp4');
  run('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=s=16x16:r=1:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', media]);
  const video = { index: 0, codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, pix_fmt: 'yuv420p', duration: '300', sample_aspect_ratio: '1:1' };
  const probe = async (name: string, stream: Record<string, unknown>, containerDuration: unknown = '300', containerStartTime?: string) => {
    const executable = path.join(dir, `${name}.mjs`);
    const format = { duration: containerDuration, format_name: 'mov,mp4,m4a,3gp,3g2,mj2', ...(containerStartTime === undefined ? {} : { start_time: containerStartTime }) };
    const output = JSON.stringify({ streams: [stream], format });
    await writeFile(executable, `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(output)});\n`);
    await chmod(executable, 0o755);
    return inspectLocalMedia(media, { workspace: dir, ffprobePath: executable });
  };

  const landscape = await probe('landscape-limit', video);
  assert.deepEqual([landscape.width, landscape.height, landscape.durationSeconds], [1920, 1080, 300]);
  const portrait = await probe('portrait-limit', { ...video, width: 1920, height: 1080, side_data_list: [{ rotation: 90 }] });
  assert.deepEqual([portrait.width, portrait.height], [1080, 1920]);
  await assert.rejects(probe('duration-over', { ...video, duration: '300.001' }), { code: 'MEDIA_UNSUPPORTED' });
  await assert.rejects(probe('container-duration-over', video, '300.001'), { code: 'MEDIA_UNSUPPORTED' });
  await assert.rejects(probe('long-edge-over', { ...video, width: 1921 }), { code: 'MEDIA_UNSUPPORTED' });
  await assert.rejects(probe('short-edge-over', { ...video, height: 1081 }), { code: 'MEDIA_UNSUPPORTED' });
  for (const duration of ['0', '-1', 'NaN', 'Infinity']) await assert.rejects(probe(`bad-duration-${duration}`, { ...video, duration }), { code: 'MEDIA_UNSUPPORTED' });
  await assert.rejects(probe('unsupported-rotation', { ...video, side_data_list: [{ rotation: 45 }] }), { code: 'MEDIA_UNSUPPORTED' });
  await assert.rejects(probe('conflicting-rotation', { ...video, side_data_list: [{ rotation: 90 }, { rotation: -90 }] }), { code: 'MEDIA_METADATA_INVALID' });
  const negativeStreamStart = await probe('negative-stream-start', { ...video, duration: '1', start_time: '-1' }, '1');
  assert.equal(negativeStreamStart.durationSeconds, 2, 'timeline span includes media before timestamp zero');
  const positiveContainerStart = await probe('positive-container-start', { ...video, duration: '1', start_time: '0' }, '1', '1');
  assert.equal(positiveContainerStart.durationSeconds, 2, 'container start time contributes to the common presentation end');
  await assert.rejects(probe('invalid-stream-start', { ...video, start_time: 'NaN' }), { code: 'MEDIA_METADATA_INVALID' });
});

test('rejects an AAC stream over 300 seconds even when the movie header is shortened', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'media-audio-duration-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const media = path.join(dir, 'long-audio.mp4');
  run('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=s=16x16:r=1:d=1', '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono:d=301', '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', '-c:a', 'aac', media]);
  const bytes = await readFile(media);
  const movieHeader = bytes.indexOf(Buffer.from('mvhd'));
  assert.ok(movieHeader >= 0);
  assert.equal(bytes[movieHeader + 4], 0);
  bytes.writeUInt32BE(bytes.readUInt32BE(movieHeader + 16) * 100, movieHeader + 20);
  await writeFile(media, bytes);
  await assert.rejects(inspectLocalMedia(media, { workspace: dir }), { code: 'MEDIA_UNSUPPORTED' });
});

test('accepts the exact 500,000,000-byte boundary and rejects one byte above it', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'media-size-boundary-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const base = path.join(dir, 'small.mp4');
  run('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=s=16x16:r=1:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', base]);

  const padAsFreeBox = async (file: string, targetBytes: number) => {
    const currentBytes = (await stat(file)).size;
    const freeBytes = targetBytes - currentBytes;
    assert.ok(freeBytes >= 8);
    const header = Buffer.alloc(8);
    header.writeUInt32BE(freeBytes, 0);
    header.write('free', 4, 4, 'ascii');
    const handle = await open(file, 'r+');
    try { await handle.write(header, 0, header.length, currentBytes); await handle.truncate(targetBytes); } finally { await handle.close(); }
  };

  const exact = path.join(dir, 'exact-limit.mp4');
  await copyFile(base, exact);
  await padAsFreeBox(exact, 500_000_000);
  assert.equal((await stat(exact)).size, 500_000_000);
  assert.equal((await inspectLocalMedia(exact, { workspace: dir })).width, 16);

  const over = path.join(dir, 'over-limit.mp4');
  await copyFile(base, over);
  await padAsFreeBox(over, 500_000_001);
  assert.equal((await stat(over)).size, 500_000_001);
  await assert.rejects(inspectLocalMedia(over, { workspace: dir }), { code: 'MEDIA_UNSUPPORTED' });
});

test('rejects empty video, empty AAC samples, and corrupted selected-stream payloads', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'media-empty-corrupt-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const av = path.join(dir, 'valid-av.mp4');
  run('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=64x64:rate=8:d=1', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=1', '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', '-c:a', 'aac', av]);
  const accepted = await inspectLocalMedia(av, { workspace: dir });
  assert.equal(accepted.hasAudio, true, 'the control fixture has selected video and AAC streams and passes both per-stream decode checks');

  const emptyVideo = path.join(dir, 'empty-video.mp4');
  run('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=s=16x16:r=1:d=1', '-frames:v', '0', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', emptyVideo]);
  await assert.rejects(inspectLocalMedia(emptyVideo, { workspace: dir }), { code: 'MEDIA_UNSUPPORTED' });

  const emptyAudio = path.join(dir, 'empty-audio.mp4');
  await copyFile(av, emptyAudio);
  const emptyAudioBytes = await readFile(emptyAudio);
  removeAudioSamples(emptyAudioBytes);
  await writeFile(emptyAudio, emptyAudioBytes);
  await assert.rejects(inspectLocalMedia(emptyAudio, { workspace: dir }), { code: 'MEDIA_DECODE_FAILED' });

  const corruptVideo = path.join(dir, 'corrupt-video.mp4');
  await copyFile(av, corruptVideo);
  const videoBytes = await readFile(corruptVideo);
  zeroPackets(videoBytes, packetRanges(corruptVideo, 'video').slice(-1));
  await writeFile(corruptVideo, videoBytes);
  await assert.rejects(inspectLocalMedia(corruptVideo, { workspace: dir }), { code: 'MEDIA_DECODE_FAILED' });

  const corruptAudio = path.join(dir, 'corrupt-audio.mp4');
  await copyFile(av, corruptAudio);
  const audioBytes = await readFile(corruptAudio);
  zeroPackets(audioBytes, packetRanges(corruptAudio, 'audio'));
  await writeFile(corruptAudio, audioBytes);
  await assert.rejects(inspectLocalMedia(corruptAudio, { workspace: dir }), { code: 'MEDIA_DECODE_FAILED' });
});

test('does not fetch the target of an external MP4 track reference', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'media-external-reference-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = path.join(dir, 'source.mp4');
  run('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=s=16x16:r=1:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', source]);
  let requests = 0;
  const server = createServer((_request, response) => { requests++; response.end('external media must not be read'); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const external = path.join(dir, 'external-reference.mp4');
  await writeFile(external, makeVideoReferenceExternal(await readFile(source), `http://127.0.0.1:${address.port}/media.bin`));
  const inspected = await inspectLocalMedia(external, { workspace: dir });
  assert.equal(inspected.width, 16);
  assert.equal(requests, 0);
});
