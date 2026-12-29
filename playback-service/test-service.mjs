import assert from 'node:assert/strict';
import test from 'node:test';
import { handlePlaybackRequest } from './src/bilibili.mjs';

const env = { ALLOWED_ORIGIN: 'https://site.example' };
function request(path, method = 'GET', origin = env.ALLOWED_ORIGIN) {
  return handlePlaybackRequest(new Request('https://api.example' + path, {
    method, headers: { Origin: origin },
  }), env);
}

test('health and origin policy', async () => {
  const response = await request('/health');
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ok, true);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), env.ALLOWED_ORIGIN);
  const preflight = await request('/health', 'OPTIONS', 'https://other.example');
  assert.equal(preflight.status, 204);
  assert.notEqual(preflight.headers.get('Access-Control-Allow-Origin'), 'https://other.example');
});

test('reject malformed requests before any upstream lookup', async () => {
  for (const path of ['/resolve', '/lyrics', '/lyrics?id=invalid', '/bili-audio?bvid=bad',
    '/bili-audio?bvid=BV0000000000&cid=bad', '/bili-audio?bvid=BV0000000000&quality=bad']) {
    const response = await request(path);
    assert.equal(response.status, 400, path);
    assert.equal((await response.json()).ok, false);
  }
  assert.equal((await request('/lyrics', 'POST')).status, 405);
  assert.equal((await request('/unknown')).status, 404);
});
