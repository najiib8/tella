const $ = (id) => document.getElementById(id);
let currentUrl = '';
let jobId = null;

async function api(path, options = {}) {
  let res;
  try {
    res = await fetch(path, options.body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options.body) }
      : options);
  } catch {
    throw new Error('Can’t reach the downloader. Check that it’s still running.');
  }
  const data = res.status === 204 ? null : await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong. Try again.');
  return data;
}

function show(message) {
  $('message').textContent = message;
  $('message').hidden = !message;
}

function clock(seconds) {
  const s = Math.round(seconds);
  const parts = [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60];
  if (!parts[0]) parts.shift();
  return parts.map((n, i) => (i ? String(n).padStart(2, '0') : n)).join(':');
}

function resetJob() {
  jobId = null;
  $('job').hidden = true;
  $('get').hidden = false;
  $('get-button').disabled = false;
}

function discardJob() {
  if (jobId) api(`/api/jobs/${jobId}`, { method: 'DELETE' }).catch(() => {});
  resetJob();
}

function option(value, text, checked) {
  const label = document.createElement('label');
  const input = Object.assign(document.createElement('input'), { type: 'radio', name: 'quality', value, checked });
  const span = Object.assign(document.createElement('span'), { textContent: text });
  label.append(input, span);
  return label;
}

$('find').addEventListener('submit', async (e) => {
  e.preventDefault();
  show('');
  discardJob();
  $('video').hidden = true;
  $('find-button').disabled = true;
  $('find-button').textContent = 'Looking…';
  try {
    currentUrl = $('url').value.trim();
    const info = await api('/api/info', { body: { url: currentUrl } });
    $('title').textContent = info.title;
    $('meta').textContent = [info.uploader, info.site, info.duration && clock(info.duration)].filter(Boolean).join(', ');
    $('thumb').hidden = !info.thumbnail;
    if (info.thumbnail) $('thumb').src = info.thumbnail;
    else $('thumb').removeAttribute('src');
    const choices = info.hasVideo ? [['best', 'Best quality'], ...info.heights.slice(1).filter((h) => h >= 240).map((h) => [h, `${h}p`])] : [];
    if (info.hasVideo && info.heights[0]) choices[0][1] += ` (${info.heights[0]}p)`;
    choices.push(['mp3', 'Audio only (MP3)']);
    $('qualities').replaceChildren(...choices.map(([v, t], i) => option(v, t, i === 0)));
    $('video').hidden = false;
  } catch (err) {
    show(err.message);
  } finally {
    $('find-button').disabled = false;
    $('find-button').textContent = 'Find video';
  }
});
$('thumb').addEventListener('error', () => { $('thumb').hidden = true; });

$('get').addEventListener('submit', async (e) => {
  e.preventDefault();
  show('');
  $('get-button').disabled = true;
  try {
    const quality = new FormData($('get')).get('quality');
    const job = await api('/api/jobs', { body: { url: currentUrl, quality } });
    jobId = job.id;
    $('get').hidden = true;
    $('job').hidden = false;
    $('save').hidden = true;
    $('cancel').textContent = 'Cancel';
    follow(job.id);
  } catch (err) {
    show(err.message);
    $('get-button').disabled = false;
  }
});

async function follow(id) {
  let misses = 0;
  while (jobId === id) {
    try {
      const job = await api(`/api/jobs/${id}`);
      if (jobId !== id) return;
      misses = 0;
      $('stage').textContent = job.stage;
      $('percent').textContent = `${job.percent}%`;
      $('bar').value = job.percent;
      if (job.status === 'failed') throw Object.assign(new Error(job.error), { final: true });
      if (job.status === 'done') {
        $('save').href = `/api/jobs/${id}/file`;
        $('save').hidden = false;
        $('cancel').textContent = 'Save as something else';
        $('save').click();
        return;
      }
    } catch (err) {
      if (jobId !== id) return;
      // A phone can drop a request or two; give up only if it keeps failing.
      if (err.final || ++misses >= 5) {
        show(err.message);
        return resetJob();
      }
    }
    await new Promise((r) => setTimeout(r, 700));
  }
}

$('cancel').addEventListener('click', discardJob);

// Links shared from another app arrive as ?url= or inside ?text=.
const shared = new URLSearchParams(location.search);
const link = [shared.get('url'), shared.get('text')].join(' ').match(/https?:\/\/\S+/)?.[0];
if (link) {
  $('url').value = link;
  history.replaceState(null, '', '/');
  $('find').requestSubmit();
}
