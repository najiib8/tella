import { spawn } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

export class UserError extends Error {}

const blocked = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) {
  blocked.addSubnet(net, bits, 'ipv6');
}

export function isPrivateAddress(ip) {
  return blocked.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4');
}

/** Accept only http(s) links that don't point at this machine or its network. */
export async function checkUrl(input, { allowPrivate = false } = {}) {
  let url;
  try {
    url = new URL(String(input ?? '').trim());
  } catch {
    throw new UserError('That is not a valid link. Paste the full address, starting with https://');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new UserError('Only http and https links work.');
  }
  if (allowPrivate) return url.href;

  const refuse = () => new UserError('Links to private or local addresses are not allowed.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost')) throw refuse();
  let addresses;
  if (isIP(host)) {
    addresses = [host];
  } else {
    try {
      addresses = (await lookup(host, { all: true })).map((a) => a.address);
    } catch {
      // Behind an outbound proxy names may not resolve here; yt-dlp reports a truly bad host.
      addresses = [];
    }
  }
  if (addresses.some(isPrivateAddress)) throw refuse();
  return url.href;
}

const BASE_ARGS = [
  '--ignore-config', '--no-playlist', '--no-warnings', '--color', 'never',
  '--socket-timeout', '20',
  '--js-runtimes', `node:${process.execPath}`,
];

export function start(args) {
  return spawn(process.env.YTDLP_PATH || 'yt-dlp', [...BASE_ARGS, ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32', // own process group, so ffmpeg stops with it
  });
}

export function stop(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (process.platform === 'win32') child.kill();
    else process.kill(-child.pid, 'SIGKILL');
  } catch { /* already gone */ }
}

export function explain(stderr) {
  const line = stderr.split('\n').filter((l) => l.startsWith('ERROR:')).pop() ?? '';
  if (/DRM/i.test(line)) return 'This video is copy-protected (DRM), so it can’t be downloaded.';
  if (/not a bot/i.test(line)) {
    return 'The site thinks this server is a bot and blocked it. This is common on hosted servers; running the app at home usually works better.';
  }
  if (/HTTP Error 429/.test(line)) return 'The site is getting too many requests from this server. Wait a while, then try again.';
  if (/sign in|log ?in|private video|members|cookies/i.test(line)) {
    return 'The site wants a signed-in user for this video, so it can’t be downloaded here.';
  }
  if (/Unsupported URL|No video/i.test(line)) return 'No video was found at that link.';
  if (/tunnel|getaddrinfo|resolve|timed out|Connection|SSL/i.test(line)) {
    return 'Couldn’t reach that site. Check the link, or that this server is allowed to connect to it.';
  }
  const detail = line.replace(/^ERROR:\s*(\[[^\]]+\]\s*)?/, '').split('; please report')[0].slice(0, 200);
  return detail || 'The download failed. Try again, or try another link.';
}

export function getInfo(url, { timeoutMs = 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = start(['-J', '--', url]);
    let out = '';
    let err = '';
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; stop(child); }, timeoutMs);
    child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
    child.stderr.setEncoding('utf8').on('data', (d) => { err = (err + d).slice(-20_000); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new UserError('That site took too long to answer. Try again.'));
      if (code !== 0) return reject(new UserError(explain(err)));
      try {
        resolve(summarize(JSON.parse(out)));
      } catch (e) {
        reject(e);
      }
    });
  });
}

export function summarize(info) {
  if (info._type === 'playlist') {
    // Pages with one embedded video come back as a one-item playlist.
    if (info.entries?.length !== 1) throw new UserError('That link is a playlist. Paste the link to one video.');
    info = info.entries[0];
  }
  if (info.is_live) throw new UserError('Live streams can’t be downloaded until they finish.');
  const videos = (info.formats ?? [info]).filter((f) => f.vcodec !== 'none');
  const heights = [...new Set(videos.map((f) => f.height).filter(Boolean))].sort((a, b) => b - a);
  const thumb = info.thumbnail ?? '';
  return {
    title: info.title || 'Video',
    site: info.extractor_key === 'Generic' ? info.webpage_url_domain : info.extractor_key,
    uploader: info.uploader ?? null,
    duration: info.duration ?? null,
    thumbnail: /^https?:/.test(thumb) ? thumb : null,
    hasVideo: videos.length > 0,
    heights,
  };
}

export function formatArgs(quality) {
  if (quality === 'mp3') return ['-f', 'ba/b', '-x', '--audio-format', 'mp3', '--audio-quality', '0'];
  const res = quality === 'best' ? 'res' : `res:${quality}`;
  // Resolution first, then the codecs that play on every phone.
  return ['-f', 'bv*+ba/b', '-S', `${res},vcodec:h264,acodec:aac`, '--merge-output-format', 'mp4/mkv'];
}
