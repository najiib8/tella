# Video downloader

Paste a link, pick a quality, save the video or its audio as MP3. It runs in a phone or computer browser and can be added to the Home Screen. On Android, once installed, it also appears in the Share menu.

It uses [yt-dlp](https://github.com/yt-dlp/yt-dlp), which supports many video sites. It does not get around copy protection (DRM) or sign-ins. Only download videos you own or have permission to save; many sites' terms forbid downloading.

## Run it on your computer

You need Node 22 or later, Python 3.10 or later, and [ffmpeg](https://ffmpeg.org/download.html).

```bash
pip install -U "yt-dlp[default]"
npm install
npm start
```

Open http://localhost:3000. Run the tests with `npm test`.

If a site stops working, update yt-dlp with the `pip` command above. Sites change often.

## Put it online

The `Dockerfile` runs on any container host with HTTPS. Set `APP_PASSWORD` to a long, random password; the app won't start without it. When the browser asks, any username works.

Keep it to yourself and people you trust:

- Sites such as YouTube often block downloads from hosting companies, so running it at home is more reliable.
- Links to private addresses are refused, but a public site can still redirect to one. Don't host it where it can reach sensitive internal services.

## Settings

| Name | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on |
| `HOST` | `127.0.0.1` | Use `0.0.0.0` to let other devices connect |
| `APP_PASSWORD` | none | Required unless only this computer can connect |
| `MAX_FILE_SIZE` | `2G` | Largest file to download |
| `DOWNLOAD_DIR` | `downloads` | Where files are kept until they expire |

Two downloads can run at once. Files are deleted from the server after an hour, or when it restarts.
