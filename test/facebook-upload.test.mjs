import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { publish } from '../lib/publish.mjs';
const config = { FACEBOOK_PAGE_ID: '111', FACEBOOK_PAGE_ACCESS_TOKEN: 'page-token' };
test('Facebook sends local bytes with OAuth headers and only reports published after Meta confirmation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'clipmax-facebook-')), file = join(dir, 'clip.mp4'); await writeFile(file, 'video-bytes');
  try {
    for (const outcome of ['published','processing','failed']) {
      let checks = 0; const progress = [];
      const result = await publish('facebook', { aspect: '9:16' }, { start: 0, end: 30, title: 'Title', caption: 'Caption' }, file, {}, config, value => progress.push(value), {
        wait: async () => {}, request: async (value, options) => {
          const url = String(value);
          if (options.body?.upload_phase === 'start') return { data: { video_id: '222', upload_url: 'https://rupload.facebook.com/video-upload/v27.0/222' } };
          if (url.includes('rupload.facebook.com')) { assert.equal(options.headers.Authorization, 'OAuth page-token'); assert.equal(options.body.toString(), 'video-bytes'); return { data: { success: true } }; }
          if (options.body?.upload_phase === 'finish') { assert.equal(options.body.video_state, 'PUBLISHED'); return { data: { success: true } }; }
          checks++; return { data: { status: outcome === 'published' ? { publishing_phase: { publish_status: checks > 1 ? 'published' : 'in_progress' } } : outcome === 'failed' ? { processing_phase: { error: { message: 'Invalid video' } } } : { video_status: 'processing' } } };
        }
      });
      assert.equal(result.status, outcome); assert.equal(result.id, '222'); assert.match(result.url, /facebook.com\/reel\/222/);
      if (outcome === 'published') assert.ok(progress.some(value => value.message.includes('Facebook processing')));
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('Facebook rejects invalid export sizes and hostile transfer URLs before reading a local file', async () => {
  await assert.rejects(publish('facebook', { aspect: '16:9' }, { start: 0, end: 30 }, 'unused', {}, config), error => error.uploadRejected === true);
  await assert.rejects(publish('facebook', {}, { start: 0, end: 120 }, 'unused', {}, config), /90 seconds/);
  for (const url of ['https://evil.example/video-upload/1', 'https://user@rupload.facebook.com/video-upload/1', 'https://rupload.facebook.com:999/video-upload/1', 'https://rupload.facebook.com/other']) {
    let calls = 0;
    await assert.rejects(publish('facebook', {}, {}, 'unused', {}, config, () => {}, { request: async () => { calls++; return { data: { video_id: '1', upload_url: url } }; } }), /Unexpected Facebook/);
    assert.equal(calls, 1);
  }
});
