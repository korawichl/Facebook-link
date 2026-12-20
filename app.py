from __future__ import annotations

import asyncio
import contextlib
import ipaddress
import json
import os
import re
import shutil
import socket
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any, Iterator, Literal, Optional

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
JOBS_ROOT = Path(tempfile.gettempdir()) / "video_dl_compressor_jobs"
JOBS_ROOT.mkdir(parents=True, exist_ok=True)

JOB_TTL_SECONDS = 15 * 60
MAX_SOURCE_BYTES = 220 * 1024 * 1024
MAX_CONCURRENT_JOBS = 2
DIRECT_DL_TIMEOUT = 120
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

JOBS: dict[str, dict[str, Any]] = {}
JOB_SEMAPHORE = asyncio.Semaphore(MAX_CONCURRENT_JOBS)

app = FastAPI(title="Video Downloader & Compressor")
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


# ============================================================================
# Request Models
# ============================================================================
class ProbeRequest(BaseModel):
    url: str = Field(..., min_length=1, max_length=4096)
    cookies: Optional[str] = Field(default=None, max_length=65536)


class CreateJobRequest(BaseModel):
    url: str = Field(..., min_length=1, max_length=4096)
    audio_url: Optional[str] = Field(default=None, max_length=4096)
    cookies: Optional[str] = Field(default=None, max_length=65536)
    mode: Literal["preset", "target_mb", "original"] = "preset"
    preset: Literal["high", "balanced", "small"] = "balanced"
    target_mb: Optional[float] = Field(default=None, ge=1.0, le=500.0)
    filename: Optional[str] = Field(default=None, max_length=160)


# ============================================================================
# Security & Helper Utilities
# ============================================================================
def allow_local_urls() -> bool:
    return os.getenv("ALLOW_LOCAL_URLS") == "1"


def validate_url(raw_url: str) -> str:
    url = (raw_url or "").strip()
    if not url:
        raise HTTPException(status_code=400, detail="กรุณาวางลิงก์วิดีโอก่อน (Please enter a video URL).")

    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in ("http", "https"):
        raise HTTPException(
            status_code=400,
            detail="รองรับเฉพาะลิงก์ http:// หรือ https:// เท่านั้น (Only HTTP/HTTPS URLs are supported).",
        )
    hostname = parsed.hostname
    if not hostname:
        raise HTTPException(status_code=400, detail="รูปแบบลิงก์ไม่ถูกต้อง (Invalid URL hostname).")

    if not allow_local_urls():
        try:
            addr_info = socket.getaddrinfo(hostname, parsed.port or (443 if parsed.scheme == "https" else 80))
        except socket.gaierror:
            raise HTTPException(
                status_code=400,
                detail="ไม่สามารถแปลงชื่อโดเมนได้ โปรดตรวจสอบลิงก์อีกครั้ง (Could not resolve hostname).",
            )

        if not addr_info:
            raise HTTPException(status_code=400, detail="ไม่พบที่อยู่ IP ของโดเมนนี้ (No IP address found).")

        for entry in addr_info:
            ip_str = entry[4][0]
            try:
                ip_obj = ipaddress.ip_address(ip_str)
            except ValueError:
                continue
            if (
                ip_obj.is_private
                or ip_obj.is_loopback
                or ip_obj.is_link_local
                or ip_obj.is_multicast
                or ip_obj.is_unspecified
                or ip_obj.is_reserved
            ):
                raise HTTPException(
                    status_code=400,
                    detail="ไม่อนุญาตให้ดึงลิงก์ภายในเครือข่าย (Local/private network URLs are blocked).",
                )

    return url


