(() => {
  'use strict';

  const COOKIE_STORAGE_KEY = 'fb_temp_cookies';

  /* ========================================================================
     State
     ======================================================================== */
  const state = {
    mode: 'preset',
    preset: 'balanced',
    targetMb: 15,
    audioUrl: null,
    cookies: '',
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

  const pairedAudioBanner = document.getElementById('paired-audio-banner');
  const clearAudioBtn = document.getElementById('clear-audio-btn');

  const cookieDrawerToggle = document.getElementById('cookie-drawer-toggle');
  const cookieDrawer = document.getElementById('cookie-drawer');
  const cookieStatusBadge = document.getElementById('cookie-status-badge');
  const cookieFileInput = document.getElementById('cookie-file-input');
  const cookieUploadBtn = document.getElementById('cookie-upload-btn');
  const clearCookieBtn = document.getElementById('clear-cookie-btn');
  const cookieTextInput = document.getElementById('cookie-text-input');

  const copyBookmarkletBtn = document.getElementById('copy-bookmarklet-btn');
  const bookmarkletDragLink = document.getElementById('bookmarklet-drag-link');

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
     Formatting & Clipboard Helpers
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

  async function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fallback below
      }
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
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
  });

  /* ========================================================================
     Paired DASH Audio State
     ======================================================================== */
  function setPairedAudioUrl(audioUrl) {
    state.audioUrl = audioUrl || null;
    pairedAudioBanner.classList.toggle('hidden', !state.audioUrl);
  }

  clearAudioBtn.addEventListener('click', () => {
    setPairedAudioUrl(null);
    showToast('ยกเลิกการรวมแทร็กเสียง DASH แล้ว', 'info', 2200);
  });

  /* ========================================================================
     Temporary Facebook Cookies (sessionStorage only)
     ======================================================================== */
  function syncCookieUi() {
    const raw = (state.cookies || '').trim();
    clearCookieBtn.disabled = !raw;

    if (!raw) {
      cookieStatusBadge.className = 'cookie-status-badge';
      cookieStatusBadge.textContent = 'ไม่ได้แนบ';
      return;
    }

    const hasFbAuth = /\bc_user\b/i.test(raw) && /\bxs\b/i.test(raw);
    if (hasFbAuth) {
      cookieStatusBadge.className = 'cookie-status-badge active';
      cookieStatusBadge.textContent = 'พร้อมใช้งาน (เฉพาะแท็บนี้)';
    } else {
      cookieStatusBadge.className = 'cookie-status-badge warn';
      cookieStatusBadge.textContent = 'แนบแล้ว (ไม่พบ c_user/xs)';
    }
  }

  function setTempCookies(value) {
    state.cookies = (value || '').trim();
    try {
      if (state.cookies) {
        sessionStorage.setItem(COOKIE_STORAGE_KEY, state.cookies);
      } else {
        sessionStorage.removeItem(COOKIE_STORAGE_KEY);
      }
    } catch {
      // Ignore storage quota / private mode restrictions
    }
    syncCookieUi();
  }

  cookieDrawerToggle.addEventListener('click', () => {
    const isHidden = cookieDrawer.classList.toggle('hidden');
    cookieDrawerToggle.setAttribute('aria-expanded', String(!isHidden));
  });

  cookieTextInput.addEventListener('input', () => {
    setTempCookies(cookieTextInput.value);
  });

  cookieUploadBtn.addEventListener('click', () => cookieFileInput.click());
  cookieFileInput.addEventListener('change', () => {
    const file = cookieFileInput.files && cookieFileInput.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      cookieTextInput.value = content;
      setTempCookies(content);
      showToast(`โหลดไฟล์ ${file.name} ชั่วคราวแล้ว (เก็บเฉพาะแท็บนี้)`, 'success', 2800);
    };
    reader.readAsText(file);
    cookieFileInput.value = '';
  });

  clearCookieBtn.addEventListener('click', () => {
    cookieTextInput.value = '';
    setTempCookies('');
    showToast('ล้าง Cookies ชั่วคราวเรียบร้อย', 'info', 2200);
  });

  function restoreSessionCookies() {
    try {
      const saved = sessionStorage.getItem(COOKIE_STORAGE_KEY);
      if (saved) {
        cookieTextInput.value = saved;
        state.cookies = saved;
      }
    } catch {
      // Ignore
    }
    syncCookieUi();
  }

  /* ========================================================================
     Self-Contained Mobile Bookmarklet & Hash Receiver (#v=...&a=...&t=...)
     ======================================================================== */
  function buildBookmarkletCode(origin) {
    const appOrigin = (origin || window.location.origin).replace(/\/+$/, '');
    const fnSrc = `(function(O){
      function u(s){
        if(!s)return null;
        s=s.replace(/\\\\\\\\u([0-9a-fA-F]{4})/g,'\\\\u$1')
           .replace(/\\\\u([0-9a-fA-F]{4})/g,function(_,h){return String.fromCharCode(parseInt(h,16));})
           .replace(/\\\\+\\//g,'/')
           .replace(/\\\\"/g,'"')
           .replace(/&amp;/gi,'&')
           .replace(/&quot;/gi,'"')
           .trim()
           .replace(/[\\\\"',;)\\]<]+$/,'');
        return /^https?:\\/\\//i.test(s)?s:null;
      }
      var h=document.documentElement.innerHTML||'';
      var ks=['browser_native_hd_url','playable_url_quality_hd','hd_src_no_ratelimit','hd_src','progressive_url','browser_native_sd_url','playable_url','sd_src_no_ratelimit','sd_src'];
      var v=null,a='';
      for(var i=0;i<ks.length&&!v;i++){
        var rx=new RegExp('\\\\\\\\?"'+ks[i]+'\\\\\\\\?"\\\\s*:\\\\s*\\\\\\\\?"(https?:[^"\\\\\\\\]*(?:\\\\\\\\.[^"\\\\\\\\]*)*)\\\\\\\\?"','i');
        var m=rx.exec(h);
        if(m&&m[1])v=u(m[1]);
      }
      if(!v){
        var drx=/\\\\?"base_url\\\\?"\\s*:\\s*\\\\?"(https?:[^"\\\\]*(?:\\\\.[^"\\\\]*)*)\\\\?"/gi,dm,bv='',bh=-1;
        while((dm=drx.exec(h))!==null){
          var url=u(dm[1]);if(!url||!/\\.mp4/i.test(url))continue;
          var s0=Math.max(0,dm.index-260),e0=Math.min(h.length,dm.index+dm[0].length+260);
          var ob=h.lastIndexOf('{',dm.index),cb=h.indexOf('}',dm.index+dm[0].length);
          var ctx=h.slice(ob>=s0?ob:s0,(cb!==-1&&cb<=e0)?cb+1:e0);
          if(/mime_type\\\\?"\\s*:\\s*\\\\?"audio(?:\\\\+\\/|\\/)|audio(?:\\\\+\\/|\\/)mp4/i.test(ctx)){
            if(!a)a=url;
          }else{
            var hm=/height\\\\?"\\s*:\\s*(\\d+)/i.exec(ctx);
            var ht=hm?parseInt(hm[1],10):0;
            if(!bv||ht>bh){bv=url;bh=ht;}
          }
        }
        if(bv)v=bv;
      }
      if(!v){
        var xrx=/(?:<|&lt;|\\\\u003[cC])BaseURL(?:>|&gt;|\\\\u003[eE])(https?:[^<\\\\&]*(?:(?:&amp;|\\\\u0026|\\\\+\\/)[^<\\\\&]*)*?)(?:<|&lt;|\\\\u003[cC])(?:\\\\+\\/|\\/)BaseURL/gi,xm,xbv='',xbh=-1;
        while((xm=xrx.exec(h))!==null){
          var xu=u(xm[1]);if(!xu||!/\\.mp4/i.test(xu))continue;
          var xctx=h.slice(Math.max(0,xm.index-420),xm.index);
          if(/audio(?:\\\\+\\/|\\/)mp4|contentType=(?:\\\\?"|&quot;)?audio/i.test(xctx)){
            if(!a)a=xu;
          }else{
            var xhm=/height=(?:\\\\?"|&quot;)?(\\d+)/i.exec(xctx);
            var xht=xhm?parseInt(xhm[1],10):0;
            if(!xbv||xht>xbh){xbv=xu;xbh=xht;}
          }
        }
        if(xbv)v=xbv;
      }
      if(!v&&window.performance&&performance.getEntriesByType){
        var es=performance.getEntriesByType('resource')||[];
        var mp4s=[];
        for(var p=0;p<es.length;p++){
          var n=es[p].name||'';
          if(/fbcdn\\.net/i.test(n)&&/\\.mp4/i.test(n)){
            var clean=n.replace(/[&?]bytestart=\\d+/gi,'').replace(/[&?]byteend=\\d+/gi,'');
            mp4s.push({u:clean,sz:es[p].transferSize||0});
          }
        }
        mp4s.sort(function(x,y){return y.sz-x.sz;});
        if(mp4s.length)v=mp4s[0].u;
      }
      if(!v){
        var vids=document.querySelectorAll('video');
        for(var j=0;j<vids.length&&!v;j++){
          var s=vids[j].currentSrc||vids[j].src||'';
          if(/^https?:\\/\\//i.test(s))v=s;
        }
      }
      if(!v){
        var fbrx=/https?:(?:\\\\+\\/|\\/){2}[^"'\\s<>]*fbcdn\\.net[^"'\\s<>]*\\.mp4[^"'\\s<>]*/gi,fm;
        while((fm=fbrx.exec(h))!==null&&!v){v=u(fm[0]);}
      }
      if(!v){
        alert('No video found on this page yet. Open the video post, press Play for 1 second, then tap this bookmark again.');
        return;
      }
      var mt=document.querySelector('meta[property="og:title"]');
      var t=((mt&&mt.content)||document.title||'facebook-video').replace(/\\s*\\|\\s*Facebook\\s*$/i,'').trim().slice(0,90);
      var q='v='+encodeURIComponent(v)+(a?'&a='+encodeURIComponent(a):'')+(t?'&t='+encodeURIComponent(t):'');
      window.location.href=O+'/'+String.fromCharCode(35)+q;
    })(${JSON.stringify(appOrigin)});`;

    const compact = fnSrc.replace(/\n\s*/g, '');
    return 'javascript:' + encodeURIComponent(compact);
  }

  function setupBookmarklet() {
    const code = buildBookmarkletCode(window.location.origin);
    if (bookmarkletDragLink) {
      bookmarkletDragLink.setAttribute('href', code);
      bookmarkletDragLink.addEventListener('click', (e) => {
        e.preventDefault();
        showToast('บนคอมพิวเตอร์ให้ลากปุ่มนี้ไปวางบนแถบ Bookmarks (บนมือถือให้เปิดใน Chrome แล้วกดปุ่มคัดลอก)', 'info', 4200);
      });
    }
    if (copyBookmarkletBtn) {
      copyBookmarkletBtn.addEventListener('click', async () => {
        const ok = await copyText(code);
        if (ok) {
          const prev = copyBookmarkletBtn.innerHTML;
          copyBookmarkletBtn.textContent = 'คัดลอกโค้ด Bookmarklet แล้ว!';
          showToast('คัดลอกโค้ดแล้ว — วางลงช่อง URL ของบุ๊กมาร์กชื่อ fb ใน Google Chrome ได้เลย', 'success', 4200);
          setTimeout(() => { copyBookmarkletBtn.innerHTML = prev; }, 2200);
        } else {
          showToast('คัดลอกอัตโนมัติไม่สำเร็จ กรุณาลองอีกครั้ง', 'error');
        }
      });
    }

    const vsUrlInput = document.getElementById('vs-url-input');
    const copyVsBtn = document.getElementById('copy-vs-btn');
    if (vsUrlInput && copyVsBtn) {
      copyVsBtn.addEventListener('click', async () => {
        let raw = vsUrlInput.value.trim();
        if (!raw) {
          showToast('กรุณาวางลิงก์โพสต์ Facebook ก่อนครับ', 'warning', 2800);
          vsUrlInput.focus();
          return;
        }
        raw = raw.replace(/^view-source:/i, '').trim();
        if (!/^https?:\/\//i.test(raw)) {
          showToast('กรุณาวางลิงก์ที่ขึ้นต้นด้วย https:// ครับ', 'warning', 2800);
          return;
        }
        const vsLink = `view-source:${raw}`;
        const ok = await copyText(vsLink);
        if (ok) {
          showToast('คัดลอกลิงก์ view-source: แล้ว! นำไปวางที่ช่อง URL ของ Samsung Browser แล้วเลือกทั้งหมด → คัดลอก มาวางด้านล่าง', 'success', 5500);
        } else {
          vsUrlInput.value = vsLink;
          vsUrlInput.select();
          showToast('คัดลอกอัตโนมัติไม่สำเร็จ — กดคัดลอกลิงก์ view-source: จากช่องด้านบนได้เลย', 'info', 4500);
        }
      });
    }
  }

  function hydrateFromHash() {
    const hash = window.location.hash || '';
    if (!hash || hash.length < 4) return;
    const params = new URLSearchParams(hash.slice(1));
    const v = params.get('v');
    if (!v || !/^https?:\/\//i.test(v)) return;

    const a = params.get('a');
    const t = params.get('t');

    videoUrlInput.value = v;
    syncClearUrlBtn();
    setPairedAudioUrl(a && /^https?:\/\//i.test(a) ? a : null);

    if (t && !customFilenameInput.value.trim()) {
      customFilenameInput.value = t.slice(0, 100);
    }

    switchTab('link');
    try {
      history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch {
      // Ignore
    }

    showToast(
      state.audioUrl
        ? 'รับลิงก์วิดีโอ + เสียง DASH จากกลุ่มส่วนตัวแล้ว เลือกขนาดแล้วกดบีบอัดได้เลย!'
        : 'รับลิงก์วิดีโอจาก Bookmarklet แล้ว เลือกขนาดแล้วกดบีบอัดได้เลย!',
      'success',
      4500
    );
    document.getElementById('compression-card').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  /* ========================================================================
     URL Input & Probe
     ======================================================================== */
  function syncClearUrlBtn() {
    clearUrlBtn.classList.toggle('hidden', !videoUrlInput.value.trim());
  }

  videoUrlInput.addEventListener('input', () => {
    syncClearUrlBtn();
    if (!videoUrlInput.value.trim()) {
      setPairedAudioUrl(null);
    }
  });
  videoUrlInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      probeVideoUrl();
    }
  });

  clearUrlBtn.addEventListener('click', () => {
    videoUrlInput.value = '';
    syncClearUrlBtn();
    setPairedAudioUrl(null);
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
        setPairedAudioUrl(null);
        probeVideoUrl();
      } else {
        showToast('คลิปบอร์ดว่างเปล่า', 'info');
      }
    } catch {
      showToast('ไม่สามารถอ่านคลิปบอร์ดได้ กรุณากดวางในช่องลิงก์โดยตรง', 'warning');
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
        body: JSON.stringify({
          url,
          cookies: state.cookies || null,
        }),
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
     Facebook HTML Page Source Extractor (with DASH Video + Audio Pairing)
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
    const add = (rawUrl, label, badgeClass, key, priority, extra = {}) => {
      const url = unescapeFbUrl(rawUrl);
      if (!url) return;
      const existing = found.get(url);
      if (!existing || priority > existing.priority) {
        found.set(url, { url, label, badgeClass, key, priority, isDash: Boolean(extra.isDash), isAudio: Boolean(extra.isAudio) });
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

    // 2025/2026 progressive_urls array entries
    const progRx = /\\?"progressive_url\\?"\s*:\s*\\?"(https?:[^"\\]*(?:\\.[^"\\]*)*)\\?"/gi;
    let pm;
    while ((pm = progRx.exec(html)) !== null) {
      const ctx = html.slice(Math.max(0, pm.index - 180), Math.min(html.length, pm.index + pm[0].length + 180));
      const isHd = /quality\\?"\s*:\s*\\?"(?:HD|HIGH)|height\\?"\s*:\s*(?:720|1080|1440|2160)\b/i.test(ctx);
      add(pm[1], isHd ? 'HD' : 'SD', isHd ? 'fb-q-hd' : 'fb-q-sd', 'progressive_url', isHd ? 92 : 76);
    }

    const ogRx = /<meta\b[^>]*property=["']og:video(?::secure_url|:url)?["'][^>]*content=["']([^"']+)["']/gi;
    let om;
    while ((om = ogRx.exec(html)) !== null) {
      add(om[1], 'OG', 'fb-q-other', 'og:video', 70);
    }

    // DASH base_url JSON streams (brace-scoped context for audio vs video)
    const dashRx = /\\?"base_url\\?"\s*:\s*\\?"(https?:[^"\\]*(?:\\.[^"\\]*)*)\\?"/gi;
    let dm;
    while ((dm = dashRx.exec(html)) !== null) {
      const raw = dm[1];
      if (!/\.mp4/i.test(raw)) continue;
      const minStart = Math.max(0, dm.index - 260);
      const maxEnd = Math.min(html.length, dm.index + dm[0].length + 260);
      const ob = html.lastIndexOf('{', dm.index);
      const cb = html.indexOf('}', dm.index + dm[0].length);
      const ctx = html.slice(ob >= minStart ? ob : minStart, cb !== -1 && cb <= maxEnd ? cb + 1 : maxEnd);
      const isAudio = /mime_type\\?"\s*:\s*\\?"audio(?:\\+\/|\/)|audio(?:\\+\/|\/)mp4/i.test(ctx);
      if (isAudio) {
        add(raw, 'DASH Audio', 'fb-q-other', 'base_url (audio)', 35, { isDash: true, isAudio: true });
      } else {
        const isHd = /height\\?"\s*:\s*(?:720|1080|1440|2160)\b/i.test(ctx);
        add(raw, isHd ? 'DASH HD' : 'DASH Video', isHd ? 'fb-q-hd' : 'fb-q-sd', 'base_url', isHd ? 45 : 40, { isDash: true });
      }
    }

    // DASH XML manifest <BaseURL>...</BaseURL> (raw, HTML-encoded, or JSON \u003C escaped)
    const xmlDashRx = /(?:<|&lt;|\\u003[cC])BaseURL(?:>|&gt;|\\u003[eE])(https?:[^<\\&]*(?:(?:&amp;|\\u0026|\\+\/)[^<\\&]*)*?)(?:<|&lt;|\\u003[cC])(?:\\+\/|\/)BaseURL/gi;
    let xm;
    while ((xm = xmlDashRx.exec(html)) !== null) {
      const raw = xm[1];
      if (!/\.mp4/i.test(raw)) continue;
      const xctx = html.slice(Math.max(0, xm.index - 420), xm.index);
      const isAudio = /audio(?:\\+\/|\/)mp4|contentType=(?:\\?"|&quot;)?audio/i.test(xctx);
      if (isAudio) {
        add(raw, 'DASH Audio', 'fb-q-other', 'dash_manifest (audio)', 36, { isDash: true, isAudio: true });
      } else {
        const isHd = /height=(?:\\?"|&quot;)?(?:720|1080|1440|2160)\b/i.test(xctx);
        add(raw, isHd ? 'DASH HD' : 'DASH Video', isHd ? 'fb-q-hd' : 'fb-q-sd', 'dash_manifest', isHd ? 46 : 41, { isDash: true });
      }
    }

    const scanRx = /https?:(?:\\+\/|\/){2}[^\s"'<>]+/gi;
    let sm;
    while ((sm = scanRx.exec(html)) !== null) {
      if (/\.mp4/i.test(sm[0])) {
        add(sm[0], 'MP4', 'fb-q-other', 'mp4-scan', 30);
      }
    }

    return Array.from(found.values()).sort((a, b) => {
      if (a.isAudio !== b.isAudio) return a.isAudio ? 1 : -1;
      return b.priority - a.priority;
    });
  }

  function updateSourceStats() {
    fbSourceStats.textContent = `${fbSourceInput.value.length.toLocaleString()} chars`;
  }

  fbSourceInput.addEventListener('input', updateSourceStats);

  fbSampleBtn.addEventListener('click', () => {
    const hd = 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerBlazes.mp4';
    const sd = 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerFun.mp4';
    const dashV = 'https://video.fbkk2-1.fna.fbcdn.net/v/dash_720p_sample.mp4';
    const dashA = 'https://video.fbkk2-1.fna.fbcdn.net/v/dash_audio_sample.mp4';
    const esc = (u) => u.replace(/\//g, '\\/').replace(/&/g, '\\u0026');
    fbSourceInput.value = `<script type="application/json">{"video":{"browser_native_hd_url":"${esc(hd)}","browser_native_sd_url":"${esc(sd)}","representations":[{"height":720,"mime_type":"video\\/mp4","base_url":"${esc(dashV)}"},{"mime_type":"audio\\/mp4","base_url":"${esc(dashA)}"}]}}<\/script>`;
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
    const detectedDashAudio = streams.find((s) => s.isAudio)?.url || null;
    fbExtractResults.innerHTML = '';
    fbExtractResults.classList.remove('hidden');

    if (streams.length === 0) {
      fbExtractResults.innerHTML = `<div class="inline-alert error">ไม่พบลิงก์ .mp4 ในโค้ด HTML ที่วาง กรุณาตรวจสอบว่าคัดลอกจากหน้า View Source ทั้งหมดแล้ว</div>`;
      return;
    }

    streams.forEach((item) => {
      const card = document.createElement('div');
      card.className = 'fb-stream-card';
      const pairNote = item.isDash && !item.isAudio && detectedDashAudio ? ' + เสียง DASH' : '';
      card.innerHTML = `
        <div class="fb-stream-info">
          <div class="fb-stream-badges">
            <span class="fb-q-badge ${item.badgeClass}">${escapeHtml(item.label)}</span>
            <span class="fb-stream-key">${escapeHtml(item.key)}${escapeHtml(pairNote)}</span>
          </div>
          <div class="fb-stream-url" title="${escapeHtml(item.url)}">${escapeHtml(item.url)}</div>
        </div>
        <div class="fb-stream-actions">
          ${item.isAudio ? '' : '<button type="button" class="btn btn-sm btn-tonal use-stream-btn">เลือกเพื่อบีบอัด</button>'}
          <button type="button" class="btn btn-sm copy-stream-btn">คัดลอก</button>
          <a class="btn btn-sm" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">เปิด</a>
        </div>
      `;

      const useBtn = card.querySelector('.use-stream-btn');
      if (useBtn) {
        useBtn.addEventListener('click', () => {
          videoUrlInput.value = item.url;
          syncClearUrlBtn();
          setPairedAudioUrl(item.isDash && detectedDashAudio ? detectedDashAudio : null);
          switchTab('link');
          showToast(
            item.isDash && detectedDashAudio
              ? `นำลิงก์ ${item.label} + แทร็กเสียง DASH ไปใส่พร้อมบีบอัดแล้ว`
              : `นำลิงก์ ${item.label} ไปใส่พร้อมบีบอัดแล้ว`,
            'success'
          );
          document.getElementById('compression-card').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        });
      }

      card.querySelector('.copy-stream-btn').addEventListener('click', async () => {
        const ok = await copyText(item.url);
        showToast(ok ? 'คัดลอกลิงก์แล้ว' : 'คัดลอกอัตโนมัติไม่สำเร็จ', ok ? 'success' : 'error', 2000);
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
          audio_url: state.audioUrl || null,
          cookies: state.cookies || null,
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
  restoreSessionCookies();
  setupBookmarklet();
  checkHealth();
  syncClearUrlBtn();
  updateSourceStats();
  hydrateFromHash();
  window.addEventListener('hashchange', hydrateFromHash);
})();
