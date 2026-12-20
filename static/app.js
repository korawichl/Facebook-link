(() => {
  'use strict';

  /* ========================================================================
     State
     ======================================================================== */
  const state = {
    mode: 'preset',
    preset: 'balanced',
    targetMb: 15,
    currentJobId: null,
    pollTimer: null,
    lastProbedUrl: null,
    lastProbedTitle: null,
  };

  /* ========================================================================
     DOM Refs
     ======================================================================== */
  const healthPill = document.getElementById('health-pill');
  const healthPillText = document.getElementById('health-pill-text');

  const tabLink = document.getElementById('tab-link');
  const tabSource = document.getElementById('tab-source');
  const panelLink = document.getElementById('panel-link');
  const panelSource = document.getElementById('panel-source');

  const videoUrlInput = document.getElementById('video-url-input');
  const clearUrlBtn = document.getElementById('clear-url-btn');
  const pasteUrlBtn = document.getElementById('paste-url-btn');
  const probeBtn = document.getElementById('probe-btn');
  const probeError = document.getElementById('probe-error');
  const probePreview = document.getElementById('probe-preview');
  const probeThumb = document.getElementById('probe-thumb');
  const probeThumbFallback = document.getElementById('probe-thumb-fallback');
  const probePlatform = document.getElementById('probe-platform');
  const probeResolution = document.getElementById('probe-resolution');
  const probeTitle = document.getElementById('probe-title');
  const probeDuration = document.getElementById('probe-duration');
  const probeSize = document.getElementById('probe-size');

  const fbSourceInput = document.getElementById('fb-source-input');
  const fbSourceStats = document.getElementById('fb-source-stats');
  const fbSampleBtn = document.getElementById('fb-sample-btn');
  const fbClearBtn = document.getElementById('fb-clear-btn');
  const fbExtractBtn = document.getElementById('fb-extract-btn');
  const fbExtractResults = document.getElementById('fb-extract-results');

  const modeBtns = document.querySelectorAll('.segment-btn');
  const settingsPreset = document.getElementById('settings-preset');
  const settingsTarget = document.getElementById('settings-target');
  const settingsOriginal = document.getElementById('settings-original');
  const presetCards = document.querySelectorAll('.preset-card');
  const targetMbInput = document.getElementById('target-mb-input');
  const mbChips = document.querySelectorAll('.mb-chip');
  const customFilenameInput = document.getElementById('custom-filename-input');
  const startJobBtn = document.getElementById('start-job-btn');

  const jobSection = document.getElementById('job-section');
  const progressCard = document.getElementById('progress-card');
  const progressStage = document.getElementById('progress-stage');
  const progressPct = document.getElementById('progress-pct');
  const progressTrack = document.getElementById('progress-track');
  const progressFill = document.getElementById('progress-fill');
  const progressTitle = document.getElementById('progress-title');

  const jobErrorCard = document.getElementById('job-error-card');
  const jobErrorMessage = document.getElementById('job-error-message');
  const errorSwitchSourceBtn = document.getElementById('error-switch-source-btn');
  const errorRetryBtn = document.getElementById('error-retry-btn');

  const resultCard = document.getElementById('result-card');
  const resultPlatform = document.getElementById('result-platform');
  const resultSavingsBadge = document.getElementById('result-savings-badge');
  const resultTitle = document.getElementById('result-title');
  const resultVideo = document.getElementById('result-video');
  const resultOrigSize = document.getElementById('result-orig-size');
  const resultCompSize = document.getElementById('result-comp-size');
  const resultResolution = document.getElementById('result-resolution');
  const resultDuration = document.getElementById('result-duration');
  const resultFilename = document.getElementById('result-filename');
  const resultNote = document.getElementById('result-note');
  const resultDownloadBtn = document.getElementById('result-download-btn');
  const recompressBtn = document.getElementById('recompress-btn');

  const toastContainer = document.getElementById('toast-container');

  /* ========================================================================
     Formatting Helpers
     ======================================================================== */
  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '—';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function formatDuration(sec) {
    if (!Number.isFinite(sec) || sec <= 0) return '—';
    const total = Math.round(sec);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showToast(message, type = 'info', duration = 3500) {
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    el.textContent = message;
    toastContainer.appendChild(el);
    setTimeout(() => el.remove(), duration);
  }

  async function readResponseJsonSafe(resp) {
    const text = await resp.text();
    if (!text) return {};
    try {
      return JSON.parse(text);
    } catch {
      return { detail: `HTTP ${resp.status}: ${text.slice(0, 180).trim()}` };
    }
  }

  /* ========================================================================
     Health Check
     ======================================================================== */
  async function checkHealth() {
    try {
      const resp = await fetch('/api/health');
      const data = await readResponseJsonSafe(resp);
      if (data.ok) {
        healthPill.className = 'health-pill ready';
        healthPillText.textContent = 'ระบบพร้อมใช้งาน';
        healthPill.title = 'ระบบพร้อมสำหรับดาวน์โหลดและบีบอัดวิดีโอ';
      } else {
        const missing = [];
        if (!data.ffmpeg) missing.push('ตัวแปลงวิดีโอ');
        if (!data.yt_dlp) missing.push('ตัวดึงลิงก์');
        healthPill.className = 'health-pill warn';
        healthPillText.textContent = `ยังไม่พร้อม: ขาด ${missing.join(', ')}`;
      }
    } catch {
      healthPill.className = 'health-pill error';
      healthPillText.textContent = 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้';
    }
  }

  /* ========================================================================
     Tabs
     ======================================================================== */
  function switchTab(target) {
    const isLink = target === 'link';
    tabLink.classList.toggle('active', isLink);
    tabLink.setAttribute('aria-selected', String(isLink));
    tabSource.classList.toggle('active', !isLink);
    tabSource.setAttribute('aria-selected', String(!isLink));
    panelLink.classList.toggle('hidden', !isLink);
    panelSource.classList.toggle('hidden', isLink);
  }

  tabLink.addEventListener('click', () => switchTab('link'));
  tabSource.addEventListener('click', () => switchTab('source'));
  errorSwitchSourceBtn.addEventListener('click', () => {
    switchTab('source');
    fbSourceInput.focus();
  });

  /* ========================================================================
     URL Input & Probe
     ======================================================================== */
  function syncClearUrlBtn() {
    clearUrlBtn.classList.toggle('hidden', !videoUrlInput.value.trim());
  }

  videoUrlInput.addEventListener('input', syncClearUrlBtn);
  videoUrlInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      probeVideoUrl();
    }
  });

  clearUrlBtn.addEventListener('click', () => {
    videoUrlInput.value = '';
    syncClearUrlBtn();
    probeError.classList.add('hidden');
    probePreview.classList.add('hidden');
    state.lastProbedUrl = null;
    state.lastProbedTitle = null;
    videoUrlInput.focus();
  });

  pasteUrlBtn.addEventListener('click', async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text && text.trim()) {
        videoUrlInput.value = text.trim();
        syncClearUrlBtn();
        probeVideoUrl();
      } else {
        showToast('คลิปบอร์ดว่างเปล่า', 'info');
      }
    } catch {
      showToast('ไม่สามารถอ่านคลิปบอร์ดได้ กรุณากด Ctrl+V ในช่องลิงก์', 'warning');
      videoUrlInput.focus();
    }
  });

  async function probeVideoUrl() {
    const url = videoUrlInput.value.trim();
    if (!url) {
      showToast('กรุณาวางลิงก์วิดีโอก่อน', 'warning');
      videoUrlInput.focus();
      return;
    }

    probeError.classList.add('hidden');
    probePreview.classList.add('hidden');
    probeBtn.disabled = true;
    const origLabel = probeBtn.innerHTML;
    probeBtn.textContent = 'กำลังตรวจ...';

    try {
      const resp = await fetch('/api/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      });
      const data = await readResponseJsonSafe(resp);
      if (!resp.ok) {
        throw new Error(data.detail || 'ไม่สามารถตรวจสอบลิงก์ได้');
      }

      state.lastProbedUrl = url;
      state.lastProbedTitle = data.title || null;

      probePlatform.textContent = data.platform || 'Web Video';
      probeTitle.textContent = data.title || 'Untitled Video';
      probeDuration.textContent = `ความยาว: ${formatDuration(data.duration)}`;
      probeSize.textContent = `ขนาดโดยประมาณ: ${formatBytes(data.filesize_approx)}`;

      if (data.width && data.height) {
        probeResolution.textContent = `${data.width}×${data.height}`;
        probeResolution.classList.remove('hidden');
      } else {
        probeResolution.classList.add('hidden');
      }

      if (data.thumbnail) {
        probeThumb.src = data.thumbnail;
        probeThumb.classList.remove('hidden');
        probeThumbFallback.classList.add('hidden');
        probeThumb.onerror = () => {
          probeThumb.classList.add('hidden');
          probeThumbFallback.classList.remove('hidden');
        };
      } else {
        probeThumb.removeAttribute('src');
        probeThumb.classList.add('hidden');
        probeThumbFallback.classList.remove('hidden');
      }

      probePreview.classList.remove('hidden');
      showToast('ตรวจสอบข้อมูลวิดีโอเรียบร้อย', 'success', 2400);
    } catch (err) {
      probeError.textContent = err.message;
      probeError.classList.remove('hidden');
    } finally {
      probeBtn.disabled = false;
      probeBtn.innerHTML = origLabel;
    }
  }

  probeBtn.addEventListener('click', probeVideoUrl);

  /* ========================================================================
     Facebook HTML Page Source Extractor (Fallback Mode)
     ======================================================================== */
  function decodeHtmlEntities(str) {
    if (!str || !str.includes('&')) return str;
    return str
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
      .replace(/&amp;/gi, '&')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>');
  }

  function unescapeFbUrl(raw) {
    if (!raw) return null;
    let s = raw.trim();
    s = s.replace(/\\\\u([0-9a-fA-F]{4})/g, '\\u$1');
    s = s.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
    s = s.replace(/\\+\//g, '/').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    s = decodeHtmlEntities(s).trim().replace(/[\\"',;)\]]+$/, '');
    if (!/^https?:\/\//i.test(s)) return null;
    try {
      return new URL(s).href;
    } catch {
      return null;
    }
  }

  function extractFbVideosFromSource(html) {
    const found = new Map();
    const add = (rawUrl, label, badgeClass, key, priority) => {
      const url = unescapeFbUrl(rawUrl);
      if (!url) return;
      const existing = found.get(url);
      if (!existing || priority > existing.priority) {
        found.set(url, { url, label, badgeClass, key, priority });
      }
    };

    const keys = [
      ['browser_native_hd_url', 'HD', 'fb-q-hd', 100],
      ['playable_url_quality_hd', 'HD', 'fb-q-hd', 98],
      ['hd_src_no_ratelimit', 'HD', 'fb-q-hd', 96],
      ['hd_src', 'HD', 'fb-q-hd', 94],
      ['browser_native_sd_url', 'SD', 'fb-q-sd', 84],
      ['playable_url', 'SD', 'fb-q-sd', 82],
      ['sd_src_no_ratelimit', 'SD', 'fb-q-sd', 80],
      ['sd_src', 'SD', 'fb-q-sd', 78],
    ];

    for (const [key, label, cls, priority] of keys) {
      const rx = new RegExp(`\\\\?"${key}\\\\?"\\s*:\\s*\\\\?"(https?:[^"\\\\]*(?:\\\\.[^"\\\\]*)*)\\\\?"`, 'gi');
      let m;
      while ((m = rx.exec(html)) !== null) {
        add(m[1], label, cls, key, priority);
      }
    }

    const ogRx = /<meta\b[^>]*property=["']og:video(?::secure_url|:url)?["'][^>]*content=["']([^"']+)["']/gi;
    let om;
    while ((om = ogRx.exec(html)) !== null) {
      add(om[1], 'OG', 'fb-q-other', 'og:video', 70);
    }

    const scanRx = /https?:(?:\\+\/|\/){2}[^\s"'<>]+/gi;
    let sm;
    while ((sm = scanRx.exec(html)) !== null) {
      if (/\.mp4/i.test(sm[0])) {
        add(sm[0], 'MP4', 'fb-q-other', 'mp4-scan', 30);
      }
    }

    return Array.from(found.values()).sort((a, b) => b.priority - a.priority);
  }

  function updateSourceStats() {
    fbSourceStats.textContent = `${fbSourceInput.value.length.toLocaleString()} chars`;
  }

  fbSourceInput.addEventListener('input', updateSourceStats);

  fbSampleBtn.addEventListener('click', () => {
    const hd = 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerBlazes.mp4';
    const sd = 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerFun.mp4';
    const esc = (u) => u.replace(/\//g, '\\/').replace(/&/g, '\\u0026');
    fbSourceInput.value = `<script type="application/json">{"video":{"browser_native_hd_url":"${esc(hd)}","browser_native_sd_url":"${esc(sd)}"}}<\/script>`;
    updateSourceStats();
    fbExtractBtn.click();
  });

  fbClearBtn.addEventListener('click', () => {
    fbSourceInput.value = '';
    updateSourceStats();
    fbExtractResults.innerHTML = '';
    fbExtractResults.classList.add('hidden');
  });

  fbExtractBtn.addEventListener('click', () => {
    const html = fbSourceInput.value.trim();
    if (!html) {
      showToast('กรุณาวาง HTML Page Source ก่อน', 'warning');
      return;
    }

    const streams = extractFbVideosFromSource(html);
    fbExtractResults.innerHTML = '';
    fbExtractResults.classList.remove('hidden');

    if (streams.length === 0) {
      fbExtractResults.innerHTML = `<div class="inline-alert error">ไม่พบลิงก์ .mp4 ในโค้ด HTML ที่วาง กรุณาตรวจสอบว่าคัดลอกจากหน้า View Source ทั้งหมดแล้ว</div>`;
      return;
    }

    streams.forEach((item) => {
      const card = document.createElement('div');
      card.className = 'fb-stream-card';
      card.innerHTML = `
        <div class="fb-stream-info">
          <div class="fb-stream-badges">
            <span class="fb-q-badge ${item.badgeClass}">${escapeHtml(item.label)}</span>
            <span class="fb-stream-key">${escapeHtml(item.key)}</span>
          </div>
          <div class="fb-stream-url" title="${escapeHtml(item.url)}">${escapeHtml(item.url)}</div>
        </div>
        <div class="fb-stream-actions">
          <button type="button" class="btn btn-sm btn-tonal use-stream-btn">เลือกเพื่อบีบอัด</button>
          <button type="button" class="btn btn-sm copy-stream-btn">คัดลอก</button>
          <a class="btn btn-sm" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">เปิด</a>
        </div>
      `;

      card.querySelector('.use-stream-btn').addEventListener('click', () => {
        videoUrlInput.value = item.url;
        syncClearUrlBtn();
        switchTab('link');
        showToast(`นำลิงก์ ${item.label} ไปใส่พร้อมบีบอัดแล้ว`, 'success');
        document.getElementById('compression-card').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });

      card.querySelector('.copy-stream-btn').addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(item.url);
          showToast('คัดลอกลิงก์แล้ว', 'success', 2000);
        } catch {
          showToast('คัดลอกอัตโนมัติไม่สำเร็จ', 'error');
        }
      });

      fbExtractResults.appendChild(card);
    });

    showToast(`พบลิงก์ MP4 จำนวน ${streams.length} รายการ`, 'success', 2400);
  });

  /* ========================================================================
     Compression Settings
     ======================================================================== */
  modeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.mode;
      state.mode = mode;
      modeBtns.forEach((b) => {
        const active = b === btn;
        b.classList.toggle('active', active);
        b.setAttribute('aria-checked', String(active));
      });
      settingsPreset.classList.toggle('hidden', mode !== 'preset');
      settingsTarget.classList.toggle('hidden', mode !== 'target_mb');
      settingsOriginal.classList.toggle('hidden', mode !== 'original');

      startJobBtn.lastChild.textContent =
        mode === 'original' ? ' ดาวน์โหลดวิดีโอต้นฉบับ' : ' ดาวน์โหลดและบีบอัดวิดีโอ';
    });
  });

  presetCards.forEach((card) => {
    card.addEventListener('click', () => {
      state.preset = card.dataset.preset;
      presetCards.forEach((c) => {
        const active = c === card;
        c.classList.toggle('active', active);
        c.setAttribute('aria-pressed', String(active));
      });
    });
  });

  function syncMbChips(val) {
    mbChips.forEach((chip) => {
      chip.classList.toggle('active', Number(chip.dataset.mb) === Number(val));
    });
  }

  mbChips.forEach((chip) => {
    chip.addEventListener('click', () => {
      const mb = Number(chip.dataset.mb);
      state.targetMb = mb;
      targetMbInput.value = String(mb);
      syncMbChips(mb);
    });
  });

  targetMbInput.addEventListener('input', () => {
    const val = parseFloat(targetMbInput.value);
    if (Number.isFinite(val)) {
      state.targetMb = val;
      syncMbChips(val);
    }
  });

  /* ========================================================================
     Job Submission & Polling
     ======================================================================== */
  function stopPolling() {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function setProgress(pct, label, subText = '') {
    const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
    progressFill.style.width = `${clamped}%`;
    progressPct.textContent = `${Math.round(clamped)}%`;
    progressTrack.setAttribute('aria-valuenow', String(Math.round(clamped)));
    progressStage.textContent = label || 'กำลังประมวลผล...';
    progressTitle.textContent = subText;
  }

  async function startJob() {
    const url = videoUrlInput.value.trim();
    if (!url) {
      switchTab('link');
      showToast('กรุณาวางลิงก์วิดีโอก่อนเริ่มดาวน์โหลด', 'warning');
      videoUrlInput.focus();
      return;
    }

    let targetMb = null;
    if (state.mode === 'target_mb') {
      targetMb = parseFloat(targetMbInput.value);
      if (!Number.isFinite(targetMb) || targetMb < 1 || targetMb > 500) {
        showToast('กรุณาระบุขนาดเป้าหมายระหว่าง 1 ถึง 500 MB', 'warning');
        targetMbInput.focus();
        return;
      }
    }

    stopPolling();
    startJobBtn.disabled = true;
    jobSection.classList.remove('hidden');
    progressCard.classList.remove('hidden');
    jobErrorCard.classList.add('hidden');
    resultCard.classList.add('hidden');
    resultVideo.pause();
    resultVideo.removeAttribute('src');
    setProgress(2, 'กำลังส่งคำสั่งไปยังเซิร์ฟเวอร์...', url);
    jobSection.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

    try {
      const resp = await fetch('/api/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url,
          mode: state.mode,
          preset: state.preset,
          target_mb: targetMb,
          filename: customFilenameInput.value.trim() || null,
        }),
      });
      const data = await readResponseJsonSafe(resp);
      if (!resp.ok) {
        throw new Error(data.detail || 'ไม่สามารถเริ่มงานได้');
      }

      state.currentJobId = data.job_id;
      pollJobStatus(data.job_id);
      state.pollTimer = setInterval(() => pollJobStatus(data.job_id), 600);
    } catch (err) {
      progressCard.classList.add('hidden');
      jobErrorMessage.textContent = err.message;
      jobErrorCard.classList.remove('hidden');
      startJobBtn.disabled = false;
    }
  }

  async function pollJobStatus(jobId) {
    try {
      const resp = await fetch(`/api/jobs/${jobId}`);
      const job = await readResponseJsonSafe(resp);
      if (!resp.ok) {
        throw new Error(job.detail || 'ไม่พบสถานะงาน');
      }

      setProgress(job.progress, job.stage_label, job.title || '');

      if (job.status === 'done') {
        stopPolling();
        startJobBtn.disabled = false;
        renderJobResult(job);
        showToast('ดาวน์โหลดและบีบอัดเสร็จเรียบร้อย!', 'success');
      } else if (job.status === 'error') {
        stopPolling();
        startJobBtn.disabled = false;
        progressCard.classList.add('hidden');
        jobErrorMessage.textContent = job.error || 'เกิดข้อผิดพลาดระหว่างประมวลผล';
        jobErrorCard.classList.remove('hidden');
        showToast('เกิดข้อผิดพลาดในการประมวลผล', 'error');
      }
    } catch (err) {
      stopPolling();
      startJobBtn.disabled = false;
      progressCard.classList.add('hidden');
      jobErrorMessage.textContent = err.message;
      jobErrorCard.classList.remove('hidden');
    }
  }

  function renderJobResult(job) {
    progressCard.classList.add('hidden');
    jobErrorCard.classList.add('hidden');
    resultCard.classList.remove('hidden');

    resultPlatform.textContent = job.platform || 'Video';
    resultTitle.textContent = job.title || 'วิดีโอที่บีบอัดแล้ว';
    resultOrigSize.textContent = formatBytes(job.original_size);
    resultCompSize.textContent = formatBytes(job.compressed_size);

    if (typeof job.reduction_pct === 'number' && job.reduction_pct > 0) {
      resultSavingsBadge.textContent = `ลดลง ${job.reduction_pct.toFixed(1)}%`;
      resultSavingsBadge.classList.remove('hidden');
    } else if (job.already_under_target) {
      resultSavingsBadge.textContent = 'เล็กกว่าเป้าหมายอยู่แล้ว';
      resultSavingsBadge.classList.remove('hidden');
    } else {
      resultSavingsBadge.classList.add('hidden');
    }

    const resText = job.resolution && job.output_resolution
      ? (job.resolution === job.output_resolution
        ? job.output_resolution
        : `${job.resolution} → ${job.output_resolution}`)
      : (job.output_resolution || job.resolution || '—');
    resultResolution.textContent = resText;
    resultDuration.textContent = formatDuration(job.duration);
    resultFilename.textContent = job.filename || 'video.mp4';
    resultFilename.title = job.filename || '';

    if (job.note) {
      resultNote.textContent = job.note;
      resultNote.classList.remove('hidden');
    } else {
      resultNote.classList.add('hidden');
    }

    resultVideo.src = job.preview_url;
    resultVideo.load();
    resultDownloadBtn.href = job.download_url;
    resultDownloadBtn.setAttribute('download', job.filename || 'video.mp4');

    resultCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  startJobBtn.addEventListener('click', startJob);
  errorRetryBtn.addEventListener('click', startJob);
  recompressBtn.addEventListener('click', () => {
    document.getElementById('compression-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  // Boot
  checkHealth();
  syncClearUrlBtn();
  updateSourceStats();
})();