class _SafeRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        validate_url(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _build_opener() -> urllib.request.OpenerDirector:
    return urllib.request.build_opener(_SafeRedirectHandler())


def detect_platform(url: str, extractor_name: Optional[str] = None) -> str:
    if extractor_name and extractor_name.lower() not in ("generic", "none"):
        name = extractor_name.split(":")[0]
        mapping = {
            "facebook": "Facebook",
            "fb": "Facebook",
            "youtube": "YouTube",
            "tiktok": "TikTok",
            "instagram": "Instagram",
            "twitter": "X (Twitter)",
            "x": "X (Twitter)",
            "vimeo": "Vimeo",
            "reddit": "Reddit",
        }
        return mapping.get(name.lower(), name)

    host = (urllib.parse.urlparse(url).hostname or "").lower()
    if any(k in host for k in ("facebook.com", "fb.watch", "fbcdn.net", "fb.com")):
        return "Facebook"
    if any(k in host for k in ("youtube.com", "youtu.be")):
        return "YouTube"
    if "tiktok.com" in host:
        return "TikTok"
    if "instagram.com" in host:
        return "Instagram"
    if any(k in host for k in ("twitter.com", "x.com")):
        return "X (Twitter)"
    if re.search(r"\.mp4(?:$|\?)", url, re.IGNORECASE):
        return "Direct MP4"
    return "Web Video"


def sanitize_filename(name: Optional[str], fallback: str = "compressed-video") -> str:
    raw = (name or "").strip()
    if not raw:
        raw = fallback
    # Strip extension if user passed one
    raw = re.sub(r"\.[a-zA-Z0-9]{2,4}$", "", raw)
    # Keep safe ASCII / Thai / alphanumeric characters
    cleaned = re.sub(r'[\\/:*?"<>|\r\n\t]+', "-", raw)
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .-_")
    if not cleaned:
        cleaned = fallback
    cleaned = cleaned[:80]
    return f"{cleaned}.mp4"


def format_resolution(width: Optional[int], height: Optional[int]) -> Optional[str]:
    if width and height:
        return f"{int(width)}×{int(height)}"
    return None


def cleanup_old_jobs() -> None:
    now = time.time()
    expired_ids = [
        job_id
        for job_id, job in list(JOBS.items())
        if now - job.get("created_at", now) > JOB_TTL_SECONDS
    ]
    for job_id in expired_ids:
        job = JOBS.pop(job_id, None)
        if job and job.get("dir"):
            shutil.rmtree(job["dir"], ignore_errors=True)

    # Also clean orphaned temp directories
    if JOBS_ROOT.exists():
        for child in JOBS_ROOT.iterdir():
            try:
                if child.is_dir() and now - child.stat().st_mtime > JOB_TTL_SECONDS:
                    shutil.rmtree(child, ignore_errors=True)
            except OSError:
                pass


def evict_finished_jobs() -> None:
    """Remove previously completed/errored jobs to keep Cloud Run tmpfs usage minimal."""
    finished_ids = [
        job_id
        for job_id, job in list(JOBS.items())
        if job.get("status") in ("done", "error")
    ]
    for job_id in finished_ids:
        job = JOBS.pop(job_id, None)
        if job and job.get("dir"):
            shutil.rmtree(job["dir"], ignore_errors=True)


def _normalize_cookies_to_netscape(raw_cookies: str) -> str:
    """Accept Netscape cookies.txt, Cookie-Editor JSON array, or raw Cookie header (c_user=...; xs=...)."""
    text = (raw_cookies or "").strip()
    if not text:
        return ""

    # 1. Cookie-Editor / EditThisCookie JSON array format
    if text.startswith("["):
        try:
            items = json.loads(text)
            if isinstance(items, list):
                json_rows: list[str] = []
                for item in items:
                    if not isinstance(item, dict):
                        continue
                    name = re.sub(r"[\r\n\t]", "", str(item.get("name") or "").strip())
                    val = re.sub(r"[\r\n\t]", "", str(item.get("value") or "").strip())
                    if not name or not val:
                        continue
                    domain = re.sub(r"[\r\n\t]", "", str(item.get("domain") or ".facebook.com").strip())
                    if not domain:
                        domain = ".facebook.com"
                    include_sub = "TRUE" if domain.startswith(".") else "FALSE"
                    path = re.sub(r"[\r\n\t]", "", str(item.get("path") or "/").strip()) or "/"
                    secure = "TRUE" if item.get("secure", True) else "FALSE"
                    raw_exp = item.get("expirationDate") or item.get("expiry") or 0
                    try:
                        exp = max(0, int(float(raw_exp)))
                    except (TypeError, ValueError):
                        exp = 0
                    json_rows.append(f"{domain}\t{include_sub}\t{path}\t{secure}\t{exp}\t{name}\t{val}")
                if json_rows:
                    return "# Netscape HTTP Cookie File\n" + "\n".join(json_rows) + "\n"
        except (json.JSONDecodeError, ValueError):
            pass

    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    netscape_rows: list[str] = []

    for ln in lines:
        if ln.startswith("#"):
            continue
        parts = ln.split("\t")
        if len(parts) >= 7:
            netscape_rows.append("\t".join(parts[:7]))

    if netscape_rows:
        return "# Netscape HTTP Cookie File\n" + "\n".join(netscape_rows) + "\n"

    # Fallback: parse raw Cookie header string (e.g. "Cookie: c_user=123; xs=abc")
    header_text = " ".join(ln for ln in lines if not ln.startswith("#"))
    if header_text.lower().startswith("cookie:"):
        header_text = header_text[7:].strip()

    parsed_rows: list[str] = []
    for pair in header_text.split(";"):
        pair = pair.strip()
        if not pair or "=" not in pair:
            continue
        name, val = pair.split("=", 1)
        name = re.sub(r"[\r\n\t]", "", name.strip())
        val = re.sub(r"[\r\n\t]", "", val.strip())
        if not name or not val:
            continue
        parsed_rows.append(f".facebook.com\tTRUE\t/\tTRUE\t0\t{name}\t{val}")

    if not parsed_rows:
        return ""
    return "# Netscape HTTP Cookie File\n" + "\n".join(parsed_rows) + "\n"


@contextlib.contextmanager
def _ephemeral_cookiefile(raw_cookies: Optional[str], target_dir: Optional[Path] = None) -> Iterator[Optional[Path]]:
    """Write a temporary mode-0600 cookie file strictly for a single yt-dlp call, then unlink immediately."""
    if not raw_cookies or not raw_cookies.strip():
        yield None
        return

    normalized = _normalize_cookies_to_netscape(raw_cookies)
    if not normalized:
        yield None
        return

    base = target_dir if target_dir and target_dir.exists() else JOBS_ROOT
    base.mkdir(parents=True, exist_ok=True)
    cookie_path = base / f".cookies-{uuid.uuid4().hex[:10]}.txt"
    fd = os.open(str(cookie_path), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(normalized)
        os.chmod(cookie_path, 0o600)
        yield cookie_path
    finally:
        try:
            cookie_path.unlink(missing_ok=True)
        except OSError:
            pass


def get_ffmpeg_bin() -> Optional[str]:
    ffmpeg_path = shutil.which("ffmpeg")
    if ffmpeg_path:
        return ffmpeg_path
    try:
        import imageio_ffmpeg  # type: ignore

        exe = imageio_ffmpeg.get_ffmpeg_exe()
        if exe and Path(exe).exists():
            return exe
    except Exception:
        pass
    return None


def get_tool_versions() -> dict[str, Any]:
    ffmpeg_path = get_ffmpeg_bin()
    ffprobe_path = shutil.which("ffprobe")
    ffmpeg_version = None
    if ffmpeg_path:
        try:
            proc = subprocess.run(
                [ffmpeg_path, "-version"],
                capture_output=True,
                text=True,
                timeout=5,
            )
            if proc.returncode == 0 and proc.stdout:
                ffmpeg_version = proc.stdout.splitlines()[0].strip()
        except Exception:
            pass

    yt_dlp_ok = False
    yt_dlp_version = None
    try:
        import yt_dlp  # type: ignore

        yt_dlp_ok = True
        yt_dlp_version = getattr(yt_dlp.version, "__version__", "installed")
    except Exception:
        pass

    impersonation_ok = False
    try:
        import curl_cffi  # type: ignore  # noqa: F401

        impersonation_ok = True
    except Exception:
        pass

    return {
        "ok": bool(ffmpeg_path and yt_dlp_ok),
        "ffmpeg": bool(ffmpeg_path),
        "ffprobe": bool(ffprobe_path),
        "yt_dlp": yt_dlp_ok,
        "impersonation": impersonation_ok,
        "ffmpeg_version": ffmpeg_version,
        "yt_dlp_version": yt_dlp_version,
    }


def _probe_with_ffmpeg_fallback(target: str | Path) -> dict[str, Any]:
    ffmpeg_bin = get_ffmpeg_bin()
    if not ffmpeg_bin:
        return {}
    cmd = [ffmpeg_bin, "-hide_banner", "-i", str(target)]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=25)
    except Exception:
        return {}

    stderr = proc.stderr or ""
    duration = None
    dur_match = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", stderr)
    if dur_match:
        hours, mins, secs = int(dur_match.group(1)), int(dur_match.group(2)), float(dur_match.group(3))
        total = hours * 3600 + mins * 60 + secs
        duration = total if total > 0 else None

    width = None
    height = None
    codec = None
    vid_match = re.search(r"Video:\s*([a-zA-Z0-9_]+).*?\b(\d{2,5})x(\d{2,5})\b", stderr)
    if vid_match:
        codec = vid_match.group(1)
        width = int(vid_match.group(2))
        height = int(vid_match.group(3))

    has_audio = re.search(r"Stream\s+#\d+:\d+.*?: Audio:", stderr) is not None
    audio_codec = None
    audio_bitrate_kbps = None
    aud_match = re.search(r"Audio:\s*([a-zA-Z0-9_]+)(?:.*?(\d+)\s*kb/s)?", stderr)
    if aud_match:
        audio_codec = aud_match.group(1).lower()
        if aud_match.group(2):
            audio_bitrate_kbps = int(aud_match.group(2))
    size = target.stat().st_size if isinstance(target, Path) and target.exists() else None

    return {
        "duration": duration,
        "size": size,
        "width": width,
        "height": height,
        "codec": codec.lower() if codec else None,
        "has_audio": has_audio,
        "audio_codec": audio_codec,
        "audio_bitrate_kbps": audio_bitrate_kbps,
    }


def _probe_with_ffprobe(target: str | Path) -> dict[str, Any]:
    ffprobe_path = shutil.which("ffprobe")
    if not ffprobe_path:
        return _probe_with_ffmpeg_fallback(target)
    cmd = [
        ffprobe_path,
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        str(target),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=25)
    if proc.returncode != 0 or not proc.stdout.strip():
        return {}
    try:
        data = json.loads(proc.stdout)
    except json.JSONDecodeError:
        return {}

    fmt = data.get("format") or {}
    streams = data.get("streams") or []

    video_stream = next((s for s in streams if s.get("codec_type") == "video"), None)
    audio_stream = next((s for s in streams if s.get("codec_type") == "audio"), None)

    duration = None
    try:
        duration = float(fmt.get("duration") or (video_stream or {}).get("duration") or 0) or None
    except (TypeError, ValueError):
        duration = None

    size = None
    try:
        size = int(fmt.get("size") or 0) or None
    except (TypeError, ValueError):
        size = None

    if not size and isinstance(target, Path) and target.exists():
        size = target.stat().st_size

    width = (video_stream or {}).get("width")
    height = (video_stream or {}).get("height")
    codec = (video_stream or {}).get("codec_name")
    audio_codec = (audio_stream or {}).get("codec_name")
    audio_bitrate_kbps = None
    if audio_stream and audio_stream.get("bit_rate"):
        try:
            audio_bitrate_kbps = int(audio_stream["bit_rate"]) // 1000
        except (TypeError, ValueError):
            audio_bitrate_kbps = None

    return {
        "duration": duration,
        "size": size,
        "width": int(width) if width else None,
        "height": int(height) if height else None,
        "codec": codec.lower() if codec else None,
        "has_audio": audio_stream is not None,
        "audio_codec": audio_codec.lower() if audio_codec else None,
        "audio_bitrate_kbps": audio_bitrate_kbps,
    }


def _head_content_length(url: str) -> Optional[int]:
    opener = _build_opener()
    req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": USER_AGENT})
    try:
        with opener.open(req, timeout=12) as resp:
            cl = resp.headers.get("Content-Length")
            if cl and cl.isdigit():
                return int(cl)
    except Exception:
        pass
    return None


def _friendly_extract_error(url: str, raw_err: str, has_cookies: bool = False) -> str:
    lower = (raw_err or "").lower()
    if "larger than max-filesize" in lower or "max_filesize" in lower or "220 mb" in lower:
        return (
            "ไฟล์วิดีโอมีขนาดใหญ่เกินขีดจำกัดหน่วยความจำชั่วคราว (220 MB) "
            "— แนะนำให้เลือกโหมด \"ไฟล์เล็กสุด · 360p\" หรือใช้ลิงก์ MP4 ตรงจาก Bookmarklet แทน"
        )
    is_fb = any(k in url.lower() for k in ("facebook.com", "fb.watch", "fb.com"))
    if is_fb and any(
        k in lower
        for k in ("login", "private", "cannot parse data", "not available", "permission", "cookie", "registered")
    ):
        if has_cookies:
            return (
                "ไม่สามารถเข้าถึงคลิป Facebook กลุ่มส่วนตัวนี้ได้แม้แนบ Cookies แล้ว "
                "(Cookies อาจหมดอายุหรือบัญชีไม่ได้อยู่ในกลุ่ม) — ลองใช้ปุ่ม Bookmarklet ในแท็บ \"กลุ่มส่วนตัว FB\" แทน"
            )
        return (
            "ไม่สามารถดึงคลิป Facebook กลุ่มส่วนตัวนี้โดยตรงได้ (ต้องล็อกอินบัญชีสมาชิกกลุ่ม) "
            "— แนะนำให้ใช้ปุ่ม Bookmarklet ในแท็บ \"กลุ่มส่วนตัว FB\" หรือแนบ Cookies ชั่วคราวด้านล่างครับ"
        )
    if "unsupported url" in lower:
        return "ยังไม่รองรับลิงก์รูปแบบนี้ ลองใช้ลิงก์วิดีโอโดยตรง (.mp4) หรือคัดลอกลิงก์โพสต์วิดีโอ"
    if "private" in lower or "login" in lower or "sign in" in lower:
        return "วิดีโอนี้เป็นส่วนตัวหรือจำเป็นต้องเข้าสู่ระบบก่อนเข้าถึง"
    if "404" in lower or "not found" in lower:
        return "ไม่พบวิดีโอจากลิงก์นี้ (404 Not Found)"
    if "403" in lower or "forbidden" in lower:
        return "ลิงก์นี้ถูกปฏิเสธการเข้าถึงหรือหมดอายุแล้ว (403 Forbidden)"
    return f"ไม่สามารถตรวจสอบลิงก์วิดีโอได้: {raw_err[:220]}"


# ============================================================================
# yt-dlp & Direct Download Workers
# ============================================================================
def _probe_url_sync(url: str, raw_cookies: Optional[str] = None) -> dict[str, Any]:
    yt_err_msg = ""
    has_cookies = bool(raw_cookies and raw_cookies.strip())
    try:
        import yt_dlp  # type: ignore

        with _ephemeral_cookiefile(raw_cookies) as cookie_path:
            ydl_opts: dict[str, Any] = {
                "quiet": True,
                "no_warnings": True,
                "noplaylist": True,
                "skip_download": True,
                "socket_timeout": 20,
                "http_headers": {"User-Agent": USER_AGENT},
            }
            if cookie_path:
                ydl_opts["cookiefile"] = str(cookie_path)

            with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                info = ydl.extract_info(url, download=False)
                if isinstance(info, dict) and info.get("entries"):
                    info = next((e for e in info["entries"] if e), info)
                if isinstance(info, dict):
                    filesize = info.get("filesize") or info.get("filesize_approx")
                    if not filesize and isinstance(info.get("requested_formats"), list):
                        total = sum(
                            f.get("filesize") or f.get("filesize_approx") or 0
                            for f in info["requested_formats"]
                        )
                        filesize = total or None
                    if not filesize and info.get("url"):
                        filesize = _head_content_length(info["url"])

                    duration = float(info["duration"]) if info.get("duration") else None
                    width = int(info["width"]) if info.get("width") else None
                    height = int(info["height"]) if info.get("height") else None

                    if (duration is None or width is None or height is None) and (info.get("url") or url):
                        probe_target = info.get("url") or url
                        try:
                            probe_target = validate_url(probe_target)
                            fp = _probe_with_ffprobe(probe_target)
                            duration = duration or fp.get("duration")
                            width = width or fp.get("width")
                            height = height or fp.get("height")
                            filesize = filesize or fp.get("size")
                        except HTTPException:
                            pass

                    return {
                        "title": info.get("title") or "Untitled Video",
                        "thumbnail": info.get("thumbnail"),
                        "duration": duration,
                        "platform": detect_platform(url, info.get("extractor_key") or info.get("extractor")),
                        "width": width,
                        "height": height,
                        "filesize_approx": int(filesize) if filesize else None,
                        "original_url": url,
                    }
    except Exception as exc:
        yt_err_msg = str(exc)

    # Fallback: ffprobe direct media URL
    probe = _probe_with_ffprobe(url)
    if probe.get("duration") or probe.get("width"):
        cl = probe.get("size") or _head_content_length(url)
        path_name = Path(urllib.parse.urlparse(url).path).stem or "Direct Video"
        return {
            "title": urllib.parse.unquote(path_name),
            "thumbnail": None,
            "duration": probe.get("duration"),
            "platform": detect_platform(url),
            "width": probe.get("width"),
            "height": probe.get("height"),
            "filesize_approx": cl,
            "original_url": url,
        }

    raise RuntimeError(_friendly_extract_error(url, yt_err_msg or "Invalid media URL", has_cookies=has_cookies))


def _select_ytdlp_format(mode: str, preset: str, target_mb: Optional[float]) -> str:
    if mode == "original":
        return "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b"
    if mode == "preset":
        if preset == "high":
            return "bv*[height<=720][ext=mp4]+ba[ext=m4a]/b[height<=720][ext=mp4]/bv*[height<=720]+ba/b[height<=720]/bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b"
        if preset == "balanced":
            return "bv*[height<=480][ext=mp4]+ba[ext=m4a]/b[height<=480][ext=mp4]/bv*[height<=480]+ba/b[height<=480]/bv*[height<=720]+ba/b[height<=720]/b"
        if preset == "small":
            return "bv*[height<=360][ext=mp4]+ba[ext=m4a]/b[height<=360][ext=mp4]/bv*[height<=360]+ba/b[height<=360]/bv*[height<=480]+ba/b[height<=480]/b"
    if mode == "target_mb":
        mb = float(target_mb or 15.0)
        if mb <= 10.0:
            return "bv*[height<=480][ext=mp4]+ba[ext=m4a]/b[height<=480][ext=mp4]/bv*[height<=720]+ba/b[height<=720]/bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b"
        if mb <= 30.0:
            return "bv*[height<=720][ext=mp4]+ba[ext=m4a]/b[height<=720][ext=mp4]/bv*[height<=720]+ba/b[height<=720]/bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b"
        return "bv*[height<=1080][ext=mp4]+ba[ext=m4a]/b[height<=1080][ext=mp4]/bv*[height<=1080]+ba/b[height<=1080]/bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b"
    return "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b"


def _build_scale_vf(src_width: Optional[int], src_height: Optional[int], max_h: int) -> Optional[str]:
    if not src_height or src_height > max_h:
        return f"scale=-2:'min({max_h},ih)':flags=fast_bilinear"
    if (src_width and src_width % 2 != 0) or (src_height % 2 != 0):
        return "scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=fast_bilinear"
    return None


def _build_audio_args(
    has_audio: bool,
    audio_codec: Optional[str],
    audio_bitrate_kbps: Optional[int],
    target_kbps: int,
) -> list[str]:
    if not has_audio:
        return ["-an"]
    if audio_codec == "aac" and audio_bitrate_kbps and audio_bitrate_kbps <= target_kbps + 16:
        return ["-c:a", "copy"]
    return ["-c:a", "aac", "-ac", "2", "-b:a", f"{target_kbps}k"]


def _download_with_ytdlp_sync(
    url: str,
    job_dir: Path,
    job: dict[str, Any],
    mode: str = "preset",
    preset: str = "balanced",
    target_mb: Optional[float] = None,
    raw_cookies: Optional[str] = None,
) -> tuple[Path, str, str]:
    import yt_dlp  # type: ignore

    def hook(d: dict[str, Any]) -> None:
        status = d.get("status")
        if status == "downloading":
            total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
            downloaded = d.get("downloaded_bytes") or 0
            if downloaded > MAX_SOURCE_BYTES or total > MAX_SOURCE_BYTES:
                raise RuntimeError("File is larger than max-filesize (220 MB)")
            if total > 0:
                pct = 5 + min(1.0, downloaded / total) * 38
                job["progress"] = round(pct, 1)
            job["stage_label"] = "กำลังดาวน์โหลดวิดีโอ..."
        elif status == "finished":
            job["progress"] = 44.0
            job["stage_label"] = "กำลังรวมไฟล์เสียงและภาพ..."

    with _ephemeral_cookiefile(raw_cookies, job_dir) as cookie_path:
        ydl_opts: dict[str, Any] = {
            "format": _select_ytdlp_format(mode, preset, target_mb),
            "merge_output_format": "mp4",
            "noplaylist": True,
            "quiet": True,
            "no_warnings": True,
            "outtmpl": str(job_dir / "source.%(ext)s"),
            "progress_hooks": [hook],
            "socket_timeout": 30,
            "retries": 3,
            "concurrent_fragment_downloads": 4,
            "max_filesize": MAX_SOURCE_BYTES,
            "http_headers": {"User-Agent": USER_AGENT},
        }
        ffmpeg_bin = get_ffmpeg_bin()
        if ffmpeg_bin:
            ydl_opts["ffmpeg_location"] = ffmpeg_bin
        if cookie_path:
            ydl_opts["cookiefile"] = str(cookie_path)

        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(url, download=True)
            if isinstance(info, dict) and info.get("entries"):
                info = next((e for e in info["entries"] if e), info)
            title = (info or {}).get("title") or "video"
            platform = detect_platform(
                url,
                (info or {}).get("extractor_key") or (info or {}).get("extractor"),
            )

    candidates = sorted(
        [p for p in job_dir.glob("source.*") if p.is_file() and not p.name.endswith(".part")],
        key=lambda p: (p.suffix.lower() != ".mp4", -p.stat().st_size),
    )
    if not candidates:
        raise RuntimeError("ไม่พบไฟล์วิดีโอหลังจากดาวน์โหลดเสร็จสิ้น (อาจมีขนาดเกิน 220 MB)")
    return candidates[0], title, platform


def _download_direct_sync(
    url: str,
    job_dir: Path,
    job: dict[str, Any],
    dest_name: str = "source.mp4",
    start_pct: float = 5.0,
    end_pct: float = 44.0,
    stage_label: str = "กำลังดาวน์โหลดไฟล์วิดีโอตรง...",
) -> tuple[Path, str, str]:
    dest = job_dir / dest_name
    opener = _build_opener()
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with opener.open(req, timeout=DIRECT_DL_TIMEOUT) as resp:
        ctype = (resp.headers.get("Content-Type") or "").lower()
        if "text/html" in ctype:
            raise RuntimeError("URL นี้คืนค่าเป็นหน้าเว็บไม่ใช่ไฟล์วิดีโอ")
        total = int(resp.headers.get("Content-Length") or 0)
        if total > MAX_SOURCE_BYTES:
            raise RuntimeError("ไฟล์วิดีโอมีขนาดใหญ่เกินขีดจำกัดหน่วยความจำชั่วคราว (220 MB)")
        downloaded = 0
        chunk_size = 256 * 1024
        with open(dest, "wb") as f:
            while True:
                chunk = resp.read(chunk_size)
                if not chunk:
                    break
                downloaded += len(chunk)
                if downloaded > MAX_SOURCE_BYTES:
                    raise RuntimeError("ไฟล์วิดีโอมีขนาดใหญ่เกินขีดจำกัดหน่วยความจำชั่วคราว (220 MB)")
                f.write(chunk)
                if total > 0:
                    job["progress"] = round(start_pct + min(1.0, downloaded / total) * (end_pct - start_pct), 1)
                job["stage_label"] = stage_label

    if not dest.exists() or dest.stat().st_size == 0:
        raise RuntimeError("ไฟล์ที่ดาวน์โหลดมีขนาด 0 ไบต์")

    title = urllib.parse.unquote(Path(urllib.parse.urlparse(url).path).stem or "video")
    return dest, title, detect_platform(url)


# ============================================================================
# ffmpeg Runner with Real-Time Progress
# ============================================================================
async def run_ffmpeg_with_progress(
    cmd: list[str],
    duration: float,
    start_pct: float,
    end_pct: float,
    job: dict[str, Any],
    stage_label: str,
) -> None:
    job["stage_label"] = stage_label
    full_cmd = [cmd[0], "-progress", "pipe:1", "-nostats", *cmd[1:]]

    proc = await asyncio.create_subprocess_exec(
        *full_cmd,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )

    assert proc.stdout is not None
    assert proc.stderr is not None

    async def read_progress() -> None:
        safe_dur = max(duration, 0.5)
        while True:
            line = await proc.stdout.readline()
            if not line:
                break
            text = line.decode("utf-8", errors="ignore").strip()
            if text.startswith("out_time_us="):
                val = text.split("=", 1)[1].strip()
                if val.isdigit():
                    elapsed = int(val) / 1_000_000.0
                    ratio = min(1.0, max(0.0, elapsed / safe_dur))
                    job["progress"] = round(start_pct + ratio * (end_pct - start_pct), 1)
            elif text.startswith("out_time_ms=") and "out_time_us" not in text:
                val = text.split("=", 1)[1].strip()
                if val.isdigit():
                    elapsed = int(val) / 1_000_000.0
                    ratio = min(1.0, max(0.0, elapsed / safe_dur))
                    job["progress"] = round(start_pct + ratio * (end_pct - start_pct), 1)
            elif text == "progress=end":
                job["progress"] = round(end_pct, 1)

    _, stderr_bytes = await asyncio.gather(read_progress(), proc.stderr.read())
    ret = await proc.wait()
    if ret != 0:
        err_tail = stderr_bytes.decode("utf-8", errors="ignore")[-500:].strip()
        raise RuntimeError(f"ffmpeg ล้มเหลว (exit {ret}): {err_tail}")


# ============================================================================
# Job Pipeline
# ============================================================================
def _serialize_job(job: dict[str, Any]) -> dict[str, Any]:
    job_id = job["job_id"]
    is_done = job["status"] == "done"
    return {
        "job_id": job_id,
        "status": job["status"],
        "stage_label": job["stage_label"],
        "progress": job["progress"],
        "title": job["title"],
        "platform": job["platform"],
        "mode": job["mode"],
        "preset": job["preset"],
        "target_mb": job["target_mb"],
        "original_size": job["original_size"],
        "compressed_size": job["compressed_size"],
        "reduction_pct": job["reduction_pct"],
        "duration": job["duration"],
        "resolution": job["resolution"],
        "output_resolution": job["output_resolution"],
        "already_under_target": job["already_under_target"],
        "note": job["note"],
        "filename": job["filename"],
        "download_url": f"/api/jobs/{job_id}/download" if is_done else None,
        "preview_url": f"/api/jobs/{job_id}/preview" if is_done else None,
        "error": job["error"],
    }


async def process_job(job_id: str, raw_cookies: Optional[str] = None) -> None:
    job = JOBS.get(job_id)
    if not job:
        return

    job_dir: Path = job["dir"]
    url: str = job["url"]
    audio_url: Optional[str] = job.get("audio_url")
    mode: str = job["mode"]
    preset: str = job["preset"]
    target_mb: Optional[float] = job["target_mb"]
    has_cookies = bool(raw_cookies and raw_cookies.strip())

    def _cleanup_sources() -> None:
        for p in job_dir.glob("source*"):
            try:
                if p.is_file():
                    p.unlink(missing_ok=True)
            except OSError:
                pass

    try:
        async with JOB_SEMAPHORE:
            job["status"] = "downloading"
            job["stage_label"] = "กำลังดาวน์โหลดวิดีโอ..."
            job["progress"] = 5.0

            # 1. Download via yt-dlp or separate DASH video + audio streams
            source_path: Optional[Path] = None
            audio_path: Optional[Path] = None

            if audio_url:
                source_path, title, platform = await asyncio.to_thread(
                    _download_direct_sync,
                    url,
                    job_dir,
                    job,
                    "source_video.mp4",
                    5.0,
                    34.0,
                    "กำลังดาวน์โหลดไฟล์วิดีโอ (DASH)...",
                )
                audio_path, _, _ = await asyncio.to_thread(
                    _download_direct_sync,
                    audio_url,
                    job_dir,
                    job,
                    "source_audio.mp4",
                    34.0,
                    44.0,
                    "กำลังดาวน์โหลดแทร็กเสียง (DASH)...",
                )
                job["title"] = job.get("requested_filename") or title
                job["platform"] = platform
            else:
                yt_err = ""
                try:
                    source_path, title, platform = await asyncio.to_thread(
                        _download_with_ytdlp_sync, url, job_dir, job, mode, preset, target_mb, raw_cookies
                    )
                    job["title"] = title
                    job["platform"] = platform
                except Exception as exc:
                    yt_err = str(exc)
                    # Try direct chunked download fallback
                    try:
                        source_path, title, platform = await asyncio.to_thread(
                            _download_direct_sync, url, job_dir, job
                        )
                        job["title"] = title
                        job["platform"] = platform
                    except Exception as dl_exc:
                        raise RuntimeError(
                            _friendly_extract_error(url, yt_err or str(dl_exc), has_cookies=has_cookies)
                        )

            if not source_path or not source_path.exists():
                raise RuntimeError("ไม่พบไฟล์ต้นฉบับหลังจากดาวน์โหลด")

            # 2. Probe source file(s)
            job["status"] = "processing"
            job["stage_label"] = "กำลังวิเคราะห์ขนาดและรายละเอียดไฟล์..."
            job["progress"] = 46.0

            src_info = await asyncio.to_thread(_probe_with_ffprobe, source_path)
            original_size = source_path.stat().st_size
            duration = float(src_info.get("duration") or 0.0)
            src_width = src_info.get("width")
            src_height = src_info.get("height")
            src_codec = src_info.get("codec")
            has_audio = bool(src_info.get("has_audio"))
            audio_codec = src_info.get("audio_codec")
            audio_bitrate_kbps = src_info.get("audio_bitrate_kbps")

            if audio_path and audio_path.exists():
                original_size += audio_path.stat().st_size
                aud_info = await asyncio.to_thread(_probe_with_ffprobe, audio_path)
                has_audio = True
                audio_codec = aud_info.get("audio_codec") or audio_codec
                audio_bitrate_kbps = aud_info.get("audio_bitrate_kbps") or audio_bitrate_kbps
                if not duration and aud_info.get("duration"):
                    duration = float(aud_info["duration"])

            job["original_size"] = original_size
            job["duration"] = duration or None
            job["resolution"] = format_resolution(src_width, src_height)

            output_path = job_dir / "output.mp4"
            ffmpeg_bin = get_ffmpeg_bin()
            if not ffmpeg_bin:
                raise RuntimeError("ไม่พบ ffmpeg ในระบบ กรุณาติดตั้ง ffmpeg ก่อน")

            def _input_args() -> list[str]:
                if audio_path and audio_path.exists():
                    return ["-i", str(source_path), "-i", str(audio_path), "-map", "0:v:0", "-map", "1:a:0"]
                return ["-i", str(source_path)]

            job["status"] = "compressing"
            job["progress"] = 50.0

            # 3. Compress according to mode
            if mode == "original":
                cmd = [
                    ffmpeg_bin,
                    "-y",
                    *_input_args(),
                    "-c",
                    "copy",
                    "-movflags",
                    "+faststart",
                    str(output_path),
                ]
                await run_ffmpeg_with_progress(
                    cmd,
                    duration,
                    50.0,
                    96.0,
                    job,
                    "กำลังรวมภาพและเสียงต้นฉบับ..." if audio_path else "กำลังจัดเรียงไฟล์ต้นฉบับ (MP4 Faststart)...",
                )
                job["note"] = (
                    "รวมภาพและเสียง DASH ต้นฉบับโดยไม่เข้ารหัสซ้ำ"
                    if audio_path
                    else "ดาวน์โหลดแบบต้นฉบับโดยไม่บีบอัดซ้ำ"
                )

            elif mode == "preset":
                preset_map = {
                    "high": {
                        "max_h": 720,
                        "crf": "25",
                        "preset": "superfast",
                        "maxrate": "1500k",
                        "bufsize": "3000k",
                        "fpsmax": "30",
                        "ab": 128,
                        "copy_max_kbps": 1300,
                        "label": "720p ชัด",
                    },
                    "balanced": {
                        "max_h": 480,
                        "crf": "29",
                        "preset": "superfast",
                        "maxrate": "750k",
                        "bufsize": "1500k",
                        "fpsmax": "30",
                        "ab": 96,
                        "copy_max_kbps": 650,
                        "label": "480p สมดุล",
                    },
                    "small": {
                        "max_h": 360,
                        "crf": "33",
                        "preset": "ultrafast",
                        "maxrate": "400k",
                        "bufsize": "800k",
                        "fpsmax": "24",
                        "ab": 64,
                        "copy_max_kbps": 380,
                        "label": "360p เล็กสุด",
                    },
                }
                cfg = preset_map.get(preset, preset_map["balanced"])
                src_kbps = (original_size * 8.0) / (duration * 1000.0) if duration > 0 else float("inf")

                if src_codec == "h264" and src_height and src_height <= cfg["max_h"] and src_kbps <= cfg["copy_max_kbps"]:
                    cmd = [
                        ffmpeg_bin,
                        "-y",
                        *_input_args(),
                        "-c",
                        "copy",
                        "-movflags",
                        "+faststart",
                        str(output_path),
                    ]
                    await run_ffmpeg_with_progress(
                        cmd, duration, 50.0, 96.0, job, f"ไฟล์เหมาะสมอยู่แล้ว กำลังจัดเตรียมทันที ({cfg['label']})..."
                    )
                    job["note"] = "ไฟล์ต้นฉบับมีความละเอียดและขนาดกะทัดรัดอยู่แล้ว — จัดเตรียมไฟล์ทันทีโดยไม่ต้องเข้ารหัสซ้ำ"
                else:
                    vf = _build_scale_vf(src_width, src_height, cfg["max_h"])
                    cmd = [ffmpeg_bin, "-y", "-threads", "0", *_input_args()]
                    if vf:
                        cmd += ["-vf", vf]
                    cmd += [
                        "-fpsmax",
                        cfg["fpsmax"],
                        "-c:v",
                        "libx264",
                        "-crf",
                        cfg["crf"],
                        "-maxrate",
                        cfg["maxrate"],
                        "-bufsize",
                        cfg["bufsize"],
                        "-preset",
                        cfg["preset"],
                        "-pix_fmt",
                        "yuv420p",
                    ]
                    cmd += _build_audio_args(has_audio, audio_codec, audio_bitrate_kbps, cfg["ab"])
                    cmd += ["-movflags", "+faststart", str(output_path)]

                    await run_ffmpeg_with_progress(
                        cmd, duration, 50.0, 98.0, job, f"กำลังบีบอัดวิดีโอความเร็วสูง ({cfg['label']})..."
                    )
                    if audio_path:
                        job["note"] = f"รวมภาพ+เสียง DASH และบีบอัดเป็น {cfg['label']}"

            elif mode == "target_mb":
                clamped_mb = max(1.0, min(500.0, float(target_mb or 15.0)))
                target_bytes = clamped_mb * 1024 * 1024
                if original_size <= target_bytes:
                    cmd = [
                        ffmpeg_bin,
                        "-y",
                        *_input_args(),
                        "-c",
                        "copy",
                        "-movflags",
                        "+faststart",
                        str(output_path),
                    ]
                    await run_ffmpeg_with_progress(
                        cmd, duration, 50.0, 96.0, job, "ไฟล์เล็กกว่าขนาดเป้าหมายอยู่แล้ว กำลังจัดเตรียมไฟล์..."
                    )
                    job["already_under_target"] = True
                    job["note"] = (
                        f"ไฟล์ต้นฉบับเล็กกว่า {clamped_mb:g} MB อยู่แล้ว จึงไม่เข้ารหัสซ้ำเพื่อรักษาความคมชัด"
                    )
                else:
                    safe_duration = max(duration, 1.0)
                    total_kbps = (clamped_mb * 8192.0 * 0.90) / safe_duration

                    if has_audio:
                        if total_kbps >= 900:
                            audio_kbps = 128
                        elif total_kbps >= 450:
                            audio_kbps = 96
                        elif total_kbps >= 200:
                            audio_kbps = 64
                        else:
                            audio_kbps = 48
                    else:
                        audio_kbps = 0

                    video_kbps = max(80, int(total_kbps - audio_kbps))
                    maxrate_kbps = int(video_kbps * 1.2)
                    bufsize_kbps = int(video_kbps * 1.5)

                    if video_kbps < 350:
                        max_h = 360
                    elif video_kbps < 800:
                        max_h = 480
                    elif video_kbps < 1800:
                        max_h = 720
                    else:
                        max_h = 1080

                    vf = _build_scale_vf(src_width, src_height, max_h)
                    cmd = [ffmpeg_bin, "-y", "-threads", "0", *_input_args()]
                    if vf:
                        cmd += ["-vf", vf]
                    cmd += [
                        "-fpsmax",
                        "30",
                        "-c:v",
                        "libx264",
                        "-b:v",
                        f"{video_kbps}k",
                        "-maxrate",
                        f"{maxrate_kbps}k",
                        "-bufsize",
                        f"{bufsize_kbps}k",
                        "-preset",
                        "superfast",
                        "-pix_fmt",
                        "yuv420p",
                    ]
                    cmd += _build_audio_args(has_audio, audio_codec, audio_bitrate_kbps, audio_kbps)
                    cmd += ["-movflags", "+faststart", str(output_path)]

                    await run_ffmpeg_with_progress(
                        cmd,
                        safe_duration,
                        50.0,
                        98.0,
                        job,
                        f"กำลังบีบอัดวิดีโอความเร็วสูง (เป้าหมาย ≤ {clamped_mb:g} MB)...",
                    )
                    job["note"] = f"บีบอัดความเร็วสูง (เป้าหมาย ≤ {clamped_mb:g} MB · {video_kbps} kbps วิดีโอ)"

            # 4. Finalize, immediately free source files from tmpfs, & probe compressed file
            if not output_path.exists() or output_path.stat().st_size == 0:
                raise RuntimeError("ไม่พบไฟล์ผลลัพธ์หลังการบีบอัด")

            _cleanup_sources()

            out_info = await asyncio.to_thread(_probe_with_ffprobe, output_path)
            compressed_size = output_path.stat().st_size
            reduction_pct = (
                round((1.0 - (compressed_size / original_size)) * 100.0, 1)
                if original_size > 0
                else 0.0
            )

            job["compressed_size"] = compressed_size
            job["reduction_pct"] = reduction_pct
            job["output_resolution"] = format_resolution(out_info.get("width"), out_info.get("height"))
            if out_info.get("duration"):
                job["duration"] = out_info["duration"]
            job["output_path"] = output_path
            job["filename"] = sanitize_filename(
                job.get("requested_filename") or job.get("title"),
                fallback=f"video-{job_id[:8]}",
            )
            job["progress"] = 100.0
            job["stage_label"] = "บีบอัดเสร็จเรียบร้อย"
            job["status"] = "done"

    except Exception as exc:
        _cleanup_sources()
        job["status"] = "error"
        job["stage_label"] = "เกิดข้อผิดพลาด"
        job["error"] = str(exc)


# ============================================================================
# API Routes
# ============================================================================
@app.get("/")
async def index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/health")
async def health() -> dict[str, Any]:
    cleanup_old_jobs()
    return get_tool_versions()


@app.post("/api/probe")
async def probe_video(payload: ProbeRequest) -> dict[str, Any]:
    url = validate_url(payload.url)
    try:
        info = await asyncio.to_thread(_probe_url_sync, url, payload.cookies)
        return info
    except Exception as exc:
        raise HTTPException(status_code=422, detail=str(exc))


@app.post("/api/jobs")
async def create_job(payload: CreateJobRequest) -> dict[str, Any]:
    cleanup_old_jobs()
    evict_finished_jobs()
    url = validate_url(payload.url)
    audio_url = validate_url(payload.audio_url) if payload.audio_url and payload.audio_url.strip() else None

    tools = get_tool_versions()
    if not tools["ffmpeg"]:
        raise HTTPException(status_code=503, detail="ffmpeg ยังไม่ได้ติดตั้งบนเซิร์ฟเวอร์")

    if payload.mode == "target_mb" and payload.target_mb is None:
        payload.target_mb = 15.0

    job_id = uuid.uuid4().hex
    job_dir = JOBS_ROOT / job_id
    job_dir.mkdir(parents=True, exist_ok=True)

    JOBS[job_id] = {
        "job_id": job_id,
        "created_at": time.time(),
        "dir": job_dir,
        "url": url,
        "audio_url": audio_url,
        "mode": payload.mode,
        "preset": payload.preset,
        "target_mb": payload.target_mb,
        "requested_filename": payload.filename,
        "status": "queued",
        "stage_label": "กำลังเตรียมคิวงาน...",
        "progress": 2.0,
        "title": "กำลังตรวจสอบชื่อวิดีโอ...",
        "platform": detect_platform(url),
        "original_size": None,
        "compressed_size": None,
        "reduction_pct": None,
        "duration": None,
        "resolution": None,
        "output_resolution": None,
        "already_under_target": False,
        "note": None,
        "filename": sanitize_filename(payload.filename, fallback=f"video-{job_id[:8]}"),
        "output_path": None,
        "error": None,
    }

    asyncio.create_task(process_job(job_id, raw_cookies=payload.cookies))
    return {"job_id": job_id}


@app.get("/api/jobs/{job_id}")
async def get_job(job_id: str) -> dict[str, Any]:
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="ไม่พบงานนี้หรือไฟล์หมดอายุแล้ว (Job not found)")
    return _serialize_job(job)


