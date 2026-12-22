# Facebook Video Learning Hub (V2.0)

A **mobile-first, 100% local-only Progressive Web Application (PWA)** for collecting Facebook educational video links (including Private Facebook Groups), importing authorized local video files, compressing videos locally with **FFmpeg.wasm**, organizing by subject/folder/tags, and watching offline — with **no cloud storage, no mandatory backend, and no user account/login**.

---

## Core Architecture (V2.0)

| Layer | Technology | Purpose |
| :--- | :--- | :--- |
| **Frontend** | React + TypeScript + Vite + Tailwind CSS | Premium minimalist dark charcoal + blue mobile-first UI |
| **PWA & Offline** | `vite-plugin-pwa` + Workbox | Offline app shell & static asset caching (never caches Facebook pages) |
| **Layer 1 Metadata DB** | Dexie.js + IndexedDB (Schema v2) | `videos`, `categories`, `folders`, `tags`, `videoTags`, `watchHistory`, `compressionJobs`, `importQueue`, `settings` |
| **Layer 2 File Storage** | Origin Private File System (OPFS) | Stores `originals/`, `compressed/`, `thumbnails/`, `temp/` via atomic writes |
| **Layer 3 Fallback** | Dedicated `fileBlobs` IndexedDB store | Automatic fallback when OPFS or `createWritable()` is unavailable |
| **Video Compression** | `@ffmpeg/ffmpeg` + self-hosted `@ffmpeg/core` | Local Web Worker H.264 / AAC encoding (4 presets, no upscaling, mobile safety checks) |
| **Manual Backup** | JSON + Individual File + JSZip | Native device downloads with 400 MB mobile ZIP RAM guard |

---

## Non-Negotiable Privacy & Local-Only Guarantees

- **No Cloud Storage** — all video files and metadata stay strictly on your device.
- **No Mandatory Backend** — builds to pure static files in `dist/`.
- **No Accounts / Login / Tracking** — zero registration and zero external analytics.
- **No Facebook Auth Bypass** — never extracts cookies, never scrapes Facebook, and never downloads private group videos automatically. Private Group links are saved as `Waiting for Video File` until you import an authorized local video file.

---

## Quick Start

```bash
# Install dependencies (automatically copies local FFmpeg.wasm core to public/ffmpeg/)
npm install

# Run local development server (LAN accessible for testing on phone)
npm run dev

# Run unit & integration tests
npm test

# Type-check & build production static PWA bundle (dist/)
npm run build

# Preview production PWA build locally
npm run preview
```

---

## Compression Presets

| Preset | Max Height | CRF | Audio (AAC) | Notes |
| :--- | :--- | :--- | :--- | :--- |
| **Preset A · Ultra Small** | 480p | 29 | 64 kbps | Maximum storage savings; never upscales |
| **Preset B · Small** | 720p | 28 | 96 kbps | Compact slides & lectures |
| **Preset C · Balanced** | 720p | 25 | 128 kbps | Crisp code, formulas & speech clarity |
| **Preset D · High Quality** | 1080p | 23 | 128 kbps | Fine details without upscaling |

Original video files are **never overwritten or deleted automatically** during compression.

---

## Mobile Compatibility Matrix (Android vs iOS)

| Capability | Android (Chrome / Installed PWA) | iPhone (Safari / Add to Home Screen) |
| :--- | :--- | :--- |
| **Local File Storage** | OPFS (`originals/`, `compressed/`, `thumbnails/`, `temp/`) | OPFS on iOS 16.4+; automatic IndexedDB Blob fallback on older Safari |
| **Persistent Storage** | `navigator.storage.persist()` supported | Subject to iOS storage eviction under low free space — keep manual backups |
| **Video Import** | Multi-select MP4, MOV, WEBM, MKV | MP4, MOV native; MKV requires compressing to MP4 (H.264/AAC) |
| **FFmpeg.wasm** | Single-threaded Web Worker (foreground) | Single-threaded Web Worker (foreground only; keep inputs <250 MB) |
| **Background Compression** | May pause if screen locks | Suspended by iOS; app detects interrupted jobs on reopen with one-tap Restart |
| **Offline Playback** | HTML5 Video + 0.5x–2.0x + Fullscreen + PiP | HTML5 Video + 0.5x–2.0x + `webkitEnterFullscreen` |

---

## Legacy V1.0 Files

The previous V1.0 Python FastAPI prototype (`app.py`, `static/`, `requirements.txt`, `start.sh`, `Procfile`) has been left intact in the repository for reference and is **not required or used** by the V2.0 Local-Only PWA.