@app.get("/api/jobs/{job_id}/preview")
async def preview_job(job_id: str) -> FileResponse:
    job = JOBS.get(job_id)
    if not job or job.get("status") != "done" or not job.get("output_path"):
        raise HTTPException(status_code=404, detail="ไฟล์พรีวิวยังไม่พร้อมหรือหมดอายุแล้ว")
    path: Path = job["output_path"]
    if not path.exists():
        raise HTTPException(status_code=404, detail="ไม่พบไฟล์วิดีโอ")
    return FileResponse(path, media_type="video/mp4")


@app.get("/api/jobs/{job_id}/download")
async def download_job(job_id: str) -> FileResponse:
    job = JOBS.get(job_id)
    if not job or job.get("status") != "done" or not job.get("output_path"):
        raise HTTPException(status_code=404, detail="ไฟล์ดาวน์โหลดยังไม่พร้อมหรือหมดอายุแล้ว")
    path: Path = job["output_path"]
    if not path.exists():
        raise HTTPException(status_code=404, detail="ไม่พบไฟล์วิดีโอ")
    return FileResponse(path, media_type="video/mp4", filename=job["filename"])


@app.delete("/api/jobs/{job_id}")
async def delete_job(job_id: str) -> dict[str, bool]:
    job = JOBS.pop(job_id, None)
    if job and job.get("dir"):
        shutil.rmtree(job["dir"], ignore_errors=True)
    return {"deleted": bool(job)}


if __name__ == "__main__":
    import uvicorn

    host = "0.0.0.0" if os.environ.get("K_SERVICE") else "127.0.0.1"
    port = int(os.environ.get("PORT", "8080"))
    uvicorn.run(app, host=host, port=port)
